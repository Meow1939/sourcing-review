'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { startBridge } = require('../lib/browser-bridge.cjs');
const { saveJob } = require('../lib/browser-jobs.cjs');

const first = 'chrome-extension://' + 'a'.repeat(32);
const second = 'chrome-extension://' + 'p'.repeat(32);
const limit = 8 * 1024 * 1024;

test('only the first successful pairing starts the capture window', async t => {
  const bridge = await session(t, {ttlMs: 30000, captureMs: 3600000});
  const initial = bridge.expiresAt;
  assert.equal((await request(bridge, '/connect', {body:'{"x":1}'})).status,400);
  assert.equal(bridge.expiresAt, initial);
  assert.equal((await request(bridge,'/connect')).status,200);
  const paired = bridge.expiresAt;
  assert.ok(Date.parse(paired) - Date.parse(initial) >= 3570000);
  assert.equal((await request(bridge,'/connect')).status,200);
  assert.equal(bridge.expiresAt, paired);
});

async function session(t, config = {}) {
  const bridge = await startBridge({ port: 0, onSubmit: async () => ({ summary: {} }), ...config });
  t.after(() => bridge.close());
  return bridge;
}

function request(bridge, path, { method = 'POST', headers = {}, body = '{}', chunked = false } = {}) {
  const fields = { Origin: first, ...(method === 'POST' && {
    'Content-Type': 'application/json', 'X-Sourcing-Session': bridge.pin
  }), ...headers };
  for (const key of Object.keys(fields)) if (fields[key] === null) delete fields[key];
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: bridge.port, path, method,
      headers: fields, agent: false, signal: AbortSignal.timeout(10000) }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', value => { raw += value; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw }));
    });
    req.on('error', reject);
    if (chunked) req.write(body);
    req.end(method === 'POST' && !chunked ? body : undefined);
  });
}

test('one authenticated snapshot reaches only the local callback, response shares the summary alone', async t => {
  const options = { keyword: 'example', limit: 2 };
  const job = { mode: 'snapshot', products: [{ asin: 'DEMO000001', name: '测试' }] };
  const result = { summary: { pending: 1 }, localOnly: 'private output' };
  const bridge = await session(t, { options, onSubmit: async input => {
    assert.deepEqual(input, job);
    return result;
  } });
  assert.match(bridge.pin, /^\d{12,}$/);
  assert.ok(bridge.port > 0);
  assert.equal((await request(bridge, '/submit')).status, 409);
  const connect = await request(bridge, '/connect');
  assert.equal(connect.status, 200);
  assert.deepEqual(JSON.parse(connect.raw), { options });
  assert.equal(connect.headers['cache-control'], 'no-store');
  const submit = await request(bridge, '/submit', {
    headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(job)
  });
  assert.equal(submit.status, 200);
  assert.deepEqual(JSON.parse(submit.raw), { ok: true, summary: result.summary });
  assert.equal(await bridge.done, result);
  await assert.rejects(request(bridge, '/submit'), { code: 'ECONNREFUSED' });
});

test('exact loopback host, extension origin, authentication and method are mandatory', async t => {
  const bridge = await session(t);
  for (const headers of [
    { Host: 'localhost:' + bridge.port }, { Host: '127.0.0.1' }, { Origin: null },
    { Origin: 'null' }, { Origin: 'https://example.invalid' }, { Origin: first + '/' },
    { Origin: first.slice(0, -1) + 'q' }, { Origin: [first, second] }
  ]) {
    const response = await request(bridge, '/connect', { headers });
    assert.equal(response.status, 403);
    assert.equal(response.headers['access-control-allow-origin'], undefined);
  }
  for (const token of [null, bridge.pin + '0', (bridge.pin[0] === '0' ? '1' : '0') + bridge.pin.slice(1)]) {
    assert.equal((await request(bridge, '/connect', { headers: { 'X-Sourcing-Session': token } })).status, 403);
  }
  assert.equal((await request(bridge, '/connect', { method: 'GET' })).status, 405);
  assert.equal((await request(bridge, '/connect?token=invalid')).status, 404);
  for (const type of [null, 'text/plain', 'application/jsonp', 'application/json;charset=iso-8859-1']) {
    assert.equal((await request(bridge, '/connect', { headers: { 'Content-Type': type } })).status, 415);
  }
  // A rejected request cannot bind its own origin.
  assert.equal((await request(bridge, '/connect', { headers: { Origin: second } })).status, 200);
});

test('preflight is narrowly scoped and does not claim a session', async t => {
  const bridge = await session(t);
  const preflight = headers => request(bridge, '/submit', { method: 'OPTIONS', headers });
  const response = await preflight({
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'Content-Type, X-Sourcing-Session',
    'Access-Control-Request-Private-Network': 'true'
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers['access-control-allow-origin'], first);
  assert.equal(response.headers['access-control-allow-methods'], 'POST');
  assert.equal(response.headers['access-control-allow-headers'], 'content-type, x-sourcing-session');
  assert.equal(response.headers['access-control-allow-private-network'], 'true');
  assert.equal((await preflight({ 'Access-Control-Request-Headers': 'authorization' })).status, 403);
  assert.equal((await preflight({ 'Access-Control-Request-Method': 'PUT' })).status, 403);
  assert.equal((await preflight({ Origin: 'https://example.invalid' })).status, 403);
  assert.equal((await request(bridge, '/connect', { headers: { Origin: second } })).status, 200);
  assert.equal((await preflight({})).status, 403);
  assert.equal((await request(bridge, '/connect')).status, 403);
  assert.equal((await request(bridge, '/submit')).status, 403);
  assert.equal((await request(bridge, '/submit', { headers: { Origin: second } })).status, 200);
});

test('strict JSON and 8 MiB byte limit apply to both declared and streamed bodies', async t => {
  const bridge = await session(t);
  assert.equal((await request(bridge, '/connect', { body: '{"other":true}' })).status, 400);
  await request(bridge, '/connect');
  for (const body of ['null', '[]', '3', '{', Buffer.from([123, 34, 255, 34, 58, 49, 125])]) {
    assert.equal((await request(bridge, '/submit', { body })).status, 400);
  }
  const oversized = await request(bridge, '/submit', { headers: { 'Content-Length': limit + 1 } });
  assert.equal(oversized.status, 413);
  const exact = JSON.stringify({ x: 'a'.repeat(limit - 8) });
  assert.equal(Buffer.byteLength(exact), limit);
  const extra = await request(bridge, '/submit', { chunked: true, body: exact + ' ' });
  assert.equal(extra.status, 413);
  assert.equal((await request(bridge, '/submit', { body: exact })).status, 200);
});

test('parallel submits cannot replay a callback even on failure, and errors stay private', async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let count = 0;
  const bridge = await session(t, { onSubmit: async () => {
    count++;
    started.resolve();
    await release.promise;
    throw new Error('internal diagnostic');
  } });
  await request(bridge, '/connect');
  const response = request(bridge, '/submit');
  await started.promise;
  assert.equal((await request(bridge, '/submit')).status, 409);
  release.resolve();
  const failure = await response;
  assert.equal(failure.status, 500);
  assert.deepEqual(JSON.parse(failure.raw), { ok: false });
  assert.deepEqual(await bridge.done, { state: 'failed' });
  assert.equal(count, 1);
  await assert.rejects(request(bridge, '/submit'), { code: 'ECONNREFUSED' });
});

test('expiration and explicit close resolve once and release the port', async t => {
  const expired = await session(t, { ttlMs: 35 });
  assert.deepEqual(await expired.done, { state: 'expired' });
  expired.close();
  assert.deepEqual(await expired.done, { state: 'expired' });
  await assert.rejects(request(expired, '/connect'), { code: 'ECONNREFUSED' });
  const closed = await session(t);
  assert.notEqual(closed.pin, expired.pin);
  closed.close();
  closed.close();
  assert.deepEqual(await closed.done, { state: 'closed' });
  await assert.rejects(request(closed, '/connect'), { code: 'ECONNREFUSED' });
});

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sourcing-browser-failure-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function capture(product = {}) {
  return {
    mode: 'snapshot',
    capture: { channel: 'browser', collectedAt: '2026-07-01T10:00:00Z',
      issues: [{ stage: '1688', message: 'private observation' }] },
    products: [{ asin: 'DEMO000001', price: 24.88, ...product }],
    offers: { DEMO000001: [{ offerId: '123', sku: 'private variant', minPrice: 1 }] },
    evidence: {}
  };
}

async function submitCapture(t, job, dir) {
  const bridge = await session(t, { onSubmit: input => saveJob(input, dir) });
  await request(bridge, '/connect');
  const res = await request(bridge, '/submit', { body: JSON.stringify(job) });
  assert.equal(res.status, 200);
  return { local: await bridge.done, remote: JSON.parse(res.raw) };
}

test('reject invalid envelopes and preverified evidence before writing a snapshot', async t => {
  const dir = temporaryDirectory(t);
  const valid = capture();
  for (const invalid of [
    { ...valid, mode: 'live' }, { ...valid, capture: { channel: 'browser' } },
    { ...valid, surprise: 'private field' }, { ...valid, products: [{ asin: 'bad' }] },
    { ...valid, offers: { DEMO000001: 'bad' } },
    { ...valid, evidence: { DEMO000001: { match: 'verified' } } }
  ]) {
    await assert.rejects(saveJob(invalid, dir), error => !error.message.includes('private'));
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a bad observed price stops review but the original snapshot remains recoverable locally', async t => {
  const dir = temporaryDirectory(t);
  const job = capture({ price: 'private malformed price' });
  const { local, remote } = await submitCapture(t, job, dir);
  assert.deepEqual(remote, { ok: false, state: 'pipeline_failed' });
  assert.deepEqual(local, { state: 'pipeline_failed', snapshot: local.snapshot });
  assert.equal(path.dirname(local.snapshot), dir);
  assert.deepEqual(JSON.parse(fs.readFileSync(local.snapshot, 'utf8')), job);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(local.snapshot)]);
  const retry = await saveJob(job, dir);
  assert.notEqual(retry.snapshot, local.snapshot);
  assert.deepEqual(JSON.parse(fs.readFileSync(local.snapshot, 'utf8')), job);
});

test('a missing Excel executable preserves the JSON, reports the review counts and hides paths', async t => {
  const dir = temporaryDirectory(t);
  const original = process.env.SOURCING_PYTHON;
  t.after(() => {
    if (original === undefined) delete process.env.SOURCING_PYTHON;
    else process.env.SOURCING_PYTHON = original;
  });
  process.env.SOURCING_PYTHON = path.join(dir, 'missing-python-executable');
  const job = capture();
  const { local, remote } = await submitCapture(t, job, dir);
  assert.equal(local.summary.total, 1);
  assert.deepEqual(local, { state: 'excel_failed', snapshot: local.snapshot, summary: local.summary });
  assert.deepEqual(remote, { ok: false, state: 'excel_failed', summary: local.summary });
  assert.deepEqual(JSON.parse(fs.readFileSync(local.snapshot, 'utf8')), job);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(local.snapshot)]);
});

test('snapshot write failure neither runs review nor claims a saved path', async t => {
  const dir = temporaryDirectory(t);
  const file = path.join(dir, 'not-a-directory');
  fs.writeFileSync(file, 'untouched');
  const { local, remote } = await submitCapture(t, capture({ price: 'bad' }), file);
  assert.deepEqual(local, { state: 'snapshot_failed' });
  assert.deepEqual(remote, { ok: false, state: 'snapshot_failed' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'untouched');
});

test('closing during submission keeps the accepted result local, including a private diagnostic', async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const expected = { state: 'excel_failed', snapshot: 'private path',
    summary: { pass: 0, total: 3, diagnostic: 'internal' }, reason: 'private error' };
  const bridge = await session(t, { onSubmit: async () => {
    started.resolve();
    await release.promise;
    return expected;
  } });
  await request(bridge, '/connect');
  const response = request(bridge, '/submit');
  await started.promise;
  bridge.close();
  release.resolve();
  assert.deepEqual(await bridge.done, expected);
  assert.deepEqual(JSON.parse((await response).raw),
    { ok: false, state: 'excel_failed', summary: { pass: 0, total: 3 } });
});

test('only the local browser_status sees waiting, paired and submitting before the terminal result', async t => {
  // Load a private copy with the listener always bound to an ephemeral port.
  const file = require.resolve('../lib/browser-jobs.cjs');
  const localRequire = createRequire(file);
  const mod = { exports: {} };
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let bridge;
  const mockBridge = { startBridge: async ({ options }) => {
    bridge = await session(t, { options, onSubmit: async () => {
      started.resolve();
      return release.promise;
    } });
    return bridge;
  } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module: mod,
    require: name => name === './browser-bridge.cjs' ? mockBridge : localRequire(name) });
  const { call } = mod.exports;
  const status = () => call('browser_status', {});
  const expectPhase = async phase => {
    const current = await status();
    assert.equal(current.state, 'waiting');
    assert.equal(current.phase, phase);
    assert.equal(bridge.phase, phase);
    assert.deepEqual(Object.keys(current).sort(), ['expiresAt', 'phase', 'state']);
  };
  assert.equal((await status()).state, 'idle');
  const hello = await call('browser_start', {});
  assert.equal(hello.pin, bridge.pin);
  await expectPhase('waiting');
  assert.equal((await request(bridge, '/connect', { body: '{"x":1}' })).status, 400);
  await expectPhase('waiting');
  const reply = await request(bridge, '/connect');
  assert.deepEqual(Object.keys(JSON.parse(reply.raw)), ['options']);
  await expectPhase('paired');
  const response = request(bridge, '/submit');
  await started.promise;
  try { await expectPhase('submitting'); }
  finally { release.resolve({ state: 'pipeline_failed', snapshot: 'local path' }); }
  assert.deepEqual(JSON.parse((await response).raw), { ok: false, state: 'pipeline_failed' });
  assert.deepEqual(await status(), { state: 'pipeline_failed', snapshot: 'local path' });
});

test('pairing script identifies recoverable local failures without opening a session or echoing diagnostics', async () => {
  const source = fs.readFileSync(require.resolve('../scripts/pair-browser.cjs'), 'utf8');
  for (const state of ['snapshot_failed', 'pipeline_failed', 'excel_failed']) {
    const lines = [];
    const result = { state, error: 'private diagnostic' };
    if (state !== 'snapshot_failed') result.snapshot = 'local-only.json';
    const fakeJobs = { call: async name => name === 'browser_start' ? { pin: 'sample' } : result };
    const fakeProcess = {};
    await vm.runInNewContext(source, {
      require: key => key === '../lib/browser-jobs.cjs' ? fakeJobs : {},
      setTimeout: fn => fn(), process: fakeProcess,
      console: { log: s => lines.push(s), error: s => lines.push(s) }
    });
    const output = lines.join('\n');
    assert.equal(fakeProcess.exitCode, 4);
    assert.ok(output.includes(state));
    assert.equal(output.includes('local-only.json'), !!result.snapshot);
    assert.ok(!output.includes('private diagnostic'));
    assert.ok(output.includes(result.snapshot ? '离线重算' : '下载快照'));
  }
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startBridge } = require('../lib/browser-bridge.cjs');

const first = 'chrome-extension://' + 'a'.repeat(32);
const second = 'chrome-extension://' + 'p'.repeat(32);
const limit = 8 * 1024 * 1024;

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

'use strict';

const http = require('node:http');
const { randomInt, timingSafeEqual } = require('node:crypto');

const HOST = '127.0.0.1';
const MAX_BODY = 8 * 1024 * 1024;
const EXTENSION = /^chrome-extension:\/\/[a-p]{32}$/;
const ALLOWED_HEADERS = ['content-type', 'x-sourcing-session'];
const FAILURE_STATES = ['snapshot_failed', 'pipeline_failed', 'excel_failed'];

function submissionReply(result) {
  // File paths, individual observations and backend diagnostics stay in the local process.
  const ok = result.state === 'completed' || (result.state === undefined && !!result.summary);
  const reply = { ok };
  if (FAILURE_STATES.includes(result.state)) reply.state = result.state;
  if ((ok || result.state === 'excel_failed') && result.summary) {
    reply.summary = {};
    for (const key of ['total', 'pass', 'pending', 'reject', 'replace']) {
      const n = result.summary[key];
      if (Number.isSafeInteger(n) && n >= 0) reply.summary[key] = n;
    }
  }
  return JSON.stringify(reply);
}

function readBody(req) {
  return new Promise(resolve => {
    let size = 0;
    const chunks = [];
    req.on('error', () => resolve({ status: 400 }));
    req.on('data', chunk => {
      if (size > MAX_BODY) return;
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
      else {
        chunks.length = 0;
        resolve({ status: 413 });
      }
    });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        const job = JSON.parse(text);
        if (job && typeof job === 'object' && !Array.isArray(job)) return resolve({ job });
      } catch { /* Reject invalid JSON or encoding without echoing the input. */ }
      resolve({ status: 400 });
    });
  });
}

async function startBridge({ options = {}, onSubmit, port = 17654, ttlMs = 900000, captureMs } = {}) {
  if (typeof onSubmit !== 'function') throw new TypeError('onSubmit is required');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid port');
  if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 2147483647) throw new RangeError('Invalid ttlMs');
  if (captureMs != null && (!Number.isInteger(captureMs) || captureMs < 1 || captureMs > 3600000))
    throw new RangeError('Invalid captureMs');
  const connectReply = JSON.stringify({ options });
  const digits = () => String(randomInt(100000000)).padStart(8, '0');
  const pin = digits() + digits();
  const secret = Buffer.from(pin);
  let boundOrigin, timer, resolveDone, expiresAt;
  function deadline(ms) {
    clearTimeout(timer);
    expiresAt = new Date(Date.now() + ms).toISOString();
    timer = setTimeout(() => finish({ state: 'expired' }), ms);
  }
  let state = 'open';
  const done = new Promise(resolve => { resolveDone = resolve; });
  const sockets = new Set();
  const server = http.createServer({ headersTimeout: 10000, requestTimeout: 30000,
    connectionsCheckingInterval: 1000 }, (req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  server.setTimeout(30000);
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  function finish(result, replying) {
    if (state === 'done') return;
    state = 'done';
    clearTimeout(timer);
    server.close();
    // Preserve only the response being flushed. A partial upload must not delay shutdown.
    for (const socket of sockets) if (socket !== replying) socket.destroy();
    resolveDone(result);
  }

  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'close');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const send = (status, body = '{"ok":false}') => {
      res.statusCode = status;
      res.end(body);
    };
    const single = name => req.headersDistinct[name]?.length === 1 ? req.headers[name] : '';
    const origin = single('origin');
    if (single('host') !== HOST + ':' + port || !EXTENSION.test(origin) ||
        (boundOrigin && origin !== boundOrigin)) return send(403);
    if (req.url !== '/connect' && req.url !== '/submit') return send(404);
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (state !== 'open') return send(409);
    if (req.method === 'OPTIONS') {
      const method = req.headers['access-control-request-method'];
      const headers = req.headers['access-control-request-headers'];
      if ((method && method !== 'POST') ||
          (headers && headers.split(',').some(h => !ALLOWED_HEADERS.includes(h.trim().toLowerCase())))) {
        return send(403);
      }
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', ALLOWED_HEADERS.join(', '));
      if (req.headers['access-control-request-private-network'] === 'true') {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      return send(204, '');
    }
    if (req.method !== 'POST') return send(405);
    if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(single('content-type')) ||
        req.headers['content-encoding']) return send(415);
    const candidate = Buffer.from(single('x-sourcing-session'));
    if (candidate.length !== secret.length || !timingSafeEqual(candidate, secret)) return send(403);
    if (req.url === '/submit' && !boundOrigin) return send(409);
    if (Number(req.headers['content-length']) > MAX_BODY) return send(413);
    const { job, status } = await readBody(req);
    if (status) return send(status);
    // Another upload may have bound the extension or consumed the session while we read.
    if (state !== 'open') return send(409);
    if (boundOrigin && boundOrigin !== origin) return send(403);
    if (req.url === '/connect') {
      if (Object.keys(job).length) return send(400);
      if (!boundOrigin && captureMs) deadline(captureMs);
      boundOrigin = origin;
      return send(200, connectReply);
    }
    state = 'submitting';
    // Pairing expiry only limits acceptance. An accepted capture must finish saving.
    clearTimeout(timer);
    try {
      const result = await onSubmit(job);
      const body = submissionReply(result);
      if (state === 'done') return;
      send(200, body);
      finish(result, req.socket);
    } catch {
      // Never replay a callback that may already have written a report.
      if (state === 'done') return;
      send(500);
      finish({ state: 'failed' }, req.socket);
    }
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.removeListener('error', reject);
      server.on('error', () => finish({ state: 'failed' }));
      port = server.address().port;
      resolve();
    });
  });
  deadline(ttlMs);
  return {
    pin, port, done,
    get expiresAt() { return expiresAt; },
    get phase() { return state === 'open' ? (boundOrigin ? 'paired' : 'waiting') : state; },
    close() { if (state === 'open') finish({ state: 'closed' }); }
  };
}

module.exports = { startBridge };

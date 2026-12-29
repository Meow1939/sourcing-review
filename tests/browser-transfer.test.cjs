'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { splitSnapshot } = require('../browser/transfer.js');
const { validate } = require('../lib/pipeline.cjs');

const size = part => Buffer.byteLength(JSON.stringify(part), 'utf8');
const ids = ['DEMO000001', 'DEMO000002', 'DEMO000003', 'DEMO000004'];
function fixture() {
  const [a, b, c, d] = ids;
  return {
    mode: 'snapshot',
    products: ids.map((asin, i) => ({ asin, name: '五金支架🔩\n"套装" ' + i,
      imageBase64: Buffer.alloc(600 + i, i).toString('base64') })),
    offers: { [a]: [{ offerId: '21', title: '中文标题', skuId: '7', tiers: [{ tierMin: 10, quote: 4 }] }],
      [b]: [], [d]: [{ offerId: '24', detailError: '未核价' }] },
    evidence: { [b]: { proof: '包装\\尺寸', peaks: [0.3, null] }, [c]: { logo: false }, [d]: {} },
    costs: { fx: 7.1 },
    capture: { channel: 'browser', collectedAt: '2026-12-30T12:34:00.000Z', issues: [
      { asin: c, stage: '图片', message: '核对型号' },
      { stage: '卖家精灵', message: '没有下一页' },
      { asin: a, stage: '反查', message: '缺少自然词' },
      { asin: c, stage: '1688', message: '无报价' }
    ] }
  };
}
function subset(s, indexes) {
  const products = indexes.map(i => s.products[i]);
  const keep = id => products.some(p => p.asin === id);
  const pick = map => Object.fromEntries(Object.entries(map).filter(([id]) => keep(id)));
  return { ...s, products, offers: pick(s.offers), evidence: pick(s.evidence),
    capture: { ...s.capture, issues: s.capture.issues.filter(i => !i.asin || keep(i.asin)) } };
}

test('browser and Node expose the same API and preserve complete standalone snapshots', () => {
  const api = { TextEncoder };
  vm.runInNewContext(fs.readFileSync(require.resolve('../browser/transfer.js'), 'utf8'), api);
  assert.equal(globalThis.SourcingTransfer.splitSnapshot, splitSnapshot);
  const original = fixture();
  const before = structuredClone(original);
  const expected = [subset(original, [0, 1]), subset(original, [2, 3])];
  const max = Math.max(...expected.map(size));
  const parts = splitSnapshot(original, max);
  assert.deepEqual(parts, expected);
  assert.equal(JSON.stringify(api.SourcingTransfer.splitSnapshot(original, max)), JSON.stringify(parts));
  for (const part of parts) {
    assert.ok(size(part) <= max);
    validate(JSON.parse(JSON.stringify(part)));
  }
  assert.deepEqual(original, before);
});

test('greedy UTF-8 boundaries include quotes, shared issues and sparse map separators', () => {
  for (const shared of [true, false]) {
    const s = fixture();
    if (!shared) s.capture.issues = s.capture.issues.filter(i => i.asin);
    assert.ok(size(s) > JSON.stringify(s).length);
    assert.deepEqual(splitSnapshot(s, size(s)), [s]);
    assert.equal(splitSnapshot(s, size(s) - 1).length, 2);
    for (const end of [2, 3, 4]) {
      const n = size(subset(s, ids.slice(0, end).map((_, i) => i)));
      for (const limit of [n - 1, n, n + 1]) {
        const parts = splitSnapshot(s, limit);
        assert.equal(parts[0].products.length, limit < n ? end - 1 : end);
        assert.deepEqual(parts.flatMap(p => p.products), s.products);
        for (const part of parts) assert.ok(size(part) <= limit);
      }
    }
  }
});

test('8 MiB default splits only between ASINs and keeps image bytes verbatim', () => {
  const imageBase64 = 'a'.repeat(4 * 1024 * 1024);
  const s = { mode: 'snapshot', products: ids.slice(0, 2).map(asin => ({ asin, imageBase64 })) };
  const parts = splitSnapshot(s);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.flatMap(p => p.products), s.products);
  for (const part of parts) assert.ok(size(part) <= 8 * 1024 * 1024);
});

test('a single oversize item reports ASIN and byte limits without stripping evidence', () => {
  const s = fixture();
  s.products[2].imageBase64 += 'b'.repeat(2048);
  const actual = size(subset(s, [2]));
  assert.throws(() => splitSnapshot(s, actual - 1), err =>
    err instanceof RangeError && err.message.includes(ids[2]) &&
      err.message.includes(String(actual)) && err.message.includes(String(actual - 1)));
  assert.equal(splitSnapshot(s, actual).flatMap(p => p.products).length, 4);
});

test('invalid budgets, duplicates and orphan evidence fail before any partial output', () => {
  const s = fixture();
  for (const n of [0, -1, 1.5, Infinity, '123']) assert.throws(() => splitSnapshot(s, n), /maxBytes/);
  assert.throws(() => splitSnapshot({ ...s, mode: 'live' }), /快照/);
  assert.throws(() => splitSnapshot({ ...s, products: [] }), /快照/);
  assert.throws(() => splitSnapshot({ ...s, products: [...s.products, s.products[0]] }), /重复/);
  assert.throws(() => splitSnapshot({ ...s, evidence: { DEMO999999: {} } }), /evidence/);
  assert.throws(() => splitSnapshot({ ...s, offers: { DEMO999999: [] } }), /offers/);
  s.capture.issues.push({ asin: 'DEMO999999', stage: '图片', message: '缺失' });
  assert.throws(() => splitSnapshot(s), /ASIN/);
});

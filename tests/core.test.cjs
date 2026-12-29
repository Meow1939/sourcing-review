const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const {evaluate} = require('../core.js');

// 合成的边界案例，净利率和五词占比恰好均为 35%。
const base = {
  price: 20, fx: 7, commission: 15, lowFee: 3, highFee: 4, other: 2,
  length: 30, width: 20, height: 10, weight: 0.8, divisor: 6000, seaRate: 10,
  target: 35, adBudget: 30, adLimit: 35,
  quote: 15, pack: 2, units: 4, moq: 10, match: 'verified',
  peaks: [1, 1.1, 1.2, 1.3, 2.4],
};
const run = changes => evaluate({...base, ...changes});

test('两季取低、广告预算单列，恰好达标可通过', () => {
  const r = run();
  assert.equal(r.status, 'pass');
  assert.equal(r.peakCount, 5);
  assert.equal(r.peakSum, 7);
  assert.equal(r.adRatio, 35);
  assert.equal(r.lowMargin, 40);
  assert.equal(r.highMargin, 35);
  assert.equal(r.netMargin, 5);
  assert.equal(r.profit, 7);
  assert.equal(r.cap, 30);
  assert.equal(run({lowFee: 4, highFee: 3}).profit, 7);
  assert.equal(run({quote: 15.00001}).status, 'reject');
  assert.equal(run({peaks: [1, 1.1, 1.2, 1.3, 2.40001]}).status, 'reject');
});

test('分摊差额小于一分钱时，余量与判定采用同一未舍入值', () => {
  const input = {fx:7.0015, quote:45.01, pack:3, units:2};
  const r = run(input);
  assert.equal(r.status, 'pass');
  assert.equal(r.cap, 30);
  assert.ok(r.reference > r.cap && r.headroom > 0 && r.headroom < 0.01);
  const over = run({...input,quote:45.02});
  assert.equal(over.status, 'reject');
  assert.ok(over.headroom < 0 && over.headroom > -0.01);
  assert.equal(run().headroom, 0);
  assert.equal(run({quote:null}).headroom, null);
});

test('体积重和实重取大，费用不在中间步骤舍入', () => {
  assert.equal(run().volumeKg, 1);
  assert.equal(run().billKg, 1);
  assert.equal(run({weight: '1.1234'}).sea, 11.234);
  assert.equal(run({weight: '1.1234'}).cap, 28.76);
  assert.equal(run({other: '32.001'}).cap, -0.01);
  assert.equal(run({weight: 1.1, seaRate: 9.9}).cap, 29.11);
});

test('每包和每套件数换算，起订货款单列，允许拆包', () => {
  assert.equal(run().reference, 30);
  assert.equal(run().cost, 30);
  assert.equal(run().order, 150);
  assert.equal(run({pack: 12, units: 3}).cost, 3.75);
  assert.equal(run({pack: 48, units: 48}).cost, 15);
  for (const key of ['units', 'pack']) {
    for (const bad of [0, '', ' ', null, -1, 1.5, '十']) {
      const r = run({[key]: bad});
      assert.equal(r.cost, null);
      assert.equal(r.reference, null);
      assert.equal(r.status, 'pending');
    }
  }
  assert.equal(run({moq: ''}).order, null);
  assert.equal(run({moq: ''}).status, 'pending');
});

test('未核或不同款不能计利润，超预算的参考货值不能淘汰 ASIN', () => {
  for (const match of ['unknown', 'mismatch', '', 'other']) {
    const r = run({match, quote: 500});
    assert.equal(r.reference, 1000);
    assert.equal(r.cost, null);
    assert.equal(r.profit, null);
    assert.equal(r.lowMargin, null);
    assert.equal(r.highMargin, null);
    assert.equal(r.status, match === 'mismatch' ? 'replace' : 'pending');
    assert.match(r.reasons.join(' '), /参考货值超过上限/);
  }
});

test('缺词只累计有效峰值，部分已超则提前淘汰', () => {
  const partial = run({peaks: ['3.50', '', null, 3.5, 0]});
  assert.equal(partial.peakCount, 2);
  assert.equal(partial.peakSum, 7);
  assert.equal(partial.adRatio, null);
  assert.equal(partial.status, 'pending');
  assert.equal(run({match: 'mismatch', peaks: [7.01]}).status, 'reject');
  assert.equal(run({peaks: [1, 1.1, 1.2, 1.3, 2.4, 100]}).adRatio, 35);
});

test('缺入库费仅保留乐观上限，已知零费用可以计算', () => {
  const r = run({other: ''});
  assert.equal(r.cap, 32);
  assert.equal(r.netMargin, null);
  assert.equal(r.profit, null);
  assert.equal(r.status, 'pending');
  assert.equal(run({other: 0}).profit, 9);
  assert.equal(run({other: -1}).cap, null);
  assert.equal(run({lowFee: ''}).cap, null);
  assert.equal(run({adBudget: 0}).profit, 49);
  assert.equal(run({adBudget: ''}).profit, null);
});

test('已知费用已超预算时无需等待其余字段', () => {
  assert.equal(run({quote: '', highFee: 20, other: ''}).status, 'reject');
  assert.equal(run({match: 'unknown', height: '', weight: 20}).status, 'reject');
  assert.equal(run({lowFee: '', quote: 18}).status, 'reject');
});

test('空白、负数、异常类型、超高精度输入均不会产生 NaN 或 Infinity', () => {
  const exact = {...base};
  for (const key in base) {
    if (typeof base[key] === 'number' && !['moq', 'pack', 'units'].includes(key)) {
      exact[key] = '1.000000000000000000000001';
    }
  }
  for (const r of [evaluate(exact), evaluate(null), evaluate(), run({price: '1e999', peaks: {}}),
    ...[0, -5, '0x40', 'hello', {}, NaN, Infinity, true].map(price => run({price}))]) {
    assert.notEqual(r.status, 'pass');
    assert.ok(r.reasons.length > 0);
    for (const key of Object.keys(r)) {
      if (!['status', 'reasons'].includes(key)) assert.ok(r[key] === null || Number.isFinite(r[key]), key);
    }
  }
});

test('离线浏览器脚本与 CommonJS 接口一致', () => {
  const context = {};
  vm.runInNewContext(readFileSync(require.resolve('../core.js'), 'utf8'), context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.SourcingReview.evaluate(base))), run());
});

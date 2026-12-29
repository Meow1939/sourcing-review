'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { read } = require('../browser/seller.js');
const page = { href: 'https://www.sellersprite.com/v3/products?token=private' };
const asin = 'DEMO000001';

// Tiny synthetic rendered tree. No browser, network, HTML parser or external fixtures.
function element(tag, label = '', attrs = {}, children = []) {
  const node = {
    tagName: tag.toUpperCase(), ...attrs, children,
    get textContent() { throw Error('Do not read unrendered text'); },
    get innerText() {
      if (!this.checkVisibility()) throw Error('Hidden node was read');
      return [label, ...children.filter(c => c.checkVisibility()).map(c => c.innerText)]
        .filter(Boolean).join(tag === 'tr' ? '\t' : '\n');
    },
    getAttribute(k) { return attrs[k] ?? null; },
    checkVisibility() { return !this.hidden && (!this.parentElement || this.parentElement.checkVisibility()); },
    querySelectorAll(selector) {
      const matches = child => selector.split(',').some(part => {
        const s = part.trim();
        if (s.startsWith('.')) return s.slice(1) === child.className;
        if (s.startsWith('#')) return s.slice(1) === child.id;
        const m = s.match(/^([a-z]*)(?:\[(\w+)(?:="([^"]+)")?\])?$/);
        return m && (!m[1] || m[1].toUpperCase() === child.tagName) &&
          (!m[2] || (m[3] ? child[m[2]] === m[3] : Object.hasOwn(child, m[2])));
      });
      return children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
  };
  for (const child of children) child.parentElement = node;
  return node;
}
function doc(label, ...children) {
  const body = element('body', label, {}, children);
  return { body, querySelectorAll: s => body.querySelectorAll(s),
    get cookie() { throw Error('No cookie access'); }, get scripts() { throw Error('No script access'); } };
}
const row = (tag, values, hidden = false) => element('tr', '', { hidden },
  values.map(v => typeof v === 'string' ? element(tag, v) : v));
const table = (labels, ...rows) => element('table', '', {}, [row('th', labels), ...rows.map(r => row('td', r))]);
const anchor = (key, host = 'www.amazon.com') =>
  element('a', 'Example hardware', { href: 'https://' + host + '/dp/' + key + '?tag=private' });
const card = (text, ...parts) => element('div', text, { className: 'product-card' }, parts);

test('product research stacked labels, marketplace switcher and explicit 30-day period', () => {
  const switcher = '美国站 日本站 英国站 德国站 法国站 意大利 西班牙 加拿大 印度站 墨西哥';
  const selected = value => element('span', value, {className:'is-active'});
  const data = () => table(['产品信息 数据解释', '销量(父)\n增长率', '子体销量\n子体销售额', '价格\nQ&A',
    '评分数\n月新增', '评分\n留评率', 'FBA\n毛利率', '上架时间', '配送\n买家运费'],
    [element('td','',{},[anchor(asin)]),'1,234\n10%','84\n$2000','$23.99\n88','193\n+4','4.0\n6%',
      '$4.12\n55%', '2026-02-03\n150天','FBM\n$0.00']);
  const [p] = read(doc(switcher, selected('最近30天'), data()), page).products;
  assert.deepEqual([p.asin,p.sales,p.parentSales,p.price,p.ratings,p.rating,p.fbaEstimate,p.listed,p.fulfillment],
    [asin,84,1234,23.99,193,4,4.12,'2026-02-03','FBM']);
  assert.equal(p.reviews,undefined);
  const [prior] = read(doc(switcher, selected('2026-04'), data()), page).products;
  assert.equal(prior.sales,undefined);
  assert.equal(prior.childSalesHint,84);
  assert.equal(read(doc(switcher,selected('日本站'),data()),page).kind,'unknown');
  const withoutLink=()=>table(['子 ASIN','价格\nQ&A'],[asin,'$20\n12']);
  assert.equal(read(doc(switcher,withoutLink()),page).kind,'unknown');
  assert.equal(read(doc(switcher,selected('美国站'),withoutLink()),page).kind,'products');
});

test('a priced product card cannot mask a matching reverse-lookup summary', () => {
  const header='美国站\n关键词反查\nASIN: DEMO000001\n自然流量词: 2\n广告流量词: 8';
  const view = id => doc(header,card('Price: $22',anchor(id)));
  assert.equal(read(view(asin),page).kind,'products');
  const reverse=read(view(asin),page,'traffic');
  assert.equal(reverse.kind,'traffic');
  assert.deepEqual([reverse.asin,reverse.traffic.organicWords,reverse.traffic.paidWords],[asin,2,8]);
  assert.equal(read(view('DEMO000002'),page,'traffic').kind,'unknown');
});

test('product traffic includes the reporting period from the same row', () => {
  const t = table(['子 ASIN', '标题', '广告流量词', '统计周期'], [asin, 'Sample', '10', '近 7 天']);
  const [p] = read(doc('美国站', t), page).products;
  assert.equal(p.trafficPeriod, '近 7 天');
  assert.equal(p.paidWords, 10);
});

test('Chinese product labels preserve scope, measurements, zeros and canonical links', () => {
  const img = element('img', '', { currentSrc: 'https://m.media-amazon.com/images/I/sample.jpg?secret=private' });
  const cell = element('td', '', {}, [anchor(asin), img]);
  const t = table(['商品信息', '价格($)', '类目', '星级', '评分数', '文字评论数', '卖家所属地', '配送方式',
    '上架日期', '包装尺寸(cm)', '包装毛重(g)', '近30天子ASIN销量', '月销量', '父体月销量', 'FBA费用'],
    [cell, '$25.80', 'Hardware', '4.0', '234', '0', 'CN', 'FBA', '2026年1月2日', '30 × 20 × 2',
      '500', '125', '189', '1,255', '$3.25']);
  const result = read(doc('美国站', t), page);
  assert.equal(result.kind, 'products');
  assert.equal(result.products.length, 1);
  const [p] = result.products;
  assert.deepEqual([p.asin, p.title, p.price, p.category, p.rating, p.ratings, p.reviews],
    [asin, 'Example hardware', 25.8, 'Hardware', 4, 234, 0]);
  assert.deepEqual([p.sales, p.otherSales, p.parentSales, p.listed], [125, 189, 1255, '2026-01-02']);
  assert.deepEqual([p.sellerCountry, p.fulfillment, p.length, p.width, p.height, p.weight], ['CN', 'FBA', 30, 20, 2, 0.5]);
  assert.equal(p.imageUrl, 'https://m.media-amazon.com/images/I/sample.jpg');
  assert.equal(p.fbaEstimate, 3.25);
  for (const k of ['lowFee', 'highFee', 'commission', 'logo', 'usPriceVerified']) assert.equal(k in p, false);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('English product cards keep purchase floors separate and hide unsupported image hosts', () => {
  const item = card('ASIN: DEMO000001\nTitle: Synthetic bracket\nPrice: US$19.99\nChild sales (last 30 days): 100+\n' +
    'Package dimensions: 10 x 5 x 2 inches\nPackage weight: 8 ounces\nFulfillment: FBM\nRating: 4.2 out of 5\n' +
    'Organic keywords: 83\nPaid keywords: 13\nOrganic traffic share: 75%\nPaid traffic share: 25%',
  element('img', '', { src: 'https://example.invalid/private.png' }));
  const { products: [p] } = read(doc('Marketplace: US', item), page);
  assert.deepEqual([p.price, p.fulfillment, p.rating, p.salesFloor], [19.99, 'FBM', 4.2, 100]);
  assert.deepEqual([p.length, p.width, p.height, p.weight], [25.4, 12.7, 5.08, 0.226796185]);
  assert.deepEqual([p.organicWords, p.paidWords, p.organicTraffic, p.paidTraffic], [83, 13, 0.75, 0.25]);
  assert.equal('sales' in p || 'imageUrl' in p, false);
});

test('hidden or duplicate rows, mismatched ASIN links and imprecise values are not promoted', () => {
  const labels = ['ASIN', 'Title', 'Price', 'Monthly sales', 'Rating count', 'Package dimensions', 'Weight', 'Listing date'];
  const t = table(labels, [asin, 'Visible sample', '$13 – $25', '1.2K', '512', '10x8x1', '1 kg', '2026-02-30'],
    [asin, 'Duplicate', '$20', '', '', '', '', ''],
    ['DEMO000004', element('td', '', {}, [anchor('DEMO000005')]), '$30', '', '', '', '', '']);
  t.children.unshift(row('td', ['DEMO000003', 'Hidden private sample', '$1', '', '', '', '', ''], true));
  const result = read(doc('站点：美国', t), page);
  assert.equal(result.products.length, 1);
  const [p] = result.products;
  assert.equal(p.name, 'Visible sample');
  assert.equal(p.ratings, 512);
  for (const k of ['sales', 'otherSales', 'reviews', 'price', 'length', 'weight', 'listed']) assert.equal(k in p, false, k);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('traffic requires one ASIN, distinguishes SP keywords and ignores word percentages', () => {
  const data = '美国站\n关键词反查\nASIN: DEMO000001\n自然流量词\n1,050\nSP广告词：99\n' +
    '广告流量词占比: 28%\n自然流量占比: 72%\n广告流量占比: 28%';
  const r = read(doc(data), page);
  assert.equal(r.kind, 'traffic');
  assert.equal(r.asin, asin);
  assert.deepEqual(r.products, []);
  assert.deepEqual([r.traffic.organicWords, r.traffic.spWords, r.traffic.organicTraffic, r.traffic.paidTraffic],
    [1050, 99, 0.72, 0.28]);
  assert.equal('paidWords' in r.traffic, false);
  assert.equal(read(doc(data + '\nASIN: DEMO000002'), page).kind, 'unknown');
  const t = table(['ASIN', 'Organic keywords', 'Ad keywords', 'Organic traffic', 'Ad traffic'], [asin, '41', '3', '90%', '10%']);
  const en = read(doc('Marketplace: US\nTraffic analysis', t), page);
  assert.equal(en.kind, 'traffic');
  assert.deepEqual([en.asin, en.traffic.organicWords, en.traffic.paidWords], [asin, 41, 3]);
});

test('blocked states, unknown or conflicting markets and off-site pages never yield products', () => {
  const product = () => card('ASIN: DEMO000001\nTitle: Sample', anchor(asin));
  for (const body of ['美国站\n请先登录', '美国站\n拖动滑块', 'Sign in to continue', 'Security verification']) {
    const result = read(doc(body, product()), page);
    assert.equal(result.kind, 'blocked');
    assert.deepEqual(result.products, []);
  }
  assert.equal(read(doc('美国站', product(), element('input', '', { type: 'password' })), page).kind, 'blocked');
  assert.equal(read(doc('Marketplace: CA', product()), page).kind, 'unknown');
  assert.equal(read(doc('美国站\n日本站', product()), page).kind, 'unknown');
  assert.equal(read(doc('美国站', product()), 'https://sellersprite.com.example.invalid/').kind, 'unknown');
  assert.equal(read(doc('', card('ASIN: DEMO000001\nTitle: Sample')), page).kind, 'unknown');
  assert.equal(read(doc('', product()), page).kind, 'products');
  assert.equal(read(doc('美国站', card('Title: Sample', anchor(asin, 'www.amazon.ca'))), page).kind, 'unknown');
});

test('extension UMD entry executes without a module or browser APIs', () => {
  const context = { URL };
  vm.runInNewContext(fs.readFileSync(require.resolve('../browser/seller.js'), 'utf8'), context);
  const out = context.SellerPage.read(doc('美国站', card('ASIN: DEMO000001\n产品标题：示例')), page);
  assert.equal(JSON.parse(JSON.stringify(out)).products[0].name, '示例');
});

test('selected markets and aggregate traffic are kept separate from multi-ASIN or keyword detail rows', () => {
  const selectUS = () => element('div', 'United States', { className: 'marketplace-selector' });
  const report = '流量分析\nASIN: DEMO000001\n统计周期：近30天\n自然流量词 40 (80%)\n广告流量词 10 (20%)';
  const r = read(doc(report, selectUS()), 'https://cn.sellersprite.com/v3/traffic');
  assert.deepEqual([r.kind, r.traffic.organicWords, r.traffic.paidWords, r.traffic.trafficPeriod], ['traffic', 40, 10, '近30天']);
  assert.equal('organicTraffic' in r.traffic, false);
  assert.equal(read(doc(report + ', DEMO000002\nASIN: DEMO000001, DEMO000002', selectUS()), page).kind, 'unknown');
  const perKeyword = table(['ASIN', 'Keyword', 'Organic traffic', 'Paid traffic'], [asin, 'test term', '80%', '20%']);
  assert.equal(read(doc('美国站\n流量分析\nASIN: DEMO000001', perKeyword), page).kind, 'unknown');
});

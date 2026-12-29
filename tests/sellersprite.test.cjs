'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { discover } = require('../lib/sellersprite.cjs');

// No credentials, transport or network. All identifiers and metrics are synthetic.
const asin = 'DEMO000001';
const keyword = 'steel bracket';
const query = { keyword, traffic: true };
function snapshot(key = asin) {
  const hit = (name, volume, types, weight, naturalRatio, adRatio) => ({
    keyword: name, searchVolume: volume, trafficWordTypes: types, trafficShare: weight,
    matchedAsins: [{ asin: key, trafficShare: weight, naturalRatio, adRatio }]
  });
  return {
    marketplace: 'US', dataRange: 'LAST_30_DAYS', dataMonth: null,
    periodStart: '2026-01-01', periodEnd: '2026-01-30',
    summary: {
      allAnalyzed: true, analyzedAsinCount: 1, asins: [{ asin: key, analyzed: true }],
      keywordCount: 3, typeStats: { natural: 2, sp: 1, sponsorBrand: 1, sponsorVideo: 1 },
      organicShare: 2 / 3, adShare: 1 / 3
    },
    page: { cursor: 0, hasMore: false, truncated: false },
    items: [
      hit('other', 20000, ['ORGANIC'], 0.5, 1, 0),
      hit('Steel   BRACKET', 500, ['ORGANIC', 'ADS', 'SPONSOR_BRAND'], 0.3, 0.5, 0.5),
      hit('fixture', 223, ['SPONSOR_VIDEO'], 0.2, 0, 1)
    ]
  };
}
async function one(data) {
  const [row] = await discover(query, async name => name === 'asin_list' ? { items: [{ asin }] } : data);
  return row;
}

test('US title search uses offsets, explicit field selection and one call by default', async () => {
  const calls = [];
  const [row] = await discover({ keyword: '  steel bracket ', page: 3, limit: 5 }, async (name, args) => {
    calls.push({ name, args });
    return { result: { data: { dataMode: 'NEAR_30_DAYS', dataMonth: null, items: [{
      asin: asin.toLowerCase(), title: 'Example product', brand: 'Example', price: 22.5, currency: 'USD',
      imageUrl: 'https://example.invalid/1.jpg', nodeLabelPath: 'Hardware > Brackets',
      sellerName: 'Example Seller', sellerNation: 'CN', fulfillment: 'FBM',
      rating: 4, totalReview: 0, reviewCount: 91, childReviewCount: 61,
      parent: 'DEMO000000', availableDate: '2025-10-10', amzUnit: 2000, amzUnitDate: '2026-01-30',
      monthlySales: 4100, monthlySalesScope: 'representative_variant', fba: 3.2,
      pkgDimensions: '10 x 5 x 2 inches', pkgWeight: '8 ounces', pkgDimensionType: 'STANDARD'
    }] } } };
  });
  assert.equal(calls.length, 1);
  const [{ name, args }] = calls;
  assert.equal(name, 'asin_list');
  const { includeFields, ...filters } = args;
  assert.deepEqual(filters, { marketplace: 'US', keyword, searchType: 'TITLE', page: { cursor: 10, size: 5 } });
  for (const field of ['asin', 'amzUnit', 'totalReview', 'childReviewCount', 'pkgWeight', 'imageUrl'])
    assert.ok(includeFields.includes(field));
  assert.deepEqual(row, {
    asin, keyword, name: 'Example product', title: 'Example product', brand: 'Example', price: 22.5, currency: 'USD',
    url: 'https://www.amazon.com/dp/' + asin, imageUrl: 'https://example.invalid/1.jpg',
    source: 'SellerSprite asin_list (US)', category: 'Hardware > Brackets', seller: 'Example Seller',
    sellerCountry: 'CN', fulfillment: 'FBM', rating: 4, reviews: 0, ratings: 91, childRatings: 61,
    parentAsin: 'DEMO000000', listedHint: '2025-10-10', salesFloor: 2000, amzUnitDate: '2026-01-30',
    otherSales: 4100, monthlySalesScope: 'representative_variant', fbaEstimate: 3.2,
    packageDimensionsRaw: '10 x 5 x 2 inches', packageWeightRaw: '8 ounces', packageTier: 'STANDARD',
    length: 25.4, width: 12.7, height: 5.08, weight: 0.226796185
  });
});

test('only labeled package measures are converted, ambiguous and non-USD fields stay unset', async () => {
  const [metric, unknown] = await discover({ keyword }, async () => ({ items: [
    { asin, pkgDimensions: '300 mm × 22 cm × 5 cm', pkgWeight: '400克', fulfillment: 'FBA' },
    { asin: 'DEMO000002', currency: 'CAD', price: 23, fba: 3.6, amzUnit: 0,
      reviewCount: 123, rating: -1, imageUrl: 'javascript:invalid()', pkgDimensions: '10x10x1',
      pkgWeight: '1 lb 8 oz', dimensions: '2x2x2 cm', weight: '1 kg' }
  ] }));
  assert.deepEqual([metric.length, metric.width, metric.height, metric.weight], [30, 22, 5, 0.4]);
  assert.equal(metric.fulfillment, 'FBA');
  assert.equal(unknown.packageWeightRaw, '1 lb 8 oz');
  assert.equal(unknown.ratings, 123);
  for (const k of ['price', 'sales', 'salesFloor', 'fbaEstimate', 'reviews', 'rating', 'length', 'weight', 'imageUrl'])
    assert.equal(k in unknown, false, k);
});

test('single-child reverse lookup deduplicates paid types and weights per-keyword ratios', async () => {
  let count = 0;
  const [row] = await discover(query, async (name, args) => {
    count++;
    if (name === 'asin_list') return { items: [{ asin }] };
    assert.equal(name, 'keyword_asin_list');
    assert.deepEqual(args, {
      marketplace: 'US', asins: [asin], dataRange: 'LAST_30_DAYS', page: { cursor: 0, size: 100 },
      includeFields: ['keyword', 'searchVolume', 'trafficShare', 'trafficWordTypes', 'matchedAsins']
    });
    return { data: { result: snapshot() } };
  });
  assert.equal(count, 2);
  assert.equal(row.trafficStatus, 'complete');
  assert.equal(row.trafficPeriod, '2026-01-01 / 2026-01-30');
  assert.equal(row.monthlySearch, 500);
  assert.deepEqual([row.organicWords, row.spWords, row.paidWords], [2, 1, 2]);
  assert.equal(row.organicTraffic, 0.65);
  assert.equal(row.paidTraffic, 0.35);
});

test('partial coverage retains summary counts but never promotes SP or word shares', async () => {
  for (const mutate of [
    d => { d.page.hasMore = true; }, d => { d.page.truncated = true; },
    d => { d.summary.keywordCount = 4; }, d => { d.items[0].keyword = 'fixture'; },
    d => { delete d.page; }
  ]) {
    const data = snapshot();
    mutate(data);
    const row = await one(data);
    assert.equal(row.trafficStatus, 'partial');
    assert.equal(row.organicWords, 2);
    assert.equal(row.spWords, 1);
    for (const k of ['paidWords', 'organicTraffic', 'paidTraffic']) assert.equal(k in row, false, k);
  }
});

test('weight gaps and missing ratios prevent traffic, unknown types prevent paid count', async () => {
  for (const mutate of [
    d => { d.items[0].matchedAsins[0].trafficShare = 0.4; },
    d => { d.items[0].matchedAsins[0].adRatio = null; },
    d => { d.items[0].matchedAsins[0].adRatio = 0.1; }
  ]) {
    const data = snapshot();
    mutate(data);
    const row = await one(data);
    assert.equal(row.trafficStatus, 'partial');
    assert.equal(row.paidWords, 2);
    assert.equal('organicTraffic' in row, false);
    assert.equal('paidTraffic' in row, false);
  }
  const changed = snapshot();
  changed.items[0].trafficWordTypes = ['UNKNOWN'];
  changed.items[1].keyword = 'steel bracket extended';
  const row = await one(changed);
  assert.equal(row.organicTraffic, 0.65);
  assert.equal('monthlySearch' in row, false);
  assert.equal('paidWords' in row, false);
  const inconsistent = snapshot();
  inconsistent.summary.typeStats.sp = 2;
  assert.equal('paidWords' in await one(inconsistent), false);
  const mixed = snapshot();
  mixed.items[0].matchedAsins[0].asin = 'DEMO000002';
  assert.equal((await one(mixed)).trafficStatus, 'unavailable');
});

test('a failed lookup preserves each product, avoids duplicate calls and omits private errors', async () => {
  const calls = [];
  const rows = await discover({ ...query, limit: 2 }, async (name, args) => {
    if (name === 'asin_list') return { items: [
      { asin, price: 23 }, { asin: asin.toLowerCase() }, { asin: 'bad' }, { asin: 'DEMO000002' }, { asin: 'DEMO000003' }
    ] };
    const [key] = args.asins;
    calls.push(key);
    if (key === asin) throw new Error('private example');
    return snapshot(key);
  });
  assert.deepEqual(calls, [asin, 'DEMO000002']);
  assert.deepEqual(rows.map(r => r.trafficStatus), ['unavailable', 'complete']);
  assert.equal(rows[0].price, 23);
  assert.doesNotMatch(JSON.stringify(rows), /private example/);
  for (const data of [snapshot('DEMO000002'), { ...snapshot(), dataRange: 'MONTH' }, { success: false }]) {
    const row = await one(data);
    assert.equal(row.trafficStatus, 'unavailable');
    assert.equal('organicWords' in row, false);
  }
});

test('validation precedes quota use and rejects malformed or archived lists', async () => {
  let calls = 0;
  for (const options of [{ keyword: ' ' }, { limit: 101 }, { page: 0 }, { limit: 100, page: 22 }, { traffic: 'false' }])
    await assert.rejects(discover({ keyword, ...options }, async () => { calls++; }), /keyword|limit|page|traffic/);
  assert.equal(calls, 0);
  for (const data of [
    { data: {} }, { items: [{ asin: 'oops' }] }, { items: [], marketplace: 'CA' }, { items: [], dataMode: 'MONTHLY' }
  ]) await assert.rejects(discover({ keyword }, async () => data), /SellerSprite/);
  const empty = await discover({ keyword, limit: 100, page: 21 }, async (_, args) => {
    assert.equal(args.page.cursor, 2000);
    return { items: [] };
  });
  assert.deepEqual(empty, []);
});

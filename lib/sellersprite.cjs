'use strict';

// SellerSprite v2. Transport, credentials and quota approval belong to the caller.
const productFields = [
  'asin', 'title', 'brand', 'price', 'currency', 'imageUrl', 'nodeLabelPath',
  'rating', 'totalReview', 'reviewCount', 'childReviewCount', 'availableDate',
  'sellerNation', 'sellerName', 'fulfillment', 'parent', 'amzUnit', 'amzUnitDate',
  'monthlySales', 'monthlySalesScope', 'pkgDimensions', 'pkgWeight', 'pkgDimensionType',
  'dimensionsType', 'fba'
];
const trafficFields = ['keyword', 'searchVolume', 'trafficShare', 'trafficWordTypes', 'matchedAsins'];
const adTypes = new Set(['ADS', 'SPONSOR_BRAND', 'SPONSOR_VIDEO']);
const knownTypes = new Set([
  ...adTypes, 'ORGANIC', 'AMAZON_CHOICE', 'EDITORIAL_RECOMMENDATION', 'FOUR_STAR',
  'HIGHLY_RATED', 'PRIMARY', 'PRECISE', 'PRECISE_LONG_TAIL', 'EFFECTIVE',
  'CONVERSION_EXCELLENT', 'CONVERSION_STABLE', 'CONVERSION_LOST', 'INVALID'
]);

const text = value => typeof value === 'string' ? value.trim() || undefined : undefined;
const token = value => text(value)?.toLowerCase().replace(/\s+/gu, ' ');
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const positive = n => Number.isFinite(n) && n > 0 ? n : undefined;
const ratio = n => Number.isFinite(n) && n >= 0 && n <= 1;
const compact = obj => Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined));
function asin(value) {
  const key = text(value)?.toUpperCase();
  return /^[A-Z0-9]{10}$/.test(key) ? key : undefined;
}
function imageUrl(value) {
  try {
    const url = new URL(text(value));
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* An absent or malformed main image is missing evidence. */ }
}

// Keep the native envelope that contains items and its corresponding pagination metadata.
function unwrap(data, tool) {
  for (let i = 0; i < 5 && data && typeof data === 'object'; i++) {
    if (data.isError || data.error || data.success === false) break;
    if (Array.isArray(data.items)) return data;
    data = data.data ?? data.result;
  }
  throw new Error(`SellerSprite ${tool} 未返回有效的 items 数组`);
}

const cm = new Map([
  ['cm', 1], ['厘米', 1], ['centimeters', 1], ['centimeter', 1],
  ['mm', 0.1], ['毫米', 0.1], ['millimeters', 0.1], ['millimeter', 0.1],
  ['in', 2.54], ['inch', 2.54], ['inches', 2.54], ['英寸', 2.54], ['"', 2.54]
]);
const kg = new Map([
  ['kg', 1], ['千克', 1], ['公斤', 1], ['kilograms', 1], ['kilogram', 1],
  ['g', 0.001], ['克', 0.001], ['grams', 0.001], ['gram', 0.001],
  ['lb', 0.45359237], ['lbs', 0.45359237], ['pounds', 0.45359237], ['pound', 0.45359237],
  ['oz', 0.028349523125], ['ounces', 0.028349523125], ['ounce', 0.028349523125]
]);
function measure(raw, units) {
  const parts = text(raw)?.toLowerCase().match(/^([0-9]+(?:\.[0-9]+)?)\s*([^\s\d.]+)?$/u);
  if (!parts || (parts[2] && !units.has(parts[2])) || !positive(+parts[1])) return;
  return { value: +parts[1], scale: units.get(parts[2]) };
}
function packaging(item) {
  const out = {
    packageDimensionsRaw: text(item.pkgDimensions), packageWeightRaw: text(item.pkgWeight),
    packageTier: text(item.pkgDimensionType), dimensionsType: text(item.dimensionsType)
  };
  const mass = measure(item.pkgWeight, kg);
  if (mass?.scale) out.weight = positive(mass.value * mass.scale);
  const sides = out.packageDimensionsRaw?.split(/[×xX*]/u).map(s => measure(s, cm));
  if (sides?.length === 3 && sides.every(Boolean) && sides[2].scale &&
      Boolean(sides[0].scale) === Boolean(sides[1].scale)) {
    const values = sides.map(side => positive(side.value * (side.scale ?? sides[2].scale)));
    if (values.every(Boolean)) [out.length, out.width, out.height] = values;
  }
  return out;
}

function product(item, keyword, key) {
  const currency = text(item.currency)?.toUpperCase();
  const usd = !currency || currency === 'USD';
  return compact({
    asin: key, keyword, name: text(item.title), title: text(item.title),
    url: `https://www.amazon.com/dp/${key}`, source: 'SellerSprite asin_list (US)',
    brand: text(item.brand), imageUrl: imageUrl(item.imageUrl), category: text(item.nodeLabelPath),
    price: usd ? positive(item.price) : undefined, currency,
    rating: item.rating <= 5 ? positive(item.rating) : undefined,
    reviews: count(item.totalReview), ratings: count(item.reviewCount), childRatings: count(item.childReviewCount),
    sellerCountry: text(item.sellerNation), seller: text(item.sellerName), fulfillment: text(item.fulfillment),
    parentAsin: asin(item.parent), listedHint: text(item.availableDate),
    salesFloor: count(item.amzUnit) || undefined, amzUnitDate: text(item.amzUnitDate),
    otherSales: count(item.monthlySales), monthlySalesScope: text(item.monthlySalesScope),
    fbaEstimate: usd ? positive(item.fba) : undefined,
    ...packaging(item)
  });
}

function singleMatch(item, key) {
  const matches = item?.matchedAsins;
  if (Array.isArray(matches) && matches.length === 1 && asin(matches[0]?.asin) === key) return matches[0];
}

// Traffic percentages of keywords (summary.organicShare/adShare) are not visit shares.
function traffic(data, key, keyword) {
  const { items, summary, page } = data;
  const status = summary?.asins;
  if (!summary || summary.allAnalyzed === false ||
      (summary.analyzedAsinCount != null && summary.analyzedAsinCount !== 1) ||
      (status && (status.length !== 1 || asin(status[0]?.asin) !== key || status[0]?.analyzed !== true)) ||
      (data.dataRange && data.dataRange !== 'LAST_30_DAYS') || data.dataMonth ||
      (data.marketplace && data.marketplace !== 'US')) return { trafficStatus: 'unavailable' };
  const stats = summary.typeStats ?? {};
  const out = compact({
    trafficStatus: 'partial', trafficSource: 'SellerSprite keyword_asin_list (US)',
    trafficPeriod: data.periodStart && data.periodEnd ? `${data.periodStart} / ${data.periodEnd}` : 'LAST_30_DAYS',
    trafficSnapshot: text(data.snapshotTime), organicWords: count(stats.natural),
    spWords: count(stats.sp), sponsorBrandWords: count(stats.sponsorBrand), sponsorVideoWords: count(stats.sponsorVideo)
  });
  const terms = items.map(item => token(item?.keyword));
  const exact = items.filter((item, i) => terms[i] === token(keyword));
  if (exact.length === 1) {
    const item = exact[0], hit = singleMatch(item, key);
    if (hit || item.matchedAsins == null) {
      const volume = count(hit?.searchVolume) ?? count(item.searchVolume);
      if (volume !== undefined) out.monthlySearch = volume;
    }
  }
  if (page?.hasMore !== false || page.truncated !== false || (page.cursor ?? 0) !== 0 ||
      summary.keywordCount !== items.length || !items.length || terms.includes(undefined) ||
      new Set(terms).size !== terms.length) return out;

  let natural = 0, paid = 0, coverage = 0, naturalWeight = 0, paidWeight = 0;
  const adCounts = { ADS: 0, SPONSOR_BRAND: 0, SPONSOR_VIDEO: 0 };
  let typesComplete = true, weightsComplete = true;
  for (const item of items) {
    const types = item.trafficWordTypes;
    const hit = singleMatch(item, key);
    if (item.matchedAsins != null && !hit) return { trafficStatus: 'unavailable' };
    if (!Array.isArray(types) || !types.length || !types.every(t => knownTypes.has(t))) {
      typesComplete = false;
    } else {
      if (types.includes('ORGANIC')) natural++;
      if (types.some(t => adTypes.has(t))) paid++;
      for (const type of adTypes) if (types.includes(type)) adCounts[type]++;
    }
    const weight = hit?.trafficShare ?? item.trafficShare;
    if (!hit || !ratio(weight) || !ratio(hit.naturalRatio) || !ratio(hit.adRatio) ||
        hit.naturalRatio + hit.adRatio > 1.000001) {
      weightsComplete = false;
      continue;
    }
    coverage += weight;
    naturalWeight += weight * hit.naturalRatio;
    paidWeight += weight * hit.adRatio;
  }
  if (typesComplete && (out.organicWords ?? natural) === natural &&
      (out.spWords ?? adCounts.ADS) === adCounts.ADS &&
      (out.sponsorBrandWords ?? adCounts.SPONSOR_BRAND) === adCounts.SPONSOR_BRAND &&
      (out.sponsorVideoWords ?? adCounts.SPONSOR_VIDEO) === adCounts.SPONSOR_VIDEO) {
    out.organicWords = natural;
    out.paidWords = paid;
  }
  if (weightsComplete && Math.abs(coverage - 1) <= 1e-6) {
    out.organicTraffic = Math.min(naturalWeight, 1);
    out.paidTraffic = Math.min(paidWeight, 1);
    if (out.paidWords !== undefined) out.trafficStatus = 'complete';
  }
  return out;
}

async function discover(query, call) {
  const { limit = 10, page = 1, traffic: withTraffic = false } = query ?? {};
  const keyword = text(query?.keyword);
  if (!keyword) throw new TypeError('keyword 必须是非空字符串');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('limit 必须为 1–100 的整数');
  const cursor = (page - 1) * limit;
  if (!Number.isInteger(page) || page < 1 || cursor > 2000) throw new RangeError('page 必须从 1 开始，cursor 不能超过 2000');
  if (typeof withTraffic !== 'boolean') throw new TypeError('traffic 必须为布尔值');
  if (typeof call !== 'function') throw new TypeError('需要提供 SellerSprite 工具调用函数');
  const list = unwrap(await call('asin_list', {
    marketplace: 'US', keyword, searchType: 'TITLE', page: { cursor, size: limit },
    includeFields: [...productFields]
  }), 'asin_list');
  if ((list.marketplace && list.marketplace !== 'US') || list.dataMonth ||
      (list.dataMode && list.dataMode !== 'NEAR_30_DAYS')) {
    throw new Error('SellerSprite 商品响应的站点或时间窗口不符');
  }
  const results = [], seen = new Set();
  for (const item of list.items) {
    const key = asin(item?.asin);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const row = product(item, keyword, key);
    if (withTraffic) {
      try {
        const data = unwrap(await call('keyword_asin_list', {
          marketplace: 'US', asins: [key], dataRange: 'LAST_30_DAYS',
          page: { cursor: 0, size: 100 }, includeFields: [...trafficFields]
        }), 'keyword_asin_list');
        Object.assign(row, traffic(data, key, keyword));
      } catch {
        // Product data remains usable even if this ASIN lacks a snapshot or the service fails.
        row.trafficStatus = 'unavailable';
      }
    }
    results.push(row);
    if (results.length === limit) break;
  }
  if (list.items.length && !results.length) throw new Error('SellerSprite 商品响应缺少有效 ASIN');
  return results;
}

module.exports = { discover };

'use strict';

const {createHmac} = require('node:crypto');
const KEYWORD = 'product.search.keywordQuery';
const IMAGE = 'product.search.imageQuery';
const DETAIL = 'product.search.queryProductDetail';
const MAX_OFFERS = 10;
const MAX_SKUS = 20;
const MAX_RESPONSE = 8 * 1024 * 1024;
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const str = x => typeof x === 'string' ? x.trim() : '';
const id = x => typeof x === 'string' && /^\d+$/.test(x) && !/^0+$/.test(x) ? x :
  Number.isSafeInteger(x) && x > 0 ? String(x) : undefined;
const quantity = x => id(x) && Number.isSafeInteger(Number(x)) ? Number(x) : undefined;
const price = x => (typeof x === 'number' || /^\d+(?:\.\d+)?$/.test(str(x))) &&
  Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : undefined;
const clean = row => Object.fromEntries(Object.entries(row).filter(([,v]) => v !== undefined && v !== ''));
const failed = () => new Error('1688 未返回有效结果，请检查开放平台权限、配额和商品状态。');

async function responseBody(response) {
  if (!response.ok) throw new Error('1688 HTTP ' + response.status);
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE) throw failed();
  const chunks = [];
  let bytes = 0;
  for await (const part of response.body) {
    bytes += part.length;
    if (bytes > MAX_RESPONSE) throw failed();
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Only these three read-only operations are allowed. Neither credentials nor raw upstream
// errors are included in output. The token is supplied by the caller, never refreshed here.
function create1688Client({appKey, appSecret, accessToken, memberId, fetchImpl=globalThis.fetch} = {}) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(str(appKey)) || !str(appSecret) || !str(accessToken)) {
    throw new Error('请配置 ALI1688_APP_KEY、ALI1688_APP_SECRET、ALI1688_ACCESS_TOKEN。');
  }
  return async (name, args) => {
    if (![KEYWORD,IMAGE,DETAIL].includes(name)) throw new Error('不支持的 1688 操作。');
    const path = 'param2/1/com.alibaba.fenxiao.crossborder/' + name + '/' + str(appKey);
    const parameter = name === DETAIL ? 'offerDetailParam' : 'offerQueryParam';
    const payload = name === DETAIL ? {...args, outMemberId:str(memberId) || '1'} : args;
    const form = {access_token:str(accessToken), [parameter]:JSON.stringify(payload)};
    const signInput = path + Object.keys(form).sort().map(k => k + form[k]).join('');
    form._aop_signature = createHmac('sha1', appSecret).update(signInput).digest('hex').toUpperCase();
    try {
      const response = await fetchImpl('https://gw.open.1688.com/openapi/' + path, {
        method:'POST', body:new URLSearchParams(form), redirect:'error',
        headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
        signal:AbortSignal.timeout(20000)
      });
      return await responseBody(response);
    } catch (error) {
      if (/^1688 HTTP \d{3}$/.test(error?.message)) throw error;
      throw new Error('1688 网关连接失败、超时或响应无效。');
    }
  };
}

function envClient() {
  return create1688Client({
    appKey:process.env.ALI1688_APP_KEY, appSecret:process.env.ALI1688_APP_SECRET,
    accessToken:process.env.ALI1688_ACCESS_TOKEN, memberId:process.env.ALI1688_MEMBER_ID
  });
}

// Accept the native result.result envelope as well as unwrapped business data.
function unwrap(raw) {
  let data = raw;
  for (let depth = 0; depth <= 2; depth++) {
    if (Array.isArray(data)) return data;
    if (!record(data) || data.error || data.error_code ||
        (data.success != null && ![true,'true'].includes(data.success))) throw failed();
    if (!Object.hasOwn(data,'result')) return data;
    data = data.result;
  }
  throw failed();
}

function cny(...objects) {
  return objects.every(item => [item?.currency, item?.currencyCode].every(code =>
    code == null || code === '' || /^(CNY|RMB|人民币|￥|¥)$/i.test(str(code))));
}

function summary(item) {
  const offerId = id(item.offerId);
  if (!offerId || !quantity(offerId)) throw failed();
  const minPrice = cny(item,item.priceInfo) ? price(item.priceInfo?.price ?? item.price) : undefined;
  return clean({offerId,url:'https://detail.1688.com/offer/'+offerId+'.html',
    title:str(item.subject) || str(item.offerTitle) || str(item.subjectTrans), minPrice});
}

function tiers(raw) {
  if (!Array.isArray(raw) || !raw.length) return [];
  const sorted = [];
  const seen = new Set();
  for (const tier of raw) {
    const tierMin = quantity(tier?.startQuantity);
    const quote = price(tier?.price);
    if (!tierMin || !quote || !cny(tier) || seen.has(tierMin)) return [];
    seen.add(tierMin);
    sorted.push({tierMin,quote});
  }
  return sorted.sort((a,b)=>a.tierMin-b.tierMin);
}

function skuTitle(sku) {
  if (str(sku.skuTitle)) return str(sku.skuTitle);
  if (!Array.isArray(sku.skuAttributes)) return '';
  return sku.skuAttributes.map(a => {
    const v = str(a?.value) || str(a?.valueTrans);
    const name = str(a?.attributeName) || str(a?.attributeNameTrans);
    return v && name ? name+'='+v : v;
  }).filter(Boolean).join(' / ');
}

function details(raw, origin) {
  const result = unwrap(raw);
  const product = record(result.data) ? result.data : result;
  if (id(product.offerId) !== origin.offerId) throw failed();
  const base = {...origin, ...summary(product)};
  const sale = product.productSaleInfo || {};
  const unit = str(sale.unitInfo?.unit) || str(sale.unit);
  const supplier = str(product.companyName) || str(product.sellerInfo?.companyName);
  const list = product.productSkuInfos ?? [];
  if (!Array.isArray(list) || list.some(s=>!record(s))) throw failed();
  const common = cny(product,sale) ? tiers(sale.priceRangeList) : [];
  const type = String(sale.quoteType ?? '');
  const commonMoq = quantity(sale.minOrderQuantity ?? sale.quantityBegin ?? product.minOrderQuantity);
  const fixed = type === '0' && !list.length && Boolean(unit);
  const offerTier = type === '2' && common.length > 0;
  return (list.length ? list.slice(0,MAX_SKUS) : [{}]).map(sku => {
    const skuId = id(sku.skuId);
    const unitName = str(sku.unitInfo?.unit) || str(sku.unit) || unit;
    const identified = Boolean(skuId) || fixed;
    const currencyOK = cny(product,sale,sku);
    const ranges = tiers(sku.priceRangeList);
    const perSku = ranges.length && skuId;
    // Only explicitly offer-wide schedules can apply to every SKU.
    const applicable = perSku ? ranges : (offerTier || fixed) ? common : [];
    const moq = quantity(sku.minOrderQuantity ?? sku.quantityBegin) || commonMoq || applicable[0]?.tierMin;
    const tier = applicable.findLast(t => t.tierMin <= moq);
    const soldOut = [sku.amountOnSale, sale.amountOnSale].some(n => n != null && String(n).trim() !== '' && Number(n) <= 0);
    const priceOK = currencyOK && identified && !soldOut;
    const direct = fixed ? price(sale.price) : price(sku.price);
    const simple = !['2','3'].includes(type) && !sku.priceRangeList?.length && !applicable.length;
    const quote = priceOK ? tier?.quote ?? (simple ? direct : undefined) : undefined;
    const pack = quantity(sku.piecesPerPack ?? sku.packQuantity);
    return clean({
      ...base, supplier, skuId, sku:skuTitle(sku), unit:unitName, pack, moq, quote,
      specId:str(sku.specId), model:str(sku.cargoNumber), quoteType:type,
      currency:currencyOK && (quote || common.length) ? 'CNY' : undefined,
      tierMin:quote ? tier?.tierMin ?? moq : undefined,
      tiers:priceOK && applicable.length ? applicable : undefined,
      offerTiers:currencyOK && common.length && !offerTier && !fixed ? common : undefined,
      soldOut:soldOut || undefined, skusTruncated:list.length > MAX_SKUS || undefined
    });
  });
}

async function findOffers(query, call) {
  if (!record(query)) throw new Error('需要 1688 查询参数。');
  const limit = query.limit === undefined ? 3 : quantity(query.limit);
  if (!limit || limit > MAX_OFFERS) throw new Error('limit 须为 1 到 10 的整数。');
  const fetchDetails = async item => details(
    await call(DETAIL,{country:'en',offerId:Number(item.offerId)}), item);
  if (query.offerId != null && query.offerId !== '') {
    if (!quantity(query.offerId)) throw new Error('无效的 1688 offerId。');
    call ??= envClient();
    return fetchDetails(summary({offerId:query.offerId}));
  }
  const keyword = str(query.keyword);
  const imageUrl = str(query.imageUrl);
  const params = {country:'en', beginPage:1, pageSize:limit};
  if (imageUrl) {
    let url;
    try { url = new URL(imageUrl); } catch { /* Handle together with other invalid image URLs. */ }
    if (!url || url.protocol !== 'https:' || !url.hostname.endsWith('.alicdn.com') ||
        url.port || url.username || url.password || url.search || url.hash) {
      throw new Error('图搜仅接受无查询参数的 HTTPS alicdn.com 子域公开图片地址。');
    }
    params.imageAddress = url.href;
  } else if (keyword && keyword.length <= 200) {
    params.keyword = keyword;
  } else {
    throw new Error('请提供 1–200 个字符的关键词、公开图片地址或 offerId。');
  }
  call ??= envClient();
  const found = unwrap(await call(imageUrl ? IMAGE : KEYWORD,params));
  const items = Array.isArray(found) ? found : found.data;
  if (!Array.isArray(items)) throw failed();
  const unique = new Map();
  for (const hit of items) {
    if (!quantity(hit?.offerId)) continue;
    const item = summary(hit);
    if (!unique.has(item.offerId)) unique.set(item.offerId,item);
    if (unique.size === limit) break;
  }
  if (items.length && !unique.size) throw failed();
  const offers = [];
  for (const item of unique.values()) {
    try {
      offers.push(...await fetchDetails(item));
    } catch {
      offers.push({...item,detailError:'详情请求失败或商品标识不一致，仅保留搜索线索。'});
    }
  }
  return offers;
}

module.exports = {create1688Client, findOffers};

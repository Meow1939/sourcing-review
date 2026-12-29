// Pure 1688 DOM reader. No navigation, credentials, background requests or match decisions.
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SupplierPage = api;
})(globalThis, function () {
  'use strict';

  const MAX_HITS = 40;
  const MAX_SKUS = 120;
  const UNITS = '(?:PCS|件|套|包|只|个|组|盒|双|副|打|箱|对|片|根|支|把|条|袋|米|卷|千克|公斤|克|kg|张|枚|瓶)';
  const COUNT = '[1-9]\\d{0,8}';
  const MOQS = new RegExp('(' + COUNT + ')\\s*(' + UNITS + ')\\s*起(?:订|批|购)|(?:起订量|最小起订|起批量)\\s*[:：]?\\s*(' + COUNT + ')\\s*(' + UNITS + ')','gi');
  const BREAKS = new RegExp('(?:≥|>=)?\\s*(' + COUNT + ')(?:\\s*[-~至–]\\s*(' + COUNT + '))?\\s*(' + UNITS + ')(?:\\s*(?:起(?:批|订|购)?|以上))?', 'ig');
  const UNIT_PRICE = new RegExp('(?:/|每)\\s*(' + UNITS + ')','i');
  const SKU_ID = /(?:\bsku\s*(?:id|编码|编号|号)|规格\s*ID)\s*[:：=#]?\s*([1-9]\d{0,23})(?!\d)/ig;
  const PRICES = /[¥￥]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*元/g;
  const BAD_PRICE = /新人|首单|首件|预估|到手|优惠|券后|折后|代发价|样品价|划线价|运费|满减|另加|加价|起价|预售价|促销价|定金|USD|JPY|美金|美元|日元|\$|[+＋]\s*[¥￥]|合计|总价|小计|包邮价|参考价|起售|起步价/i;
  const STOP = /立即下单|加入?采购车|立即购买|同款推荐|猜你喜欢|看了又看|店铺推荐|相关推荐|为你推荐|换包装|加图加字|分销代发/;
  const specHeaders = /^(?:规格|尺寸|颜色|型号|款式|尺码|材质|商品规格|产品规格)\s*[:：]?$/;
  const clean = obj => Object.fromEntries(Object.entries(obj).filter(([,v]) => v !== '' && v !== undefined));
  const compact = s => String(s ?? '').replace(/\s+/g,' ').trim();
  const unique = values => {
    const set = new Set(values.filter(Boolean));
    if (set.size === 1) return set.values().next().value;
  };
  const validHost = url => url && /^(?:http|https):$/.test(url.protocol) &&
    (url.hostname === '1688.com' || url.hostname.endsWith('.1688.com'));
  const canonical = offerId => 'https://detail.1688.com/offer/' + offerId + '.html';
  function parseURL(value, base) {
    try { return new URL(value,base); } catch { return null; }
  }
  function detailId(url) {
    if (!validHost(url)) return;
    return url.pathname.match(/^\/offer\/([1-9]\d{0,19})(?:\.html)?\/?$/)?.[1];
  }

  // innerText on a detached or unrendered element can include hidden content.
  // Check visibility first and never fall back to textContent or script state.
  function visible(node) {
    if (!node || node.hidden || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|INPUT|TEXTAREA|FORM)$/i.test(node.tagName)) return false;
    if (node.closest?.('[hidden], [aria-hidden="true"], script, style, template, noscript')) return false;
    if (node.checkVisibility && !node.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
    return true;
  }
  const all = (root, selector) => Array.from(root?.querySelectorAll?.(selector) || []).filter(visible);
  function text(node, max = 4096) {
    const content = visible(node) && node.innerText;
    return typeof content === 'string' ? content.slice(0,max).replace(/\u00a0/g,' ').trim() : '';
  }
  function firstText(root, selector) {
    for (const node of all(root,selector)) {
      const value = compact(text(node,220));
      if (value) return value;
    }
    return '';
  }
  function linkURL(anchor, base) {
    return parseURL(anchor.getAttribute?.('href') || anchor.href, base);
  }
  function prices(value) {
    const normalized = value.replace(/(\d)\s*\.\s*(?=\d)/g,'$1.');
    return Array.from(normalized.matchAll(PRICES), m => ({
      quote:/\.\d{5}/.test(m[0]) ? NaN : Number(m[1] || m[2]), start:m.index, end:m.index+m[0].length, normalized
    }));
  }
  function validPrice(value) {
    return Number.isFinite(value) && value > 0 && value < 1000000;
  }
  function minimum(value) {
    if (BAD_PRICE.test(value)) return;
    const list = prices(value);
    const first = list[0];
    if (!first || !validPrice(first.quote) || /[,，]\d|\.\d/.test(first.normalized.slice(first.end,first.end+4))) return;
    if (list.length === 1 || (list.length === 2 && list[1].quote >= first.quote &&
        /^\s*[~～至—–-]\s*$/.test(first.normalized.slice(first.end,list[1].start)))) return first.quote;
  }
  function search(doc, base) {
    const hits = new Map();
    for (const anchor of all(doc,'a[href]')) {
      const offerId = detailId(linkURL(anchor,base));
      if (!offerId) continue;
      const card = anchor.closest?.('article, li, .offer-card, .offer-item, [class*="offerCard"], [class*="offer-item"], [class*="offer-card"]');
      // A shared parent containing multiple offers cannot provide a reliable price or title.
      const scoped = card && visible(card) && all(card,'a[href]').every(a=>{
        const other = detailId(linkURL(a,base));
        return !other || other === offerId;
      }) ? card : anchor;
      const lines = text(scoped).split(/\n+/).map(compact);
      const name = firstText(scoped,'h2, h3, h4, .title, [class*="title"], [class*="Title"]') ||
        lines.find(l=>l.length>2 && !/[¥￥]|起批|库存|已售|回头率|成交|包邮|起订/.test(l)) || '';
      const title = name.split(/[¥￥]/)[0].trim().slice(0,220);
      const minPrice = minimum(lines.join(' '));
      const old = hits.get(offerId);
      hits.set(offerId, clean({offerId,url:canonical(offerId),title:old?.title || title,minPrice:old?.minPrice ?? minPrice}));
      if (hits.size >= MAX_HITS) break;
    }
    const offers = Array.from(hits.values(),hit=>({title:'',...hit}));
    return offers.length ? {kind:'search',offers} : {kind:'search',offers,issue:'未识别到可见的 1688 商品详情链接。'};
  }

  function order(value) {
    const found = Array.from(value.matchAll(MOQS),m=>[Number(m[1] || m[3]),(m[2] || m[4]).toUpperCase()]);
    const moq = unique(found.map(a=>a[0]));
    const unit = unique(found.map(a=>a[1]));
    return moq && unit ? {moq,unit} : {};
  }
  function explicitPack(spec) {
    // No fallback from size, inventory, shipping weight, carton count or a presumed single item.
    const pattern = /(?:每(?:包|盒|套|袋|组)(?:含|装)?\s*[:：]?\s*([1-9]\d{0,5})\s*(?:件|个|只|片|支|枚)|([1-9]\d{0,5})\s*(?:件|个|只|片|支|枚)(?:装|套|\/(?:包|盒|袋|套|组)))/g;
    return unique(Array.from(spec.matchAll(pattern),m=>Number(m[1] || m[2])));
  }
  function ladder(list) {
    if (list.length < 2 || list.length > 30 || list.some(p=>!validPrice(p.quote))) return;
    const s = list[0].normalized;
    const breaks = Array.from(s.matchAll(BREAKS)).filter(m=>/起|≥|>=|至|以上|[-~–]/.test(m[0]));
    if (breaks.length !== list.length) return;
    const unit = unique(breaks.map(m=>m[3].toUpperCase()));
    if (!unit) return;
    const quantityFirst = breaks[0].index < list[0].start;
    const tiers = [];
    for (let i=0;i<list.length;i++) {
      const point = breaks[i];
      const start = quantityFirst ? point.index+point[0].length : list[i].end;
      const end = quantityFirst ? list[i].start : point.index;
      if (start > end || !/^[\s:：]*$/.test(s.slice(start,end))) return;
      const tierMin = Number(point[1]);
      if (i && tiers[i-1].tierMin >= tierMin) return;
      if (point[2] && (Number(point[2]) < tierMin || Number(point[2])+1 !== Number(breaks[i+1]?.[1]))) return;
      tiers.push({tierMin,quote:list[i].quote});
    }
    return {tiers,unit,moq:tiers[0].tierMin,quote:tiers[0].quote,tierMin:tiers[0].tierMin};
  }

  function skuRow(value, row, main, selected, pageOrder) {
    const line = compact(value);
    if (!line || line.length > 640 || STOP.test(line) || BAD_PRICE.test(line) ||
        /售罄|已售完|缺货|无货|库存\s*0(?!\d)/.test(line)) return;
    const list = prices(line);
    if (!list.length) return;
    const {normalized, start, end} = list[0];
    if (!validPrice(list[0].quote)) return;
    let amount;
    if (list.length > 1) {
      amount = ladder(list);
      if (!amount) return;
      if (pageOrder.moq && (pageOrder.moq !== amount.moq || pageOrder.unit !== amount.unit)) return;
    } else {
      const tail = normalized.slice(end);
      if (/^\s*(?:[,，.]\d|[-~～至—–]|起(?!批|订)|\/\s*\d)/.test(tail) || /[-~～至—–]\s*$/.test(normalized.slice(0,start))) return;
      if (/[,，]\d{3}\s*元/.test(normalized)) return;
      const local = order(line);
      if (!local.moq && Array.from(line.matchAll(MOQS)).length) return;
      if (Array.from(line.replace(MOQS,'').matchAll(BREAKS)).some(m=>/起|≥|>=|至|以上|[-~–]/.test(m[0]))) return;
      const per = tail.match(UNIT_PRICE)?.[1]?.toUpperCase();
      const use = local.moq ? local : pageOrder;
      if (per && use.unit && per !== use.unit) return;
      amount = {quote:list[0].quote,unit:per || use.unit,moq:use.moq,tierMin:use.moq};
    }
    const ids = Array.from(line.matchAll(SKU_ID),m=>m[1]);
    for (const anchor of all(row,'a[href]')) {
      const publicURL = linkURL(anchor,main.url);
      const target = detailId(publicURL);
      if (target && target !== main.offerId) return;
      const key = target && publicURL.searchParams.get('skuId');
      if (key && /^[1-9]\d{0,23}$/.test(key)) ids.push(key);
    }
    if (new Set(ids).size > 1) return;
    const skuId = ids[0];
    let label = normalized.slice(0,start).replace(SKU_ID,'').replace(MOQS,'');
    if (amount.tiers) label = label.replace(BREAKS, m=>/起|≥|>=|至|以上|[-~–]/.test(m) ? '' : m);
    label = compact(label.replace(/(?:价格|单价|批发价)?\s*[:：|,，/]*\s*$/,''));
    if (specHeaders.test(label) || /^(?:价格|名称|库存|货号|零售价|单价|报价|区间价|商品价格|售价|批发价|采购价)$/.test(label)) label = '';
    if (!label && !skuId) return;
    const sku = [selected && !label.includes(selected) ? selected : '',label].filter(Boolean).join(' / ');
    return clean({...main, skuId, sku, ...amount, pack:explicitPack(sku),currency:'CNY'});
  }

  function detail(doc, offerId, body) {
    const title = firstText(doc,'h1, .offer-title, .title-text, [class*="offerTitle"], [class*="detail-title"]');
    const main = {offerId,url:canonical(offerId),title};
    const root = all(doc,'#skuSelection, .sku-container, .sku-wrapper, [class*="sku-selector"], [class*="skuSelector"]')[0] || doc;
    const section = (root === doc ? body : text(root,65000)).split(STOP)[0];
    const rows = all(root,'tr, [role="row"], .sku-item, .sku-row, .sku-wrapper-item, [class*="sku-item"], [class*="sku-row"], [class*="skuItem"]');
    const rowTexts = rows.map(row=>text(row,1200));
    let orderArea = body.split(STOP)[0];
    const first = rowTexts.find(t=>t && orderArea.includes(t));
    if (first) orderArea = orderArea.slice(0,orderArea.indexOf(first));
    const pageOrder = order(orderArea.split(/\n(?:颜色|规格|尺寸|型号|产品规格|款式|材质|尺码)[:：]?\s*\n/)[0].slice(-12000));
    const selected = all(root,'.sku-filter-button.active, .sku-filter-button.selected, [role="option"][aria-selected="true"]')
      .map(node=>compact(text(node,120))).filter(Boolean).join(' / ');
    if (!selected && all(root,'.sku-filter-button').length>1) {
      return {kind:'detail',offers:[clean({...main,...pageOrder})],issue:'存在多个规格选项，未识别当前选择。请选择规格后重试。'};
    }
    const offers = new Map();
    function append(value,row) {
      const parsed = skuRow(value,row,main,selected,pageOrder);
      if (parsed) {
        const key = JSON.stringify(parsed);
        if (offers.size < MAX_SKUS) offers.set(key,parsed);
      }
    }
    for (const [i,row] of rows.entries()) {
      if (row.closest?.('aside, .recommend, [class*="recommend"], [class*="Recommend"]')) continue;
      const raw = rowTexts[i];
      if (!raw || !section.includes(raw)) continue;
      if (root===doc && (row.tagName==='TR' || row.matches?.('[role="row"]')) &&
          !/规格|尺寸|型号|颜色|尺码|库存|sku/i.test(section.slice(0,section.indexOf(raw)+raw.length))) continue;
      // Some tables render price and stock as two adjacent spans, e.g. ¥9.8 and 9998.
      const leaves = all(row,'span').map(item=>compact(text(item,120)));
      const labels = leaves.filter(s=>/^[¥￥]\s*\d+(?:\.\d+)?$/.test(s));
      let line = raw;
      if (labels.length === 1) {
        const pos = leaves.indexOf(labels[0]);
        const stock = leaves[pos+1];
        if (/^\d+$/.test(stock) && raw.includes(labels[0]+stock) && /库存/.test(section)) {
          line = raw.replace(labels[0]+stock,labels[0]+' 库存'+stock);
        }
      }
      append(line,row);
      if (offers.size === MAX_SKUS) break;
    }
    if (!offers.size && !rows.length) {
      // Conservative text fallback for lists without SKU row elements.
      const lines = section.split(/\n+/).map(compact).filter(Boolean);
      const begin = lines.findLastIndex(l=>specHeaders.test(l));
      if (begin >= 0) {
        for (let i=begin+1;i<lines.length && offers.size<MAX_SKUS;i++) {
          if (/^[¥￥]\s*\d+(?:\.\d+)?$/.test(lines[i]) && /^库存/.test(lines[i+1] || '') && i>begin+1) {
            append(lines[i-1]+' '+lines[i]+' '+lines[i+1]);
          } else if (/库存/.test(lines[i]) && /[¥￥]/.test(lines[i])) append(lines[i]);
        }
      }
    }
    if (offers.size) return {kind:'detail',offers:Array.from(offers.values())};
    return {kind:'detail',offers:[clean({...main,...pageOrder})],issue:'未识别到规格与价格明确对应的可售行，请在详情页展开规格后重试。'};
  }

  function read(doc, location) {
    const base = parseURL(typeof location === 'string' ? location : location?.href);
    const unknown = {kind:'unknown',offers:[],issue:'请打开 1688 商品搜索结果或商品详情页。'};
    if (!validHost(base)) return unknown;
    const blocked = {kind:'blocked',offers:[],issue:'请在当前页面完成登录或安全验证后重试。'};
    if (/^(?:login|passport|sec|security|captcha)\./i.test(base.hostname) ||
        /\/(?:login|verify|captcha|punish|security|checkcode)(?:[./]|$)/i.test(base.pathname)) return blocked;
    const body = text(doc?.body,200000);
    if (/拖动滑块|滑动验证|滑块验证|完成验证后|访问受限|访问过于频繁|安全验证|安全校验|异常访问|扫码登录|密码登录|登录后(?:查看|可见)|请先登录|点此进行验证|请按住滑块|请向右滑动|向右滑动滑块|访问被拒绝/i.test(body)) return blocked;
    const offerId = detailId(base);
    if (offerId) return detail(doc,offerId,body);
    if (/^(?:s|search)\./.test(base.hostname) || /\/(?:offer_)?search(?:[./]|$)/.test(base.pathname)) return search(doc,base);
    return unknown;
  }
  return Object.freeze({read});
});

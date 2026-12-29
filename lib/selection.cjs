'use strict';
const {reviewBatch}=require('../review.js');
const defined = x=>x!=null && String(x).trim()!=='';
const text = x=>typeof x==='string' && x.trim()!=='';
const amount = x=>(typeof x==='number'||typeof x==='string') && defined(x) && Number.isFinite(Number(x)) && +x>=0;
const count = x=>amount(x)&&Number.isSafeInteger(+x);
const checks = {
  metal:[true,'未含金属'], powered:[false,'产品带电'], electronic:[false,'电子产品'],
  toolSet:[false,'工具套装'], logo:[false,'主体可见商家标识'], usPriceVerified:[true,'售价地区不符合美国站口径']
};
const criteria={
  price:[amount,v=>+v>=15&&+v<=60,'售价超出 15–60 美元'],
  rating:[x=>amount(x)&&+x<=5,v=>+v>=4,'评分低于 4.0'],
  reviews:[count,v=>+v<=800,'评论数超过 800'],
  sales:[count,v=>+v>=30&&+v<=1000,'子 ASIN 近 30 天销量超出 30–1000'],
  category:[text,v=>!/toys\s*(?:&|and)\s*games|玩具和游戏/i.test(v),'排除玩具类目'],
  sellerCountry:[text,v=>/^(CN|CHINA|中国|中国大陆|中华人民共和国)$/i.test(v.trim()),'卖家所在地不符'],
  fulfillment:[text,v=>/^(FBA|FBM)$/i.test(v.trim()),'配送方式不符'],
  listed:[v=>text(v)&&/^\d{4}-\d\d-\d\d$/.test(v)&&!isNaN(Date.parse(v))&&new Date(v).toISOString().startsWith(v),
    v=>/^202[56]-/.test(v),'上架时间不在 2025–2026 年']
};
const productKeys=[...Object.keys(criteria),...Object.keys(checks),'organicWords','paidWords','organicTraffic','paidTraffic',
  'units','length','width','height','weight','lowFee','highFee','commission','other','keyword','monthlySearch','fbaSize'];
const costKeys=['fx','commission','lowFee','highFee','other','divisor','seaRate','target','adBudget','adLimit'];
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>defined(o?.[k])).map(k=>[k,o[k]]));
function complete(product, evidence) {
  const p={...product};
  for (const k of productKeys) if (!defined(p[k]) && defined(evidence[k])) p[k]=evidence[k];
  return p;
}
function screen(p){
  const missing=[], reasons=[];
  for (const [k,[valid,eligible,message]] of Object.entries(criteria)) {
    if(!valid(p[k])) missing.push(k);
    else if(!eligible(p[k])) reasons.push(message);
  }
  if (count(p.salesFloor)&&+p.salesFloor>1000) reasons.push('公开月购下限已超过 1000');
  if (count(p.sales)&&count(p.salesFloor)&&+p.sales<+p.salesFloor) missing.push('salesConflict');
  for (const [k,[expected,message]] of Object.entries(checks)) {
    if(typeof p[k]!=='boolean') missing.push(k);
    else if(p[k]!==expected) reasons.push(message);
  }
  for(const suffix of ['Words','Traffic']) {
    const a='organic'+suffix,b='paid'+suffix;
    const valid=suffix==='Words'?count:(x=>amount(x)&&+x<=1);
    if (!valid(p[a])) missing.push(a);
    if (!valid(p[b])) missing.push(b);
    if (valid(p[a])&&valid(p[b])&&+p[a]<=+p[b])
      reasons.push(suffix==='Words'?'自然词数未高于广告词数':'自然流量未高于广告流量');
  }
  if (count(p.spWords)&&count(p.organicWords)&&+p.organicWords<=+p.spWords)
    reasons.push('仅 SP 广告词数已达到自然词数');
  if (count(p.spWords)&&count(p.paidWords)&&+p.spWords>+p.paidWords) missing.push('paidWordsConflict');
  if (amount(p.organicTraffic)&&amount(p.paidTraffic)&&+p.organicTraffic + +p.paidTraffic>1.000001)
    missing.push('trafficConflict');
  return {missing,reasons};
}

// A search price, a different SKU or a mismatched tier can never certify a match.
function resolve(offers,e) {
  const validId=v=>Number.isSafeInteger(v)&&v>0 || text(v)&&!/^(undefined|null|none|0)$/i.test(v.trim());
  const selected=offers.filter(o=>(!defined(e.offerId)||validId(o.offerId)&&String(o.offerId)===String(e.offerId))&&
    (!defined(e.skuId)||validId(o.skuId)&&String(o.skuId)===String(e.skuId)));
  const o=selected.length===1?selected[0]:null;
  if (!o || !defined(o.offerId) || o.detailError || o.soldOut ||
      (o.currency && !/^(CNY|RMB)$/i.test(o.currency))) return {offer:null,match:'unknown'};
  const samePack=!defined(o.pack)||!defined(e.pack)||+o.pack===+e.pack;
  const pack=o.pack??e.pack;
  const tiers=Array.isArray(o.tiers)?o.tiers:[];
  const tier=defined(e.tierMin)?tiers.find(t=>+t.tierMin===+e.tierMin):null;
  const quote=defined(e.tierMin)?tier?.quote:o.quote;
  const min=tier?.tierMin??o.tierMin;
  const moq=+min>+o.moq?min:o.moq;
  const wrongTier=!!tier&&tiers.some(t=>+t.tierMin>+min&&+t.tierMin<=+moq);
  const bound=!wrongTier&&validId(e.offerId)&&validId(e.skuId)&&text(e.proof)&&defined(e.pack)&&defined(e.units)
    && amount(quote)&&+quote>0&&count(moq)&&+moq>0&&count(pack)&&+pack>0&&samePack
    && (!defined(e.expectedQuote)||+e.expectedQuote===+quote);
  const match=!samePack||e.match==='mismatch'?'mismatch':(bound&&e.match==='verified'?'verified':'unknown');
  return {offer:{...o,quote,pack,moq,tierMin:min},match};
}

function evaluateProduct(product,offers,ev={},costs={}) {
  const p=complete(product,ev);
  if (defined(p.currency)&&String(p.currency).trim().toUpperCase()!=='USD'){
    p.originalPrice=p.price;
    delete p.price;
    delete p.usPriceVerified;
  }
  const filter=screen(p);
  const conflicts=productKeys.filter(k=>defined(product[k])&&defined(ev[k])&&String(product[k])!==String(ev[k]));
  if(conflicts.length) {
    filter.missing.push(...conflicts.map(k=>k+'Conflict'));
    const extra=screen({...p,...pick(ev,conflicts)});
    for(const message of extra.reasons) if(!filter.reasons.includes(message)) filter.reasons.push(message);
  }
  const {offer,match}=resolve(offers,ev);
  const candidate=pick(offer,['quote','moq','pack']);
  const unitConflict=defined(p.units)&&defined(ev.units)&&+p.units!==+ev.units;
  const input={
    divisor:6000,seaRate:10,target:35,adLimit:35,adBudget:30,...pick(costs,costKeys),
    ...pick(p,['price','units','length','width','height','weight','lowFee','highFee','other','commission']),
    ...pick(ev,['peaks','fx']),...candidate,
    id:p.asin,asin:p.asin,name:p.name||p.asin,source:ev.proof||offer?.url||'',
    match:unitConflict?'mismatch':conflicts.length?'unknown':match
  };
  const r=reviewBatch([input]).results[0];
  const missing=[...new Set([...filter.missing,...r.missing])];
  const status=filter.reasons.length?'reject':r.status==='pass'&&missing.length?'pending':r.status;
  const reasons=[...filter.reasons,...r.reasons.filter(s=>status==='pass'||s!=='本次采购、费用与五词占比复核通过')];
  if (filter.missing.length) reasons.push('选品待核 '+filter.missing.join('、'));
  if (ev.match==='verified'&&match==='unknown') reasons.push('报价或同款依据未绑定唯一的货源、SKU、件数和有效价格');
  const nextAction=status==='pass'?'核对证据时效和实际采购阶梯。':
    filter.reasons.length?'停止该候选的自动寻源。':
    r.status==='pass'?'补齐选品证据后重新复核。':r.nextAction;
  return {...r,status,missing,reasons,nextAction,product:p,input,offers,selectedOffer:offer};
}
module.exports={evaluateProduct,screen,complete,costKeys};

'use strict';
const {reviewBatch}=require('../review.js');
const {screen,criteria,checks,defined,text,amount,count}=require('../browser/rules.js');
const productKeys=[...Object.keys(criteria),...Object.keys(checks),'organicWords','paidWords','organicTraffic','paidTraffic',
  'units','length','width','height','weight','lowFee','highFee','commission','other','keyword','monthlySearch','fbaSize'];
const costKeys=['fx','commission','lowFee','highFee','other','divisor','seaRate','target','adBudget','adLimit'];
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>defined(o?.[k])).map(k=>[k,o[k]]));
function complete(product, evidence) {
  const p={...product};
  for (const k of productKeys) if (!defined(p[k]) && defined(evidence[k])) p[k]=evidence[k];
  return p;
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
  const mismatch=!samePack||e.match==='mismatch';
  // A lone lead or a nonexistent requested tier is not a selected quote.
  if(!amount(quote)||+quote<=0)return {offer:null,match:mismatch?'mismatch':'unknown'};
  const min=tier?.tierMin??o.tierMin;
  const moq=+min>+o.moq?min:o.moq;
  const wrongTier=!!tier&&tiers.some(t=>+t.tierMin>+min&&+t.tierMin<=+moq);
  const bound=!wrongTier&&validId(e.offerId)&&validId(e.skuId)&&text(e.proof)&&defined(e.pack)&&defined(e.units)
    && count(moq)&&+moq>0&&count(pack)&&+pack>0&&samePack
    && (!defined(e.expectedQuote)||+e.expectedQuote===+quote);
  const match=mismatch?'mismatch':(bound&&e.match==='verified'?'verified':'unknown');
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
  if(p.trafficConflict)filter.missing.push('trafficSourceConflict');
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

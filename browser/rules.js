'use strict';
(function(root){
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

const rules={screen,criteria,checks,defined,text,amount,count};
if(typeof module==='object'&&module.exports)module.exports=rules;else root.SelectionRules=rules;
})(globalThis);

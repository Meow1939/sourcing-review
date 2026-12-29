'use strict';
const {evaluateProduct,costKeys}=require('./selection.cjs');
const {createSellerClient}=require('./seller-transport.cjs');
const {reviewBatch}=require('../review.js');
const isObject=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const asinPattern=/^[A-Z0-9]{10}$/;
const check=(ok,msg)=>{if(!ok) throw new TypeError(msg);};
const observed=new WeakMap();
const listOfObjects={type:'array',items:{type:'object'}};
const schema={
  type:'object',additionalProperties:false,required:['mode'],
  properties:{
    mode:{enum:['demo','snapshot','live'],description:'demo runs synthetic samples, snapshot uses supplied data, live queries authorized sources.'},
    keyword:{type:'string',description:'US product search term for SellerSprite'},
    supplierKeyword:{type:'string',description:'Shared 1688 query. An ASIN-specific evidence.supplierKeyword overrides it.'},
    limit:{type:'integer',minimum:1,maximum:100,default:5},page:{type:'integer',minimum:1,maximum:2001},
    traffic:{type:'boolean',default:false,description:'One extra keyword report per ASIN, consumes provider quota.'},
    suppliers:{type:'boolean',default:true,description:'Enable 1688 lookup for surviving candidates in live mode.'},
    offersPerProduct:{type:'integer',minimum:1,maximum:10,default:2},
    images:{type:'boolean',default:false,description:'Fetch main images from approved product image hosts for Excel in live mode.'},
    costs:{type:'object',additionalProperties:false,properties:Object.fromEntries(costKeys.map(k=>[k,{type:'number'}]))},
    products:{...listOfObjects,minItems:1,maxItems:1000,description:'Supplied product observations by asin. In live mode skips SellerSprite.'},
    offers:{type:'object',additionalProperties:listOfObjects,description:'Snapshot only. Map ASIN to observed 1688 offers.'},
    capture:{type:'object',description:'Browser snapshots only. Collection time and per-page issues.'},
    evidence:{type:'object',additionalProperties:{type:'object'},description:'ASIN-keyed checks, verified offerId, skuId, match, proof, pack, units, peaks, market and fee data.'}
  }
};
function validate(job) {
  check(isObject(job)&&['live','snapshot','demo'].includes(job.mode),'mode 须为 live、snapshot 或 demo');
  const unknown=Object.keys(job).find(k=>!Object.hasOwn(schema.properties,k));
  check(!unknown,'未知任务参数 '+unknown);
  if(job.mode==='demo') {
    check(Object.keys(job).length===1,'demo 只接受 mode，不与真实数据混用');
    return;
  }
  for(const [k,v] of Object.entries(job)){
    const s=schema.properties[k];
    switch(s.type){
      case 'boolean':check(typeof v==='boolean',k+' 须为布尔值');break;
      case 'integer':check(Number.isInteger(v)&&v>=s.minimum&&v<=s.maximum,k+' 超出范围');break;
      case 'object':check(isObject(v),k+' 须为对象');break;
      case 'string':check(typeof v==='string'&&v.trim()&&v.length<=200,k+' 须为非空短文本');break;
    }
  }
  if(job.costs){
    check(Object.entries(job.costs).every(([k,v])=>costKeys.includes(k)&&Number.isFinite(v)),'costs 字段或数值无效');
    reviewBatch([job.costs]);
  }
  for(const [asin,e] of Object.entries(job.evidence||{})){
    check(asinPattern.test(asin)&&isObject(e),'evidence 须按大写子 ASIN 提供');
    check(!e.asin || e.asin===asin,'补证 ASIN 不匹配');
    if(e.offerId!=null) check(/^\d{1,20}$/.test(String(e.offerId)),'offerId 必须是数字编号');
    if(e.match!=null) check(['verified','unknown','mismatch'].includes(e.match),'同款状态错误');
    if(e.supplierKeyword!=null) check(typeof e.supplierKeyword==='string'&&e.supplierKeyword.trim()&&e.supplierKeyword.length<=200,'无效供货搜索词');
    if(e.peaks!=null) reviewBatch([{peaks:e.peaks}]);
  }
  if (job.products!==undefined) {
    check(Array.isArray(job.products)&&job.products.length>=1&&job.products.length<=(job.mode==='live'?100:1000),'products 数量或格式无效');
    check(job.products.every(p=>isObject(p)&&typeof p.asin==='string'&&asinPattern.test(p.asin)),'products 需要 10 位大写 ASIN');
  }
  if(job.mode==='snapshot'){
    check(job.products,'snapshot 需要 products');
    check(!job.images,'本地模式仅支持内嵌 imageBase64');
    if(job.capture){
      const c=job.capture;
      check(c.channel==='browser'&&typeof c.collectedAt==='string'&&Number.isFinite(Date.parse(c.collectedAt))&&
        Array.isArray(c.issues)&&c.issues.length<=1000&&c.issues.every(i=>isObject(i)&&typeof i.stage==='string'&&
          typeof i.message==='string'&&i.message.length<=500&&(!i.asin||asinPattern.test(i.asin))),'网页快照来源或异常格式无效');
    }
    for(const [asin,offers] of Object.entries(job.offers||{})){
      check(asinPattern.test(asin)&&Array.isArray(offers)&&offers.length<=200&&offers.every(isObject),'offers 应按大写 ASIN 提供数组');
      check(offers.every(o=>!o.asin||o.asin===asin),'报价 ASIN 不匹配');
    }
  }else{
    check(!job.capture,'live 模式不接受网页快照');
    check(job.products||job.keyword,'live 需要 keyword 或 products');
    check(!job.offers,'live 不接收历史 offers');
    check((job.limit??5)*((job.page??1)-1)<=2000,'查询起始位置超过 2000');
  }
}
const envKeys=['SELLERSPRITE_SECRET_KEY','ALI1688_APP_KEY','ALI1688_APP_SECRET','ALI1688_ACCESS_TOKEN'];
function credentials(env=process.env) {
  return {sellerSprite:envKeys.slice(0,1).filter(k=>!env[k]?.trim()),ali1688:envKeys.slice(1).filter(k=>!env[k]?.trim())};
}

async function imageBytes(url,fetchImpl=fetch) {
  const u=new URL(url);
  check(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
    /^(?:m\.media-amazon\.com|images(?:-[a-z]+)?\.ssl-images-amazon\.com|images\.amazon\.com)$/.test(u.hostname),
    '主图地址不在允许范围');
  const res=await fetchImpl(u,{redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!res.ok||!/^image\/(png|jpeg)(;|$)/i.test(res.headers.get('content-type')||'')){
    await res.body?.cancel(); throw Error('主图响应无效');
  }
  const pieces=[];let n=0;
  for await(const chunk of res.body) {
    n+=chunk.length;check(n<=1500000,'主图过大');pieces.push(chunk);
  }
  return Buffer.concat(pieces).toString('base64');
}
function demo(){
  const {exampleRows}=require('../review.js');
  const products=[],offers={},evidence={};
  for(const [i,row] of exampleRows.entries()){
    const asin='DEMO'+String(i+1).padStart(6,'0');
    const {id,source,quote,pack,moq,match,peaks,units,fx,...rest}=row;
    const offerId=String(900000+i),skuId='S'+(i+1);
    products.push({...rest,asin,category:'Home & Kitchen',sellerCountry:'CN',fulfillment:'FBA',
      keyword:'demo',rating:4,reviews:120,sales:60,listed:'2025-11-27',metal:true,powered:false,electronic:false,
      toolSet:false,logo:false,usPriceVerified:true,organicWords:30,paidWords:20,organicTraffic:0.6,paidTraffic:0.4,source:'合成样例'});
    offers[asin]=[{offerId,skuId,title:row.name+' · 合成报价',quote,pack,moq,unit:'包'}];
    evidence[asin]={match,offerId,skuId,pack,units,proof:'合成 SKU 核对示例',peaks,fx};
  }
  return {products,offers,evidence};
}

async function runPipeline(request,deps={}){
  validate(request);
  const {mode}=request, live=mode==='live';
  const job=mode==='demo'?demo():request;
  const {keyword,traffic=false,page=1,offersPerProduct=2,images=false,suppliers=true,costs={},evidence={}}=job;
  const limit=job.limit??(job.products?.length||5);
  const missing=credentials(deps.env);
  const results=[],issues=[...(job.capture?.issues||[])],seen=new Set();
  let products=job.products;
  if (!products) {
    if(missing.sellerSprite.length&&!deps.sellerCall) throw Error('未发起采集，缺少 SELLERSPRITE_SECRET_KEY');
    const discover=require('./sellersprite.cjs').discover;
    const client=deps.sellerCall||createSellerClient();
    products=await discover({keyword,limit,page,traffic},client);
    check(Array.isArray(products)&&products.length,'卖家精灵未返回候选，请调整条件或核对权限');
  }
  let imageSize=0;
  const cache=new Map();
  for (const product of products.slice(0,limit)) {
    const asin=product.asin;
    if(!asinPattern.test(asin)||seen.has(asin)){
      issues.push({stage:'selection',asin,message:'缺失或重复的 ASIN，已跳过'});continue;
    }
    seen.add(asin);
    const ev=evidence[asin]||{};
    const issue=(stage,message)=>issues.push({stage,asin,message});
    let row;
    try {row=evaluateProduct(product,[],ev,costs);}
    catch(err){throw Error(asin+' 输入无效，'+err.message);}
    if(product.trafficStatus && product.trafficStatus!=='complete') issue('SellerSprite',String(product.trafficStatus));
    let offers=job.offers?.[asin]||[];
    if(live&&suppliers&&row.status!=='reject'){
      const query={limit:offersPerProduct};
      if(ev.offerId) query.offerId=String(ev.offerId);
      else query.keyword=ev.supplierKeyword||job.supplierKeyword||product.name?.slice(0,80)||keyword;
      const key=JSON.stringify(query);
      if(missing.ali1688.length&&!deps.aliCall) issue('1688','缺少 '+missing.ali1688.join('、'));
      else if(!query.offerId&&!query.keyword) issue('1688','缺少检索词或货号');
      else {
        if(!cache.has(key)) {
          const {findOffers}=require('./ali1688.cjs');
          try {cache.set(key,await findOffers(query,deps.aliCall));}
          catch {cache.set(key,null);}
        }
        const found=cache.get(key);
        if(!found) issue('1688','请求失败，请检查接口授权、额度及检索条件');
        else if(!found.length) issue('1688','未找到候选货源');
        else {
          offers=found;
          if(offers.some(o=>o.detailError))issue('1688','部分商品详情未取得，搜索起价未计入采购成本');
        }
      }
    }
    if(offers.length)row=evaluateProduct(product,offers,ev,costs);
    if(live&&images&&row.status!=='reject'&&product.imageUrl){
      try {
        check(imageSize<24000000,'主图总量超限');
        row.imageBase64=await imageBytes(product.imageUrl,deps.fetchImpl);imageSize+=row.imageBase64.length;
      } catch {issue('image','主图缺失、格式不符、超过上限或来源未获支持');}
    }
    observed.set(row,product);
    results.push(row);
  }
  check(results.length,'没有可复核的有效 ASIN');
  const summary={total:results.length,pass:0,pending:0,reject:0,replace:0};
  for(const r of results)summary[r.status]++;
  return {version:'1',mode,createdAt:new Date().toISOString(),summary,issues,results,
    ...(job.capture?{capturedAt:job.capture.collectedAt}:{})};
}

function toSnapshot(report,job={}){
  check(report.mode!=='demo','合成演示不能存为真实快照');
  const products=[],offers={},evidence={};
  for(const row of report.results){
    const {asin,product,offers:list}=row;
    products.push(observed.get(row)||product);
    offers[asin]=list;
    if(job.evidence?.[asin])evidence[asin]=job.evidence[asin];
  }
  return {mode:'snapshot',products,offers,evidence,costs:job.costs||{},...(job.capture?{capture:job.capture}:{})};
}
module.exports={runPipeline,toSnapshot,validate,credentials,schema,imageBytes};

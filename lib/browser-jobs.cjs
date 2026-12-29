'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {startBridge}=require('./browser-bridge.cjs');
const {validate}=require('../browser/harvest.js');
const {validate:validatePipeline,runPipeline}=require('./pipeline.cjs');
const {exportExcel}=require('./export.cjs');

const optSchema={type:'object',additionalProperties:false,properties:{
  limit:{type:'integer',minimum:1,maximum:50},pages:{type:'integer',minimum:1,maximum:5},
  offersPerProduct:{type:'integer',minimum:1,maximum:5},
  supplierKeyword:{type:'string',maxLength:100},queries:{type:'object',additionalProperties:{type:'string'}},
  traffic:{type:'boolean'},images:{type:'boolean'},suppliers:{type:'boolean'}
}};
const none={type:'object',additionalProperties:false,properties:{}};
const annotations={readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false};
const tools=[
  {name:'browser_start',description:'Start a 15-minute localhost session for one user-authorized browser extension capture. Return the one-time pairing code to the local user. No API keys. The person chooses a visible US results tab and starts collection. Saves a new local JSON snapshot before attempting review and Excel export.',inputSchema:optSchema,annotations},
  {name:'browser_status',description:'Read local capture state, output paths, counts and issues. For state=waiting, phase is waiting, paired or submitting. For pipeline_failed or excel_failed, use the saved snapshot for offline recovery. For snapshot_failed, ask the user to download JSON from the extension. No new requests.',inputSchema:none,annotations:{...annotations,readOnlyHint:true,idempotentHint:true}},
  {name:'browser_cancel',description:'Stop waiting for the local extension. Does not close browser tabs or remove reports.',inputSchema:none,annotations}
];
let current;
function status(){
  const result=current?.state||{state:'idle'};
  return result.state==='waiting'?{...result,phase:current.bridge.phase,expiresAt:current.bridge.expiresAt}:result;
}
function close(){current?.bridge?.close();}
function checkJob(job){
  if(job?.mode!=='snapshot'||job?.capture?.channel!=='browser'||!Array.isArray(job.products)||
     !job.products.length||job.products.length>50||Object.keys(job.evidence||{}).length||
     Object.keys(job.costs||{}).length||job.products.some(p=>p?.match!=null))
    throw Error('浏览器通道仅接受未核同款的网页快照');
  if(Object.keys(job.offers||{}).some(k=>!job.products.some(p=>p?.asin===k)))throw Error('商品编号与货源不一致');
}

// The exporter can succeed with no supplier quotes, or with a previous batch
// deliberately resubmitted after a timeout. Report source coverage separately.
function coverage(report,started,received) {
  const current=value=>{
    const t=typeof value==='string'?Date.parse(value):NaN;
    return Number.isFinite(t)&&t>=started&&t<=received;
  };
  const rows=report.results.map(({asin,product:p,offers})=>{
    const listed=p.url==='https://www.amazon.com/dp/'+asin&&p.currency==='USD'&&
      Number.isFinite(p.price)&&p.price>0&&current(p.checkedAt);
    const priced=offers.filter(o=>typeof o.offerId==='string'&&/^[1-9]\d{0,19}$/.test(o.offerId)&&
      o.url==='https://detail.1688.com/offer/'+o.offerId+'.html'&&
      !o.detailError&&!o.soldOut&&o.currency==='CNY'&&Number.isFinite(o.quote)&&o.quote>0&&
      (typeof o.skuId==='string'&&o.skuId.trim()||typeof o.sku==='string'&&o.sku.trim())&&current(o.quotedAt));
    const hasMoq=priced.some(o=>Number.isSafeInteger(o.moq)&&o.moq>0);
    return {asin,listed,priced:priced.length,hasMoq};
  });
  const count=test=>rows.filter(test).length;
  return {
    startedAt:new Date(started).toISOString(),receivedAt:new Date(received).toISOString(),
    capturedDuringSession:current(report.capturedAt),
    currentListings:count(r=>r.listed),
    currentQuotes:count(r=>r.priced>0),
    withBoth:count(r=>r.listed&&r.priced>0),
    withMoq:count(r=>r.listed&&r.hasMoq),
    rows
  };
}

async function saveJob(job,dir,started) {
  const received=Date.now();
  checkJob(job);
  try { validatePipeline(job); }
  catch { throw Error('网页快照格式无效'); }
  // Save the original observations before evaluating prices, images or fees.
  // A valid capture can contain a malformed cell that stops the review.
  let base,snapshot;
  try {
    const root=path.resolve(dir||process.env.SOURCING_OUTPUT_DIR||path.join(os.homedir(),'SourcingReview','reports'));
    fs.mkdirSync(root,{recursive:true,mode:0o700});
    base=path.join(root,'web-'+randomUUID());
    snapshot=base+'.json';
    fs.writeFileSync(snapshot,JSON.stringify(job),{flag:'wx',mode:0o600,flush:true});
  } catch { return {state:'snapshot_failed'}; }
  let report;
  try { report=await runPipeline(job); }
  catch { return {state:'pipeline_failed',snapshot}; }
  let excel;
  try {excel=exportExcel(report,base+'.xlsx');}
  catch {return {state:'excel_failed',snapshot,summary:report.summary};}
  return {state:'completed',snapshot,excel,summary:report.summary,capturedAt:report.capturedAt,issues:report.issues,
    ...(started==null?{}:{coverage:coverage(report,started,received)}),
    results:report.results.map(({asin,status,offers,missing})=>({asin,status,offerCount:offers.length,missing}))};
}

async function open(options={}){
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!Object.hasOwn(optSchema.properties,k)))
    throw Error('未知浏览器任务字段');
  const config=validate(options);
  if(current?.state.state==='waiting'||current?.state.state==='starting')throw Error('已有会话，请先完成或关闭');
  const record={state:{state:'starting'}};
  current=record;
  try{
    const started=Date.now();
    record.bridge=await startBridge({options:config,captureMs:3600000,onSubmit:job=>saveJob(job,undefined,started)});
    record.state={state:'waiting',expiresAt:record.bridge.expiresAt};
    record.done=record.bridge.done.then(result=>{record.state=result;return result;});
    return {...record.state,pin:record.bridge.pin,options:config};
  }catch(error){
    record.state={state:'failed'};
    throw Error(error.code==='EADDRINUSE'?'本机 17654 已有任务在等待，勿重复启动':'本机接收服务未能启动');
  }
}
async function call(name,args){
  if(name==='browser_start')return open(args);
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length)throw Error('本操作不接收路径或参数');
  if(name==='browser_cancel'){close();await current?.done;}
  if(name==='browser_status'||name==='browser_cancel')return status();
  throw Error('Unknown browser tool');
}
async function cli(options){
  const hello=await open(options);
  console.log(JSON.stringify(hello));
  const result=await current.done;
  console.log(JSON.stringify(result));
  if(result.state!=='completed')process.exitCode=4;
}
module.exports={tools,call,cli,close,saveJob,coverage};

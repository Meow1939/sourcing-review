'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {startBridge}=require('./browser-bridge.cjs');
const {validate}=require('../browser/harvest.js');
const {runPipeline}=require('./pipeline.cjs');
const {hasExcel,exportExcel}=require('./export.cjs');

const optSchema={type:'object',additionalProperties:false,properties:{
  limit:{type:'integer',minimum:1,maximum:50},pages:{type:'integer',minimum:1,maximum:5},
  offersPerProduct:{type:'integer',minimum:1,maximum:5},
  supplierKeyword:{type:'string',maxLength:100},queries:{type:'object',additionalProperties:{type:'string'}},
  traffic:{type:'boolean'},images:{type:'boolean'},suppliers:{type:'boolean'}
}};
const none={type:'object',additionalProperties:false,properties:{}};
const annotations={readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false};
const tools=[
  {name:'browser_start',description:'Start a 15-minute localhost session for one user-authorized browser extension capture. Return the one-time pairing code to the local user. No API keys. The person chooses a visible US results tab and starts collection. Saves a new JSON and Excel locally.',inputSchema:optSchema,annotations},
  {name:'browser_status',description:'Read the state of this MCP process’s browser capture, including output paths, counts and exceptions after submission. No new requests.',inputSchema:none,annotations:{...annotations,readOnlyHint:true,idempotentHint:true}},
  {name:'browser_cancel',description:'Stop waiting for the local extension. Does not close browser tabs or remove reports.',inputSchema:none,annotations}
];
let current;
function status(){return current?.state||{state:'idle'};}
function close(){current?.bridge?.close();}
function checkJob(job){
  if(job?.mode!=='snapshot'||job?.capture?.channel!=='browser'||!Array.isArray(job.products)||
     !job.products.length||job.products.length>50||Object.keys(job.evidence||{}).length||
     Object.keys(job.costs||{}).length||job.products.some(p=>p?.match!=null))
    throw Error('浏览器通道仅接受未核同款的网页快照');
  if(Object.keys(job.offers||{}).some(k=>!job.products.some(p=>p.asin===k)))throw Error('商品编号与货源不一致');
}

async function saveJob(job,dir) {
  checkJob(job);
  const report=await runPipeline(job);
  const root=path.resolve(dir||process.env.SOURCING_OUTPUT_DIR||path.join(os.homedir(),'SourcingReview','reports'));
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const base=path.join(root,'web-'+randomUUID());
  const snapshot=base+'.json';
  fs.writeFileSync(snapshot,JSON.stringify(job),{flag:'wx',mode:0o600});
  let excel;
  try {excel=exportExcel(report,base+'.xlsx');}
  catch {return {state:'excel_failed',snapshot,summary:report.summary};}
  return {state:'completed',snapshot,excel,summary:report.summary,capturedAt:report.capturedAt,issues:report.issues,
    results:report.results.map(({asin,status,offers,missing})=>({asin,status,offerCount:offers.length,missing}))};
}

async function open(options={}){
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!Object.hasOwn(optSchema.properties,k)))
    throw Error('未知浏览器任务字段');
  const config=validate(options);
  if(current?.state.state==='waiting'||current?.state.state==='starting')throw Error('已有会话，请先完成或关闭');
  if(!hasExcel())throw Error('未配置 Python、openpyxl 或 Pillow。仍可在扩展中离线保存 JSON。');
  const record={state:{state:'starting'}};
  current=record;
  try{
    record.bridge=await startBridge({options:config,onSubmit:job=>saveJob(job)});
    record.state={state:'waiting',expiresAt:new Date(Date.now()+900000).toISOString()};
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
module.exports={tools,call,cli,close,saveJob};

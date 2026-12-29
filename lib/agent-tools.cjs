'use strict';
const {runPipeline,schema,credentials}=require('./pipeline.cjs');
const {agentExport,hasExcel}=require('./export.cjs');
const {createSellerClient}=require('./seller-transport.cjs');
const browserJobs=require('./browser-jobs.cjs');
const liveEnabled=()=>process.env.SOURCING_ENABLE_LIVE==='1';
const empty={type:'object',additionalProperties:false,properties:{}};
const remote={readOnlyHint:true,destructiveHint:false,idempotentHint:false,openWorldHint:true};
const subset=keys=>({...empty,properties:Object.fromEntries(keys.map(k=>[k,schema.properties[k]]))});
const tools=[
  {name:'sourcing_status',description:'Check local Excel readiness, live opt-in and missing environment variable names. Does not send requests or return secrets.',inputSchema:empty,
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
  {name:'seller_search',description:'US SellerSprite product search. Uses platform quota. Optional traffic lookup per ASIN. No procurement queries.',
    inputSchema:{...subset(['keyword','traffic','limit','page']),required:['keyword']},annotations:remote},
  {name:'find_1688',description:'Request candidate offers and SKU details by keyword, exact offerId or public alicdn.com image URL from 1688. Uses platform quota. A result is not evidence of a verified match.',
    inputSchema:{...empty,properties:{keyword:{type:'string',maxLength:200},imageUrl:{type:'string',maxLength:2048},offerId:{type:'string',pattern:'^[0-9]+$'},limit:{type:'integer',minimum:1,maximum:10}}},
    annotations:remote},
  {name:'run_sourcing',description:'Amazon US screening, authorized SellerSprite and 1688 lookup, SKU/pack review and optional Excel export. mode demo or snapshot is offline. live can consume quota. No arbitrary file paths. Review issues, missing fields and sales scope.',
    inputSchema:{...schema,properties:{...schema.properties,exportExcel:{type:'boolean'},brief:{type:'boolean'}}},
    annotations:{...remote,readOnlyHint:false}},
  ...browserJobs.tools
];

function status(){
  return {liveEnabled:liveEnabled(),missing:credentials(),excelReady:hasExcel(),liveAccessTested:false};
}
function guard(){
  if(!liveEnabled())throw Error('未启用联网采集。由本机在启动服务前设置 SOURCING_ENABLE_LIVE=1。');
}
function briefReport(report){
  const {results,...summary}=report;
  return {...summary,results:results.map(({asin,name,status,missing,reasons,nextAction,cap,cost,profit,offers})=>
    ({asin,name,status,missing,reasons,nextAction,cap,cost,profit,offerCount:offers.length}))};
}
async function callAgentTool(name,args){
  const tool=tools.find(t=>t.name===name);
  if(!tool||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(tool.inputSchema.properties,k)))
    throw Error('Invalid tool arguments');
  if(name==='sourcing_status') return status();
  if(name.startsWith('browser_'))return browserJobs.call(name,args);
  if(name==='find_1688'){
    guard();
    const queries=['keyword','offerId','imageUrl'].filter(k=>Object.hasOwn(args,k));
    if(queries.length!==1||typeof args[queries[0]]!=='string'||!args[queries[0]].trim()||
       args.imageUrl?.length>2048||args.limit!==undefined&&!Number.isInteger(args.limit))
      throw Error('指定 keyword、offerId 或 imageUrl 其中一项，limit 须为整数');
    const {findOffers}=require('./ali1688.cjs');
    return {offers:await findOffers(args)};
  }
  if(name==='seller_search'){
    guard();
    require('./pipeline.cjs').validate({mode:'live',...args});
    return {products:await require('./sellersprite.cjs').discover({limit:5,page:1,traffic:false,...args},createSellerClient())};
  }
  const {exportExcel=false,brief=false,...job}=args;
  if(typeof exportExcel!=='boolean'||typeof brief!=='boolean')throw Error('exportExcel 与 brief 须为布尔值');
  if(job.mode==='live')guard();
  if(exportExcel&&!hasExcel())throw Error('Excel 依赖尚未安装，未发起请求');
  const report=await runPipeline(job);
  if(exportExcel) report.excel=agentExport(report);
  if(brief) return briefReport(report);
  // Large binary images belong in the workbook, never in model context.
  for(const r of report.results) {
    delete r.imageBase64;
    delete r.product.imageBase64;
  }
  if (Buffer.byteLength(JSON.stringify(report))>2*1024*1024) return {...briefReport(report),truncated:true};
  return report;
}
module.exports={tools,callAgentTool,status,briefReport};

'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createSellerClient}=require('../lib/seller-transport.cjs');
const {create1688Client}=require('../lib/ali1688.cjs');
const {runPipeline,toSnapshot,imageBytes}=require('../lib/pipeline.cjs');
const {hasExcel}=require('../lib/export.cjs');
const {screen}=require('../lib/selection.cjs');

const asin='DEMO000001';
const product={asin,name:'合成支架',price:20,category:'Home & Kitchen',rating:4,reviews:800,
  sellerCountry:'CN',fulfillment:'FBM',sales:30,listed:'2025-01-01',organicWords:2,paidWords:1,
  organicTraffic:0.75,paidTraffic:0.25,usPriceVerified:true,metal:true,powered:false,electronic:false,
  toolSet:false,logo:false,length:30,width:20,height:10,weight:0.8};
const costs={fx:7,commission:15,lowFee:3,highFee:4,other:2};
const offer={offerId:'88001',skuId:'93001',pack:2,moq:10,quote:15};
const ev={offerId:'88001',skuId:'93001',proof:'mock evidence',pack:2,units:4,match:'verified',peaks:[1,1.1,1.2,1.3,2.4]};
const local=(p={},e={},o=offer)=>({mode:'snapshot',products:[{...product,...p}],costs,offers:{[asin]:[o]},evidence:{[asin]:{...ev,...e}}});
async function row(...args){return (await runPipeline(local(...args))).results[0];}

test('卖家精灵 HTTP 握手、SSE 商品、流量与 1688 搜索详情经真实适配器衔接，快照可离线补证',async()=>{
  const requests=[];
  const sellerCall=createSellerClient({secret:'mock',fetchImpl:async(url,init)=>{
    assert.equal(url,'https://mcp.sellersprite.com/v2/mcp');
    assert.equal(init.redirect,'error');
    const {method,id,params}=JSON.parse(init.body);
    requests.push(params?.name||method);
    if(method==='initialize')return Response.json({id,result:{protocolVersion:'2025-06-18'}},{headers:{'mcp-session-id':'mock-id'}});
    assert.equal(init.headers['mcp-session-id'],'mock-id');
    if(method==='notifications/initialized') return new Response(null,{status:202});
    if(params.name==='asin_list'){
      const items=[{asin,title:product.name,price:20,nodeLabelPath:product.category,rating:4,totalReview:20,
        sellerNation:'CN',fulfillment:'FBA',pkgDimensions:'30 x 20 x 10 cm',pkgWeight:'800 g'}];
      const reply={id,result:{content:[{type:'text',text:JSON.stringify({data:{items}})}]}};
      return new Response(': ping\n\ndata: '+JSON.stringify(reply)+'\n\n',{headers:{'content-type':'text/event-stream'}});
    }
    const items=['bracket','shelf','sponsor'].map((keyword,i)=>({keyword,trafficWordTypes:[i===2?'ADS':'ORGANIC'],
      matchedAsins:[{asin,trafficShare:[0.5,0.25,0.25][i],naturalRatio:i===2?0:1,adRatio:i===2?1:0}]}));
    return Response.json({id,result:{structuredContent:{items,summary:{keywordCount:3},page:{hasMore:false,truncated:false}}}});
  }});
  const aliCall=create1688Client({appKey:'demo',appSecret:'demo',accessToken:'demo',fetchImpl:async(url,init)=>{
    const detail=url.includes('queryProductDetail');
    requests.push(detail?'detail':'search');
    assert.equal(init.redirect,'error');
    const offerId=88001;
    const result=detail?{offerId,productSaleInfo:{quoteType:1,minOrderQuantity:10},
      productSkuInfos:[{skuId:93001,price:15,packQuantity:2}]}:{data:[{offerId,price:1}]};
    return Response.json({result:{success:true,result}});
  }});
  const job={mode:'live',keyword:'bracket',traffic:true,supplierKeyword:'层板支架',costs};
  const r=await runPipeline(job,{sellerCall,aliCall});
  assert.deepEqual(requests,['initialize','notifications/initialized','asin_list','keyword_asin_list','search','detail']);
  const x=r.results[0];
  assert.equal(x.status,'pending');
  assert.equal(x.cost,null);
  assert.equal(x.product.organicTraffic,0.75);
  assert.equal(x.product.paidWords,1);
  assert.equal(x.product.weight,0.8);
  assert.equal(x.offers[0].quote,15);
  assert.equal(x.offers[0].minPrice,1);
  const job2=toSnapshot(r,job);
  assert.equal((await runPipeline(job2)).results[0].cap,30);
  job2.evidence[asin]={...ev,sales:90,listed:'2025-01-01',usPriceVerified:true,metal:true,powered:false,
    electronic:false,toolSet:false,logo:false};
  const final=(await runPipeline(job2)).results[0];
  assert.equal(final.status,'pass');
  assert.equal(final.cost,30);
  assert.equal(final.profit,7);
  assert.equal(final.adRatio,35);
});

test('同款必须绑定同一货号、SKU、数量与证据，报价变更、断货、阶梯冲突均不能误通过',async()=>{
  assert.equal((await row()).status,'pass');
  for(const change of [{skuId:'991'},{offerId:'450'},{proof:''},{skuId:''},{pack:4},{expectedQuote:13},{tierMin:100}]) {
    const result=await row({},change);
    assert.equal(result.cost,null);assert.notEqual(result.status,'pass');
  }
  for(const change of [{currency:'USD'},{soldOut:true},{detailError:'missing'},{quote:undefined,minPrice:1}]){
    assert.equal((await row({},{},{...offer,...change})).cost,null);
  }
  const given=await row({},{tierMin:25},{...offer,tiers:[{tierMin:25,quote:12}]});
  assert.equal(given.order,300);
  assert.equal(given.cost,24);
  assert.equal((await row({},{peaks:[3,3,2]})).status,'reject');
  assert.equal((await row({},{peaks:[1]})).status,'pending');
  assert.equal((await row({},{logo:true})).status,'reject');
  assert.equal((await row({salesFloor:100})).status,'pending');
  assert.equal((await row({spWords:2})).status,'reject');
  assert.equal((await row({organicTraffic:0.9})).status,'pending');
  assert.equal((await row({currency:'CAD'})).profit,null);
  assert.equal((await row({},{skuId:'undefined'},{...offer,skuId:undefined})).cost,null);
  const job=local({logo:undefined},{logo:false});
  const snap=toSnapshot(await runPipeline(job),job);
  assert.equal(snap.products[0].logo,undefined);
  snap.evidence[asin].logo=true;
  assert.equal((await runPipeline(snap)).results[0].status,'reject');
});
test('只有线索或指定阶梯缺价时，保留原记录但不选中也不计价',async()=>{
  for(const quote of [null,undefined,0,'0',-1,'待询价']){
    const lead={...offer,minPrice:2,quote};
    const result=await row({},{},lead);
    assert.deepEqual(result.offers,[lead]);
    assert.equal(result.selectedOffer,null);
    assert.equal(result.input.quote,undefined);
    assert.equal(result.order,null);
    assert.equal(result.cost,null);
    assert.equal(result.status,'pending');
  }
  assert.equal((await row({},{tierMin:100})).selectedOffer,null);
  const onlyTier={...offer,quote:undefined,tiers:[{tierMin:25,quote:12}]};
  const tier=await row({},{tierMin:25},onlyTier);
  assert.equal(tier.selectedOffer.quote,12);
  assert.equal(tier.cost,24);
  const mismatch=await row({},{match:'mismatch'},onlyTier);
  assert.equal(mismatch.selectedOffer,null);
  assert.equal(mismatch.status,'replace');
});
test('两个来源都过线但流量数值冲突，其他证据齐全仍需待核',async()=>{
  const trafficConflict={selection:{organicWords:2,paidWords:1},reverse:{organicWords:8,paidWords:2}};
  const result=await row({trafficConflict});
  assert.equal(result.status,'pending');
  assert.ok(result.missing.includes('trafficSourceConflict'));
  assert.deepEqual(result.product.trafficConflict,trafficConflict);
});
test('筛选边界、广告与自然口径、分组和缺证',async()=>{
  assert.deepEqual(screen(product),{missing:[],reasons:[]});
  for(const bad of [{price:60.01},{price:14.99},{sellerCountry:'US'},{listed:'2024-12-31'},
    {sales:29},{sales:1001},{reviews:801},{rating:3.99},{organicWords:1},{organicTraffic:0.2},
    {metal:false},{powered:true},{electronic:true},{toolSet:true},{category:'Toys & Games'},{logo:true}])
    assert.equal((await row(bad)).status,'reject',JSON.stringify(bad));
  const unknown=await row({paidWords:undefined,sales:undefined,otherSales:200});
  assert.equal(unknown.status,'pending');
  assert.ok(unknown.missing.includes('sales')&&unknown.missing.includes('paidWords'));
  assert.equal((await runPipeline({mode:'demo'})).summary.total,8);
});
test('拒绝项不查 1688，同词复用，部分故障保留线索和待办',async()=>{
  let calls=0;
  const job={mode:'live',supplierKeyword:'夹子',products:[{...product,price:88},{...product,asin:'DEMO000002'},
    {...product,asin:'DEMO000003'},product]};
  const report=await runPipeline(job,{aliCall:async()=>{calls++;throw Error('sensitive');}});
  assert.equal(calls,1);
  assert.equal(report.summary.total,3);
  assert.equal(report.summary.reject,1);
  assert.equal(report.issues.length,3);
  assert.ok(!JSON.stringify(report).includes('sensitive'));
  await assert.rejects(runPipeline({mode:'live',keyword:'demo'},{env:{}}),/SELLERSPRITE/);
  await assert.rejects(runPipeline({mode:'demo',keyword:'real'}),/demo/);
  await assert.rejects(runPipeline({mode:'live',keyword:'a',limit:101}),/limit/);
  await assert.rejects(runPipeline({mode:'snapshot',products:[product],offers:{[asin]:[{asin:'DEMO000004'}]}}),/ASIN/);
});
test('主图域名、响应限制和凭证隔离',async()=>{
  for(const link of ['file:///C:/test','https://localhost/logo','https://m.media-amazon.com.bad.invalid/','https://me@m.media-amazon.com/']){
    await assert.rejects(imageBytes(link,()=>assert.fail('unexpected network')),/主图/);
  }
  const bytes=await imageBytes('https://m.media-amazon.com/example.jpg',async (u,opts)=>{
    assert.equal(opts.redirect,'error');
    return new Response('hi',{headers:{'content-type':'image/jpeg'}});
  });
  assert.equal(bytes,Buffer.from('hi').toString('base64'));
  const seller=createSellerClient({secret:'do-not-echo',fetchImpl:async()=>new Response('do-not-echo',{status:401})});
  await assert.rejects(seller('asin_list',{}),err=>/401/.test(err.message)&&!err.message.includes('do-not-echo'));
  await assert.rejects(seller('other',{}),/未授权/);
});
test('CLI 和 MCP 端到端导出同一批次，保护文件路径和联网开关',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sourcing-e2e-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const exec=(args,input='')=>spawnSync(process.execPath,[require.resolve('../bin/cli.cjs'),...args],{input,encoding:'utf8',
    timeout:40000,windowsHide:true,env:{...process.env,SOURCING_ENABLE_LIVE:'0',SOURCING_OUTPUT_DIR:dir}});
  const excel=hasExcel(), dest=path.join(dir,'a.xlsx');
  const cli=exec(['pipeline','-',...(excel?['--excel',dest]:[])],JSON.stringify(local()));
  assert.equal(cli.status,0,cli.stderr);
  const expected=JSON.parse(cli.stdout);
  if(excel){
    assert.equal(expected.excel.sheets,11);
    assert.equal(exec(['pipeline','demo','--excel',dest]).status,4);
  }else t.diagnostic('Python Excel dependencies unavailable, verifying JSON only');
  const msg=(id,method,params)=>JSON.stringify({jsonrpc:'2.0',id,method,params});
  const call=(id,args)=>msg(id,'tools/call',{name:'run_sourcing',arguments:args});
  const result=exec(['mcp'],[msg(1,'initialize',{protocolVersion:'2025-06-18'}),
    call(2,{mode:'live',keyword:'a'}),call(3,{mode:'demo',output:dest}),
    call(4,{...local(),exportExcel:excel})].join('\n'));
  assert.equal(result.status,0,result.stderr);
  const [,blocked,bad,ok]=result.stdout.trim().split('\n').map(l=>JSON.parse(l).result);
  assert.equal(blocked.isError,true);
  assert.equal(bad.isError,true);
  assert.equal(ok.isError,false);
  assert.deepEqual(ok.structuredContent.results,expected.results);
  if(excel) {
    const output=ok.structuredContent.excel.file;
    assert.equal(path.dirname(output),dir);
    assert.equal(fs.readFileSync(output,'utf8').slice(0,2),'PK');
  }
});

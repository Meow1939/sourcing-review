'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {collect,validate,searchURL,detailURL}=require('../browser/harvest.js');
const {saveJob,coverage}=require('../lib/browser-jobs.cjs');
const {runPipeline}=require('../lib/pipeline.cjs');
const {hasExcel}=require('../lib/export.cjs');
const {startBridge}=require('../lib/browser-bridge.cjs');
const {callAgentTool}=require('../lib/agent-tools.cjs');
const root=path.join(__dirname,'../browser');
const product=(n,details={})=>({asin:'DEMO00000'+n,name:'Shelf bracket',price:25,...details});
const list=(...products)=>({kind:'products',products});
const url=detailURL('12345');
const offer={offerId:'12345',skuId:'102',sku:'大号',quote:15,moq:5,unit:'包',pack:2,url};
const detail={kind:'detail',offers:[offer]};
const search={kind:'search',offers:[{offerId:'12345',minPrice:1.1,quote:1.1,url:'https://example.invalid/ignored'}]};
const opts={limit:4,supplierKeyword:'层板支架',traffic:true};
const sample=()=>collect(opts,{
  seller:async()=>list(product(1),product(2,{price:70})),
  traffic:async()=>[{kind:'traffic',asin:product(1).asin,traffic:{paidWords:3,organicWords:4}}],
  supplier:async(_,type)=>type==='detail'?detail:search
});

test('扩展权限限定，不申请 Cookie、任意站点或后台常驻内容脚本',()=>{
  const manifest=require('../browser/manifest.json');
  assert.deepEqual(manifest.permissions,['scripting']);
  assert.equal(manifest.version,require('../package.json').version);
  assert.equal(manifest.content_scripts,undefined);
  assert.ok(manifest.host_permissions.every(u=>['www.sellersprite.com','sellersprite.com','cn.sellersprite.com',
    'detail.1688.com','s.1688.com','m.media-amazon.com','images-na.ssl-images-amazon.com','127.0.0.1']
    .includes(new URL(u).hostname)));
  for(const file of fs.readdirSync(root).filter(n=>n.endsWith('.js'))){
    const js=fs.readFileSync(path.join(root,file),'utf8');
    new vm.Script(js);
    assert.doesNotMatch(js,/document\.cookie|chrome\.(?:cookies|debugger|webRequest)|localStorage|sessionStorage/);
  }
  const page=fs.readFileSync(path.join(root,'capture.html'),'utf8');
  const script=fs.readFileSync(path.join(root,'capture.js'),'utf8');
  for(const [,id] of script.matchAll(/\$\('([\w-]+)'\)/g))assert.ok(page.includes('id="'+id+'"'),id);
  for(const [,file] of page.matchAll(/(?:src|href)="([^"]+)"/g))assert.ok(fs.existsSync(path.join(root,file)));
});
test('GBK 中文查询与固定详情地址，拒绝无效货号、外部路径和越界批次',()=>{
  assert.equal(searchURL('层板支架').split('=')[1],'%B2%E3%B0%E5%D6%A7%BC%DC');
  assert.ok(searchURL('a &b=1#x').endsWith('a%20%26b%3D1%23x'));
  assert.throws(()=>searchURL('🔎'));
  assert.throws(()=>detailURL('123?next=abc'));
  for(const o of [{limit:0},{offersPerProduct:6},{pages:6},{queries:{a:'a'}},{images:1}])assert.throws(()=>validate(o));
  assert.deepEqual(validate(require('../examples/browser.json')).limit,3);
});
test('翻页、重复子体、初筛、同词共用搜索、反查与商品编号核对',async()=>{
  const calls=[];
  const result=await collect({...opts,pages:2},{
    seller:async n=>n===1?list(product(1),product(2)):list(product(2),product(3),product(4,{price:80})),
    traffic:async()=>[{kind:'traffic',asin:product(3).asin,traffic:{organicWords:1,paidWords:4}}],
    supplier:async(u,t)=>{calls.push(u);return t==='search'?search:detail;}
  });
  assert.deepEqual(calls,[searchURL(opts.supplierKeyword),url]);
  const r=await runPipeline(result);
  assert.equal(r.summary.total,4);
  assert.equal(r.summary.reject,2);
  assert.equal(r.summary.pending,2);
  assert.equal(r.results[0].input.quote,15);
  assert.equal(r.results[0].cost,null);
  assert.equal(r.results[0].offers[0].minPrice,1.1);
  assert.equal(r.results[2].offers.length,0);
  assert.ok(r.capturedAt);
});
test('反查冲突不混合不同来源，任一页面已触发的淘汰项继续阻止寻源',async()=>{
  for(const [selection,reverse,expected] of [
    [{organicWords:8,paidWords:15},{organicWords:4,paidWords:10},'selection'],
    [{organicWords:8,paidWords:15},{organicWords:14,paidWords:10},'selection'],
    [{organicTraffic:0.7,paidTraffic:0.3,paidWords:1},{organicTraffic:0.3,paidTraffic:0.7},'reverse'],
    [{organicWords:10,paidWords:5},{organicWords:6,spWords:6},'reverse']
  ]){
    let calls=0;
    const job=await collect(opts,{
      seller:async()=>list(product(1,selection)),
      traffic:async()=>[{kind:'traffic',asin:product(1).asin,traffic:reverse}],
      supplier:async()=>{calls++;return search;}
    });
    const p=job.products[0];
    assert.equal(calls,0);
    assert.deepEqual(p.trafficConflict,{selection,reverse});
    for(const k of new Set([...Object.keys(selection),...Object.keys(reverse)]))
      assert.equal(p[k],p.trafficConflict[expected][k]);
    assert.match(job.capture.issues[0].message,/冲突/);
    const [r]=(await runPipeline(JSON.parse(JSON.stringify(job)))).results;
    assert.equal(r.status,'reject');
    assert.ok(r.missing.includes('trafficSourceConflict'));
  }
});
test('不同流量周期的零散指标不能拼接成一次淘汰',async()=>{
  const job=await collect({...opts,suppliers:false},{
    seller:async()=>list(product(1,{organicWords:5,trafficPeriod:'30天'})),
    traffic:async()=>[{kind:'traffic',asin:product(1).asin,traffic:{paidWords:8,trafficPeriod:'7天'}}]
  });
  assert.equal(job.products[0].paidWords,undefined);
  assert.equal(job.products[0].trafficPeriod,'30天');
  assert.equal(job.products[0].trafficConflict.reverse.paidWords,8);
  assert.equal((await runPipeline(job)).results[0].status,'pending');
});
test('未取得有效规格价的详情只保留线索，重复检索不添加采价时间或选中标记',async()=>{
  const hit={...search.offers[0],title:'检索线索'};
  for(const row of [{},{quote:0},{quote:-1},{quote:2,currency:'USD'},{quote:5,soldOut:true}]){
    const job=await collect({...opts,traffic:false},{
      seller:async()=>list(product(1),product(2)),
      supplier:async(u,type)=>type==='search'?{kind:'search',offers:[hit]}:
        {kind:'detail',offers:[{offerId:hit.offerId,title:'',moq:7,quotedAt:'stale',...row}],issue:'需展开规格'}
    });
    const report=await runPipeline(job);
    for(const result of report.results){
      assert.equal(result.selectedOffer,null);
      assert.equal(result.input.quote,undefined);
      const [lead]=result.offers;
      assert.equal(lead.title,hit.title);
      assert.equal(lead.minPrice,hit.minPrice);
      assert.equal(lead.moq,7);
      assert.equal(lead.quote,undefined);
      assert.equal(lead.quotedAt,undefined);
      assert.match(lead.detailError,/展开规格/);
    }
  }
  const [r]=(await runPipeline(await sample())).results;
  assert.equal(r.selectedOffer.quote,15);
  assert.ok(Number.isFinite(Date.parse(r.selectedOffer.quotedAt)));
});
test('验证、详情跳过、货号跳转及重复反查绝不产生同款价',async()=>{
  await assert.rejects(collect(opts,{seller:async()=>({kind:'blocked',issue:'请登录'})}),/请登录/);
  const job=await collect({traffic:true,queries:{DEMO000001:'#12345'}},{
    seller:async()=>list(product(1),product(2)),
    traffic:async()=>Array(2).fill({kind:'traffic',asin:'DEMO000001',traffic:{paidWords:8,organicWords:1}}),
    supplier:async (_u,t)=>t==='detail'?{kind:'detail',offers:[{...offer,offerId:'999'}]}:{kind:'blocked',issue:'请验证'}
  });
  assert.equal(job.products[0].paidWords,undefined);
  assert.equal(job.offers.DEMO000001[0].quote,undefined);
  assert.match(job.offers.DEMO000001[0].detailError,/线索/);
  assert.equal(job.offers.DEMO000002.length,0);
  assert.ok(job.capture.issues.some(i=>i.message.includes('验证')));
  assert.equal((await runPipeline(job)).summary.pass,0);
});
test('停止后保留已采结果，单个主图失败不会中断任务',async()=>{
  let stopped=false;
  const job=await collect({images:true},{seller:async()=>list(product(1,{imageUrl:'bad'}),product(2)),
    image:async()=>{throw Error('ignored');},supplier:async()=>{stopped=true;return search;},stop:()=>stopped});
  assert.equal(job.products.length,2);
  assert.equal(job.offers.DEMO000001.length,0);
  assert.equal(job.capture.issues.length,2);
});
test('浏览器提交入口只接受未核的网页快照，不允许被切换为付费接口',async()=>{
  const job=await sample();
  for(const invalid of [{...job,mode:'live'},{...job,evidence:{DEMO000001:{match:'verified'}}},
    {...job,capture:null},{...job,offers:{DIFFERENT1:[]}}])await assert.rejects(saveJob(invalid));
  assert.equal((await callAgentTool('browser_status',{})).state,'idle');
  await assert.rejects(callAgentTool('browser_start',{path:'file'}));
  await assert.rejects(callAgentTool('browser_status',{directory:'test'}));
});
test('新增的售价与规格价须属于同一款，本机重发不能充作新采集',()=>{
  const started=Date.parse('2026-10-02T10:00:00Z'), received=started+60000;
  const when=new Date(started+1000).toISOString();
  const before=new Date(started-1000).toISOString();
  const row=(n,p={},o={})=>{
    const source=product(n,p);
    return {asin:source.asin,product:{currency:'USD',checkedAt:when,url:'https://www.amazon.com/dp/'+source.asin,...source},
      offers:[{...offer,currency:'CNY',quotedAt:when,...o}]};
  };
  const r={capturedAt:when,results:[
    row(1),row(2,{checkedAt:before}),row(3,{},{quotedAt:before}),row(4,{},{quote:undefined,minPrice:2}),
    row(5,{},{url:'https://detail.1688.com/offer/98.html'}),row(6,{},{moq:null}),row(7,{},{soldOut:true}),
    row(8,{},{quotedAt:new Date(received+1000).toISOString()}),row(9,{},{skuId:'',sku:'  '})
  ]};
  const c=coverage(r,started,received);
  assert.equal(c.currentListings,8);
  assert.equal(c.currentQuotes,3);
  assert.equal(c.withBoth,2);
  assert.equal(c.withMoq,1);
  assert.ok(c.capturedDuringSession);
  const replay=coverage(r,received+5000,received+10000);
  assert.equal(replay.withBoth,0);
  assert.equal(replay.capturedDuringSession,false);
});

test('网页合成快照通过真实本机回环服务写出 Excel 与可离线复核的 JSON',async t=>{
  if(!hasExcel())return t.skip('Python Excel environment unavailable');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sourcing-web-'));
  const bridge=await startBridge({port:0,onSubmit:job=>saveJob(job,dir)});
  t.after(()=>{bridge.close();fs.rmSync(dir,{recursive:true,force:true});});
  const post=async (route,body)=>fetch('http://127.0.0.1:'+bridge.port+'/'+route,{method:'POST',headers:{
    origin:'chrome-extension://'+'a'.repeat(32),'content-type':'application/json','x-sourcing-session':bridge.pin
  },body:JSON.stringify(body)});
  assert.equal((await post('connect',{})).status,200);
  const response=await (await post('submit',await sample())).json();
  const out=await bridge.done;
  assert.equal(out.state,'completed');
  assert.equal(response.ok,true);
  assert.equal(response.excel,undefined);
  assert.equal(out.excel.sheets,11);
  assert.deepEqual(out.excel.audit,{products:2,pictures:0,offerRows:1,pricedRows:1});
  assert.equal(out.summary.total,2);
  assert.deepEqual((await runPipeline(JSON.parse(fs.readFileSync(out.snapshot,'utf8')))).summary,out.summary);
  assert.equal(fs.readFileSync(out.excel.file).subarray(0,2).toString(),'PK');
});

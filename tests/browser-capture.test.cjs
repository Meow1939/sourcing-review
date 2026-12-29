'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const path=require('node:path');
const fs=require('node:fs');
const {collect}=require('../browser/harvest.js');
const source=name=>fs.readFileSync(path.join(__dirname,'../browser',name),'utf8');
const product={asin:'DEMO000001',price:25,name:'Bracket'};
const job=()=>({mode:'snapshot',products:[product],offers:{},evidence:{},capture:{channel:'browser',issues:[]}});
function harness(){
  const element=()=>({
    value:'',children:[],textContent:'',disabled:false,hidden:false,checked:false,
    appendChild(c){this.children.push(c);return c;},
    append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;}
  });
  const fields=Object.fromEntries([...source('capture.html').matchAll(/id="([\w-]+)"/g)].map(m=>[m[1],element()]));
  for(const k of ['limit','pages','offersPerProduct','seller'])fields[k].value='1';
  const document={getElementById:id=>fields[id],createElement:element,createTextNode:s=>s};
  const chrome={tabs:{query:async()=>[],get:async()=>({url:'https://www.sellersprite.com/',status:'complete'})}};
  const ctx=vm.createContext({document,chrome,URL,TextEncoder,TextDecoder,AbortSignal,setTimeout:fn=>fn(),
    Option:function(label,value){return {label,value};}});
  for(const [,name] of source('capture.html').matchAll(/<script defer src="([^"]+)"/g)){
    vm.runInContext(source(name),ctx,{filename:name});
  }
  return {fields,ctx};
}
test('waiting for the same ASIN also waits for title, image and price to settle', async()=>{
  const {ctx}=harness();
  let count=0;
  const values=[{asin:product.asin,price:18},product,{...product,imageUrl:'demo.jpg'}];
  ctx.scan=async()=>({kind:'products',products:[values[Math.min(count++,2)]]});
  const result=await ctx.waitPage(1,'products');
  assert.equal(count,5);
  assert.equal(result.products[0].imageUrl,'demo.jpg');
  assert.equal(result.products[0].price,25);
});
test('missing SKU pauses for retry and leaves the incomplete tab open on skip',async()=>{
  const {ctx}=harness();
  const url='https://detail.1688.com/offer/1234.html';
  const tab={id:2,url,status:'complete',active:false};
  let retry=0,removed=false;
  Object.assign(ctx.chrome.tabs,{create:async()=>tab,get:async()=>tab,remove:async()=>{removed=true;}});
  ctx.scan=async()=>({kind:'detail',offers:[{offerId:'1234'}],issue:'展开规格'});
  ctx.promptRetry=async(id,note)=>{retry++;assert.equal(id,2);assert.equal(note,'展开规格');return false;};
  const result=await ctx.supplier(url,'detail');
  assert.equal(retry,1);
  assert.equal(removed,false);
  assert.equal(result.issue,'展开规格');
  assert.equal(result.kind,'unknown');
});
test('a failed fresh collection never offers to download or send the prior batch',async()=>{
  const {ctx,fields:f}=harness();
  ctx.render(job(),'done');
  assert.equal(f.save.disabled,false);
  ctx.Harvest.collect=async()=>{throw Error('no result');};
  await f.start.onclick();
  assert.equal(f.message.textContent,'no result');
  assert.equal(f.total.textContent,'0');
  assert.equal(f.rows.children.length,0);
  assert.equal(f.save.disabled,true);
  f.pin.value='1'.repeat(16);
  ctx.local=async()=>({options:{}});
  await f.pair.onclick();
  assert.equal(f.send.hidden,true);
});
test('oversize jobs offer per-ASIN downloads and never attempt an over-limit POST',async()=>{
  const {ctx,fields:f}=harness();
  f.pin.value='1'.repeat(16);
  let requests=0;
  ctx.fetch=async()=>{requests++;return {ok:true,json:async()=>({options:{}})};};
  await f.pair.onclick();
  const batch=job();
  batch.products=Array.from({length:25},(_,i)=>({...product,asin:'DEMO'+String(i).padStart(6,'0'),imageBase64:'a'.repeat(385000)}));
  ctx.render(batch,'done');
  await ctx.submit();
  assert.equal(requests,1);
  assert.match(f.state.textContent,/8 MiB/);
  assert.equal(f.parts.children.length,2);
  assert.equal(f.parts.hidden,false);
});
test('receiver failures carry actionable instructions and expire the used pairing',async()=>{
  for(const [state,label] of [['excel_failed',/Excel 导出失败/],['pipeline_failed',/复核失败/],['snapshot_failed',/未能写入/]]){
    const {ctx,fields:f}=harness();
    f.pin.value='1'.repeat(16);
    ctx.local=async route=>route==='connect'?{options:{}}:{ok:false,state};
    await f.pair.onclick();
    ctx.render(job(),'done');
    await ctx.submit();
    assert.match(f.state.textContent,label);
    assert.equal(f.connection.textContent,'本地快照模式');
    assert.equal(f.save.disabled,false);
  }
});
test('reused search failures stay associated with each ASIN, thumbnails survive a large batch',async()=>{
  const products=Array.from({length:18},(_,i)=>({...product,asin:'DEMO'+String(i).padStart(6,'0'),imageUrl:'photo'}));
  let calls=0;
  const data=await collect({limit:18,supplierKeyword:'bracket'},{
    seller:async()=>({kind:'products',products}),image:async()=>'a'.repeat(330000),
    supplier:async()=>{calls++;return {kind:'unknown',issue:'missing row'};}
  });
  assert.equal(calls,1);
  assert.equal(data.products.filter(p=>p.imageBase64).length,18);
  assert.deepEqual(data.capture.issues.map(x=>[x.asin,x.message]),products.map(p=>[p.asin,'missing row']));
});

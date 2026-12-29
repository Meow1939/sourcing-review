'use strict';
const $=id=>document.getElementById(id);
const sellerPatterns=['https://www.sellersprite.com/*','https://cn.sellersprite.com/*','https://sellersprite.com/*'];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let session='',cancelled=false,running=false,snapshot=null,waiting=null;
const state=(title,note)=>{$('state').textContent=title;$('message').textContent=note;};
function refresh(){
  return chrome.tabs.query({url:sellerPatterns,currentWindow:true}).then(tabs=>{
    const list=$('seller'),before=list.value;
    list.replaceChildren(...tabs.map(t=>new Option(t.title||'卖家精灵',String(t.id))));
    if(tabs.some(t=>String(t.id)===before))list.value=before;
    else if(!tabs.length)list.append(new Option('请先打开选品页',''));
  });
}
async function local(route,body,pin){
  const data=JSON.stringify(body);
  if(new TextEncoder().encode(data).length>8*1024*1024)throw new RangeError('快照超过 8 MiB');
  const response=await fetch('http://127.0.0.1:17654/'+route,{
    method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(124000),
    headers:{'content-type':'application/json','x-sourcing-session':pin},body:data
  });
  if(!response.ok)throw Error('本机连接失败，请检查配对码、有效时间和任务状态');
  return response.json();
}
const numeric=['limit','pages','offersPerProduct'],switches=['images','traffic','suppliers'];
$('pair').onclick=async()=>{
  const pin=$('pin').value.trim();
  if(!/^\d{16}$/.test(pin)){$('pairNote').textContent='请输入本机给出的 16 位配对码';return;}
  try{
    $('pair').disabled=true;$('start').disabled=true;$('send').hidden=true;
    session='';$('connection').textContent='本地快照模式';
    const {options}=await local('connect',{},pin);
    const config=Harvest.validate(options);
    for(const k of numeric)$(k).value=config[k];
    for(const k of switches)$(k).checked=config[k];
    $('supplierKeyword').value=config.supplierKeyword;
    $('queries').value=Object.entries(config.queries).map(([k,v])=>k+' '+v).join('\n');
    session=pin;$('pin').value='';$('connection').textContent='已连接本机 · 一次有效';
    $('pairNote').textContent=snapshot?'可发送上一次采集的 '+snapshot.products.length+' 款，或开始新一批。开始新一批会清空当前结果。':'确认下方参数。采集结束后将发送快照到本机生成 Excel。';
    $('send').hidden=!snapshot;
  }catch{$('pairNote').textContent='无法连接。请确认本机任务在等待、配对码正确且未过期。';}
  finally{$('pair').disabled=false;$('start').disabled=false;}
};
function options(){
  const out={supplierKeyword:$('supplierKeyword').value.trim(),queries:{}};
  for(const k of numeric)out[k]=Number($(k).value);
  for(const k of switches)out[k]=$(k).checked;
  for(const line of $('queries').value.split(/\r?\n/)){
    if(!line.trim())continue;
    const parts=line.trim().match(/^([a-zA-Z0-9]{10})\s+(.+)$/);
    if(!parts||out.queries[parts[1].toUpperCase()])throw Error('请按“ASIN 检索词”格式逐行填写，不能重复');
    out.queries[parts[1].toUpperCase()]=parts[2].trim();
  }
  return Harvest.validate(out);
}
function clearBatch(){
  snapshot=null;
  $('save').disabled=true;$('send').hidden=true;$('empty').hidden=false;
  $('parts').hidden=true;
  for(const id of ['parts','rows','notes'])$(id).replaceChildren();
  for(const id of ['total','reject','offers','issues'])$(id).textContent='0';
}
function render(data,note){
  snapshot=data;
  const issues=data.capture.issues;
  $('total').textContent=data.products.length;
  $('offers').textContent=Object.values(data.offers).reduce((n,v)=>n+v.length,0);
  $('issues').textContent=issues.length;
  $('empty').hidden=data.products.length>0;
  let rejected=0;
  $('rows').replaceChildren(...data.products.map(p=>{
    const verdict=SelectionRules.screen(p);
    const fail=verdict.reasons.length>0;
    if(fail)rejected++;
    const tr=document.createElement('tr');
    const cell=()=>tr.appendChild(document.createElement('td'));
    const info=cell(),asin=document.createElement('small');
    asin.textContent=p.asin;info.append(asin,document.createTextNode(p.name||'未取得名称'));
    cell().textContent=p.price==null?'—':'$'+p.price;
    cell().textContent=fail?verdict.reasons[0]:verdict.missing.length?'待补证':'待核算';
    cell().textContent=data.offers[p.asin]?.length??'—';
    return tr;
  }));
  $('reject').textContent=rejected;
  $('notes').replaceChildren(...issues.slice(-12).map(i=>{
    const line=document.createElement('div');line.textContent=[i.asin,i.stage,i.message].filter(Boolean).join(' · ');return line;
  }));
  $('parts').hidden=true;$('parts').replaceChildren();
  $('save').disabled=false;state(note,'所有报价均为候选数据。请在签发采购结论前确认同款。');
}
function promptRetry(tabId,note){
  if(cancelled)return Promise.resolve(false);
  state('已暂停',note+'。请查看原页，在网页完成登录、验证或等待结果后返回本页。');
  $('paused').hidden=false;
  $('focus').onclick=()=>chrome.tabs.update(tabId,{active:true}).catch(()=>state('标签页已关闭','请跳过或停止本批任务'));
  return new Promise(resolve=>{
    waiting=retry=>{waiting=null;$('paused').hidden=true;resolve(retry);};
  });
}
$('resume').onclick=()=>waiting?.(true);
$('skip').onclick=()=>waiting?.(false);
$('stop').onclick=()=>{cancelled=true;waiting?.(false);state('正在停止','保留已取得的结果');};
async function execute(tabId,func,args=[]){
  const [frame]=await chrome.scripting.executeScript({target:{tabId},func,args});
  return frame.result;
}
async function scan(tabId,seller,intent){
  await chrome.scripting.executeScript({target:{tabId},files:[seller?'seller.js':'supplier.js']});
  return execute(tabId,(isSeller,mode)=>(isSeller?globalThis.SellerPage:globalThis.SupplierPage).read(document,location,mode),[seller,intent||'']);
}
const fingerprint=page=>(page?.products||[]).map(p=>p.asin).join(',');
async function waitPage(tabId,wanted,previous){
  let issue='未找到对应列表，页面可能仍在加载';
  do{
    let stable='',matches=0;
    for(let i=0;!cancelled&&i<10;i++){
      await pause(550+i*100);
      if(cancelled)break;
      try{
        const tab=await chrome.tabs.get(tabId);
        if(tab.status!=='complete'){matches=0;continue;}
        if(!tab.url){issue='已跳转到未授权站点或登录页';break;}
        const expected=wanted==='products'?sellerPatterns.map(u=>new URL(u).hostname):[wanted==='search'?'s.1688.com':'detail.1688.com'];
        if(!expected.includes(new URL(tab.url).hostname)){issue='请在原页恢复到对应结果页';break;}
        const page=await scan(tabId,wanted==='products');
        if(page.issue)issue=page.issue;
        if(page.kind==='blocked')break;
        const rows=wanted==='products'?page.products:page.offers;
        if(page.kind!==wanted||!rows?.length||page.issue){matches=0;continue;}
        if(wanted==='products'&&previous===fingerprint(page)){issue='翻页后未发现新商品';matches=0;continue;}
        // Lazy title, price, image and SKU fields can arrive after identifiers.
        const key=JSON.stringify(rows);
        matches=stable===key?matches+1:1;
        stable=key;
        if(matches>=3)return page;
      }catch{issue='无法读取页面，请检查站点权限和页面状态';matches=0;}
    }
  }while(!cancelled&&await promptRetry(tabId,issue));
  return {kind:'unknown',issue};
}
function nextVisiblePage(){
  const btn=[...document.querySelectorAll('button.btn-next, .pagination button, .el-pagination button, [class*="pagination"] [role="button"], [aria-label*="agination"] button')].find(b=>{
    const label=(b.getAttribute('aria-label')||b.getAttribute('title')||b.innerText||'').trim();
    return (b.matches('.el-pagination .btn-next')||/^(下一页|next(?: page)?|go to next page)$/i.test(label))&&
      b.getClientRects().length>0&&getComputedStyle(b).visibility==='visible'&&!b.disabled&&b.getAttribute('aria-disabled')!=='true';
  });
  if(btn){btn.click();return true;}
  return false;
}
async function photo(url){
  const u=new URL(url);
  if(u.protocol!=='https:'||u.username||u.password||u.port||!['m.media-amazon.com','images-na.ssl-images-amazon.com'].includes(u.hostname))return;
  const res=await fetch(u,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!res.ok||!/^image\/(?:png|jpeg|webp)/i.test(res.headers.get('content-type')||''))return;
  const reader=res.body.getReader(),chunks=[];let size=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    if((size+=value.byteLength)>3000000){await reader.cancel();return;}
    chunks.push(value);
  }
  const img=await createImageBitmap(new Blob(chunks));
  try{
    const scale=Math.min(260/img.width,260/img.height,1);
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',0.88).split(',')[1];
  }finally{img.close();}
}
async function supplier(url,wanted){
  // Reuse a single matching open offer (including an already expanded SKU table).
  if(wanted==='detail'){
    const path=new URL(url).pathname;
    const open=await chrome.tabs.query({url:'https://detail.1688.com/offer/*',currentWindow:true});
    const same=open.filter(t=>t.url&&new URL(t.url).pathname===path);
    if(same.length===1)return waitPage(same[0].id,wanted);
  }
  await pause(1100);
  if(cancelled)return;
  const tab=await chrome.tabs.create({url,active:false});
  const page=await waitPage(tab.id,wanted);
  // Never close a user's existing tab, a verification page or a tab the user navigated away from.
  const current=await chrome.tabs.get(tab.id).catch(()=>null);
  if(!cancelled&&page.kind===wanted&&!page.issue&&current&&!current.active&&current.url===url)
    await chrome.tabs.remove(tab.id).catch(()=>{});
  return page;
}
async function submit(){
  if(!snapshot||!session)return;
  $('send').hidden=true;
  state('正在生成 Excel','快照只发送到本机。');
  try{
    const reply=await local('submit',snapshot,session);
    if(!reply.ok){
      if(reply.state==='pipeline_failed')state('复核失败，快照已保存','请在本机任务中查看 JSON 路径，检查输入后离线复核。');
      else if(reply.state==='excel_failed')state('Excel 导出失败，快照已保存','请在本机任务中查看 JSON 路径，检查 Python 和 Excel 依赖后离线导出。');
      else if(reply.state==='snapshot_failed')state('本机未能写入快照','请立即下载快照，并检查本机输出目录的写入权限与剩余空间。');
      else throw Error('提交失败');
    }else state('已生成本地报告','共 '+reply.summary.total+' 款。请在启动任务的命令行或 Agent 查看文件路径。');
  }catch(error){
    if(error instanceof RangeError){
      showDownloads();
      $('pairNote').textContent='本次未提交，本机任务仍可在有效期内接收较小的新批次。';
      return;
    }
    state('本机接收失败','请下载快照保留结果。可另启一次本机任务，配对后选择“发送到本机”。');
  }
  session='';$('connection').textContent='本地快照模式';$('pairNote').textContent='再次生成 Excel 需新的配对码。';
}
$('send').onclick=async()=>{if(!running){$('start').disabled=$('pair').disabled=true;try{await submit();}finally{$('start').disabled=$('pair').disabled=false;}}};
$('start').onclick=async()=>{
  if(running)return;
  try{
    clearBatch();
    const tabId=Number($('seller').value),opts=options();
    if(!tabId)throw Error('先打开卖家精灵美国站选品结果页，然后刷新列表');
    running=true;cancelled=false;
    $('start').disabled=$('config').disabled=$('pair').disabled=true;$('stop').disabled=false;$('send').hidden=true;
    state('正在读取卖家精灵','首次读取需要等页面加载稳定。');
    let previous;
    const data=await Harvest.collect(opts,{
      stop:()=>cancelled,progress:render,image:photo,supplier,
      seller:async n=>{
        if(n>1&&!await execute(tabId,nextVisiblePage))return {kind:'unknown',issue:'没有可用的下一页按钮'};
        const result=await waitPage(tabId,'products',previous);
        previous=fingerprint(result);return result;
      },
      traffic:async()=>{
        const pages=[];
        for(const tab of await chrome.tabs.query({url:sellerPatterns,currentWindow:true})){
          if(tab.id===tabId||cancelled)continue;
          if(!/反查|流量|reverse asin|traffic/i.test(tab.title||''))continue;
          try{pages.push(await scan(tab.id,true,'traffic'));}catch{ /* missing evidence stays missing */ }
        }
        return pages;
      }
    });
    render(data,cancelled?'已停止并保留':'采集完成');
    if(session&&!cancelled)await submit();
    else $('send').hidden=!session;
  }catch(error){$('send').hidden=!(snapshot&&session);state('本次任务未完成',error.message||'请检查标签页。');}
  finally{running=false;$('start').disabled=$('config').disabled=$('pair').disabled=false;$('stop').disabled=true;}
};
function download(data,name){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
  a.download=name+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}
function showDownloads(){
  if(!snapshot)return;
  const base='sourcing-web-'+Date.now();
  let parts;
  try{parts=SourcingTransfer.splitSnapshot(snapshot);}
  catch(error){
    state('单款无法拆分',error.message+'。已请求保存原始备份，需减小数据后才能复核。');
    return download(snapshot,base+'-oversize');
  }
  if(parts.length===1)return download(snapshot,base);
  state('快照超过 8 MiB，已按商品拆分','请分别下载下方 '+parts.length+' 个文件，再逐份离线导出 Excel。每款的主图和货源保存在同一份文件中。');
  $('parts').replaceChildren(...parts.map((part,i)=>{
    const button=document.createElement('button');
    button.textContent='下载第 '+(i+1)+' 份 · '+part.products.length+' 款';
    button.onclick=()=>download(part,base+'-'+(i+1)+'-of-'+parts.length);
    return button;
  }));
  $('parts').hidden=false;
}
$('save').onclick=showDownloads;
$('refresh').onclick=refresh;
refresh();

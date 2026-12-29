"use strict";
// UI state stays in memory. Neither paste nor import evaluates code.
const {reviewBatch,parseCSV,toCSV,fields,exampleRows,editRow} = window.ReviewKit;
const $ = id => document.getElementById(id);
const app = document.querySelector(".app");
const clone = value => structuredClone(value);
const icons = {
  plus:"M12 5v14M5 12h14",upload:"M12 17V3m-6 6 6-6 6 6M4 16v4h16v-4",
  download:"M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5",search:"M15.5 15.5 21 21M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0",
  terminal:"M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2m2 4 3 3-3 3m7 0h4",book:"M12 6Q9 3 2 5v14q6-2 10 1 4-3 10-1V5q-7-2-10 1v14",
  panel:"M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M9 3v18",
  right:"M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M15 3v18",
  moon:"M20 14A9 9 0 0 1 10 4a9 9 0 1 0 10 10",folder:"M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z",
  undo:"M9 4 4 9l5 5M4 9h10a5 5 0 1 1 0 10H7",box:"m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M8 5l8 5",
  truck:"M2 17V5h13v12h-5M15 9h4l3 5v3h-1M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0m12 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  chart:"M3 3v17h18M7 14l4-5 4 3 6-8",settings:"M4 7h8m4 0h4m-16 10h4m4 0h8M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M12 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  link:"M9 15l6-6m-5-1 3-3a4.24 4.24 0 0 1 6 6l-3 3m-2 2-3 3a4.24 4.24 0 0 1-6-6l3-3",
  arrow:"M4 12h16m-7-7 7 7-7 7",up:"M12 20V4M5 11l7-7 7 7",copy:"M9 9h12v12H9zm6-4V3H3v12h2",x:"M6 6l12 12M18 6 6 18"
};
function icon(key) {
  const ns="http://www.w3.org/2000/svg", svg=document.createElementNS(ns,"svg");
  for(const [name,v] of Object.entries({viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":"1.7","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true"}))svg.setAttribute(name,v);
  const p=document.createElementNS(ns,"path");p.setAttribute("d",icons[key]);svg.append(p);
  return svg;
}
document.querySelectorAll("[data-icon]").forEach(e=>e.prepend(icon(e.dataset.icon)));
const text=(id,value)=>$(id).textContent=value;
function el(tag,cls="",value=""){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  node.textContent=value;
  return node;
}
function button(label,fn,cls="option"){
  const b=el("button",cls,label);
  b.addEventListener("click",fn);
  return b;
}
const labels={pass:"已达标",pending:"待补证",reject:"未达标",replace:"换货源",error:"需修正"};
const fmt=(v,d=2)=>v==null?"待核":v.toLocaleString("zh-CN",{minimumFractionDigits:d,maximumFractionDigits:d});
const cny=v=>v==null?"待核":"¥"+fmt(v);
const pct=v=>v==null?"待核":fmt(v,Math.abs(v*100-Math.round(v*100))>1e-8?5:2)+"%";
const valueOrDash=v=>v==null||v===""?"—":v;
const maxBytes=8*1024*1024;
const narrow=matchMedia("(max-width:960px)"),compact=matchMedia("(max-width:780px)");
const map={
  offer:["price","fx","quote","pack","units","moq"],
  fees:["commission","lowFee","highFee","other","length","width","height","weight"],
  rules:["seaRate","divisor","target","adBudget","adLimit"],
  peaks:["p0","p1","p2","p3","p4"],
  meta:["id","asin","source"]
};
let rows=clone(exampleRows),current=0,batch="示例批次",report=null,issue="",undo=null;
let jsonMode=false,toastTimeout,serial=0;
const modal=$("modal"), body=$("dialogBody");
const row=()=>rows[current];
const selected=()=>report?.results[current];
const title=i=>String(rows[i].name||rows[i].asin||rows[i].id||"未命名商品");
function notify(msg){
  text("toast",msg);$("toast").hidden=false;clearTimeout(toastTimeout);
  toastTimeout=setTimeout(()=>$("toast").hidden=true,3600);
}
function showModal(label){
  text("dialogTitle",label);
  body.replaceChildren();
  if(!modal.open)modal.showModal();
}
function closeModal(){if(modal.open)modal.close()}
function safeDo(fn){
  try{return fn()}catch(e){notify(e.message)}
}
function snapshot(){
  undo={rows:clone(rows),current,batch};
  $("undo").disabled=false;
}
function layout(){
  $("shade").hidden=!narrow.matches||app.classList.contains("noSidebar");
  $("toggleRight").setAttribute("aria-expanded",String(!app.classList.contains("noInspector")));
}
function adapt(){
  app.classList.toggle("noSidebar",narrow.matches);
  app.classList.toggle("noInspector",compact.matches);
  layout();
}
narrow.addEventListener("change",adapt);compact.addEventListener("change",adapt);
function theme(dark){
  document.documentElement.dataset.theme=dark?"dark":"light";
  text("themeLabel",dark?"切换浅色外观":"切换深色外观");
}
function updated(key,value){
  if(key.startsWith("p")&&/^p\d$/.test(key)){
    if(!Array.isArray(row().peaks)) row().peaks=[];
    row().peaks[+key[1]]=value;
  }else{
    const prev=row(),next=editRow(prev,key,value);
    rows[current]=next;
    if(next.match==="unknown"&&prev.match!==next.match)$("match").value="unknown";
    if(key==="asin"&&prev.peaks!==next.peaks){
      for(const id of map.peaks)$(id).value="";
      if(prev.peaks?.length||prev.match==="verified"||prev.match==="mismatch")
        notify("子 ASIN 已变更，已清空周峰并重置同款状态。请重新核对报价和费用。");
    }else if(["pack","units"].includes(key)&&prev.match&&prev.match!==next.match){
      notify("件数已变更，请重新确认同款及装箱内容。");
    }
  }
  calculate(false);
}
function bind(input,key){
  let start=null;
  input.addEventListener("blur",()=>{start=null});
  input.addEventListener("input",()=>{
    if(start!==current){snapshot();start=current}
    updated(key,input.value);
  });
}
for(const [group,keys] of Object.entries(map)){
  keys.forEach((key,i)=>{
    const {label,unit}=fields[key]||{label:"第 "+(i+1)+" 词",unit:""};
    const item=el("label","",label), holder=el("div"), input=el("input");
    input.id=key;input.autocomplete="off";input.placeholder=group==="meta"?"选填":"待核";
    if(group!=="meta"){input.inputMode="decimal";input.maxLength=48}
    item.htmlFor=key;bind(input,key);
    holder.append(input,el("span","",unit));item.append(holder);$(group).append(item);
  });
}
bind($("name"),"name");
$("match").addEventListener("change",e=>{snapshot();updated("match",e.target.value)});
function dot(status){
  const x=el("i","stateDot "+status);x.title=labels[status];x.setAttribute("aria-label",labels[status]);return x;
}
function sidebar(){
  const prev=$("items").scrollTop;
  text("batchName",batch);text("crumb",batch);text("batchCount",rows.length);
  $("items").replaceChildren(...rows.map((x,i)=>{
    const status=report?.results[i].status||"error";
    const b=button("",()=>openRow(i),i===current?"chosen":"");
    b.setAttribute("aria-current",String(i===current));
    b.title=title(i)+" · "+labels[status];
    b.append(dot(status),el("span","label",title(i)),el("small","",String(i+1).padStart(2,"0")));
    return b;
  }));
  $("items").scrollTop=prev;
}
function openRow(i,resetScroll=true){
  current=i;
  const x=row();
  for(const key of [...Object.values(map).flat(),"name"])$(key).value=/^p\d$/.test(key)?x.peaks?.[+key[1]]??"":x[key]??"";
  $("match").value=x.match||"unknown";
  if(narrow.matches)app.classList.add("noSidebar");
  if(compact.matches)app.classList.add("noInspector");
  layout();closeModal();calculate(true);
  if(resetScroll)$("canvas").scrollTop=0;
  $("items").querySelector(".chosen")?.scrollIntoView({block:"nearest"});
}
function calculate(force){
  const old=selected()?.status,oldError=issue;
  try{report=reviewBatch(rows);issue=""}catch(e){report=null;issue=e.message}
  const r=selected(),x=row(),status=r?.status||"error";
  if(force||old!==r?.status||issue!==oldError)sidebar();
  else {
    const item=$("items").querySelector(".chosen");
    if(item){item.querySelector(".label").textContent=title(current);item.title=title(current)+" · "+labels[status]}
  }
  text("location",title(current));text("rowID",r?.id||x.id||"ROW-"+(current+1));
  $("badge").className="pill "+status;$("badge").replaceChildren(dot(status),labels[status]);
  text("lead",issue||r.reasons.join(" · "));
  $("lead").classList.toggle("error",Boolean(issue));
  text("next",r?.nextAction||"请修正输入，修正前不显示或导出本批结果。");
  text("packBrief",r?.reference==null?"未折算":"每套 "+cny(r.reference));
  text("packNote",r?.reference==null?"核对同款及装箱清单后，才能计入采购成本。":
    x.units+" 件 ÷ "+x.pack+" 件/包 × "+cny(+x.quote)+" = "+cny(r.reference)+"　·　起订货款 "+cny(r.order));
  text("feeBrief","海运 "+cny(r?.sea));
  text("freight","体积重 "+fmt(r?.volumeKg,3)+" kg　/　计费重 "+fmt(r?.billKg,3)+" kg");
  text("adBrief",(r?.peakCount??0)+" / 5　"+pct(r?.adRatio));
  text("adNote","已核 "+(r?.peakCount??0)+" 词　·　峰值合计 "+(r?.peakCount?"$"+fmt(r.peakSum):"待核")+"　·　占比 "+pct(r?.adRatio));
  text("ruleBrief","净利 ≥ "+valueOrDash(x.target)+"%");text("srcBrief",x.asin||"记录来源");
  text("raw",r?JSON.stringify(r,null,2):issue);
  const box=$("details");box.replaceChildren();
  if(!r){box.append(el("div","error",issue));return}
  function group(label){
    const g=el("div","resultGroup");g.append(el("h3","",label));box.append(g);return g;
  }
  function line(node,title,value,css=""){
    const l=el("div","dataRow",title);l.append(el("b",css,value));node.append(l);
  }
  const top=group(x.other==null||String(x.other).trim()===""?"每套采购上限 · 未扣入库等费用":"每套采购上限");
  top.append(el("div","amount",cny(r.cap)));
  const delta=r.headroom;
  line(top,"参考货值",cny(r.reference));
  const diff=delta==null?"待核":delta!==0&&Math.abs(delta)<0.01?"< ¥0.01":cny(Math.abs(delta));
  line(top,delta<0?"参考货值超出":"剩余采购空间",diff,delta<0?"warn":"");
  if(delta!=null&&delta!==0&&Math.abs(delta)<0.01)top.append(el("p","","采购上限向下取至分，差额和判定使用未舍入值。"));
  line(top,"已核采购成本",cny(r.cost));
  const profit=group("利润测算");
  line(profit,"1–9 月广告前净利率",pct(r.lowMargin));
  line(profit,"10–12 月广告前净利率",pct(r.highMargin));
  line(profit,"广告后净利率",pct(r.netMargin));
  line(profit,"广告后利润 / 套",cny(r.profit),r.profit==null?"":r.profit<0?"warn":"positive");
  profit.append(el("p","","使用费用较高的季节，广告预算为售价的 "+valueOrDash(x.adBudget)+"%。"));
  const ad=group("五词广告压力");
  line(ad,"有效周峰",r.peakCount+" / 5");
  line(ad,"广告花费占比",pct(r.adRatio),r.adRatio!=null&&x.adLimit!==""&&r.adRatio>+x.adLimit?"warn":"");
  line(ad,"筛选上限",valueOrDash(x.adLimit)+"%");
  const stats=group("本批概览");
  for(const key of ["pass","pending","replace","reject"])line(stats,labels[key],String(report.summary[key]));
  stats.append(el("p","","仅复核成本、费用与广告压力。商品与货源信息由使用者确认。"));
}

function ensureResult(){if(!report)throw Error(issue||"当前数据有误，请先修正")}
async function copyString(str,b){
  try{
    await navigator.clipboard.writeText(str);
    if(modal.open&&b){b.title="已复制";b.textContent="已复制"}else notify("已复制到剪贴板");
  }catch{
    showModal("请手动复制");
    const area=el("textarea");area.readOnly=true;area.value=str;body.append(area);area.select();
  }
}
function download(name,content,mime){
  const url=URL.createObjectURL(new Blob([content],{type:mime+";charset=utf-8"}));
  const a=el("a");a.download=name;a.href=url;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),3000);
  closeModal();
}
function option(label,detail,fn){
  const b=button("",fn);
  b.append(el("span","",label),el("small","",detail));body.append(b);
}
function exportDialog(){
  ensureResult();
  showModal("导出本批 · "+rows.length+" 条");
  const tag="review-"+new Date().toISOString().slice(0,19).replaceAll(":","-");
  option("保存输入快照","JSON · 可重新导入",()=>download(tag+"-input.json",JSON.stringify({rows},null,2),"application/json"));
  option("导出复核结果","CSV · Excel 可读",()=>download(tag+"-report.csv",toCSV(report),"text/csv"));
  option("导出结构化报告","JSON · 供 Agent 读取",()=>download(tag+"-report.json",JSON.stringify(report,null,2),"application/json"));
  option("复制本条输入","JSON · 供 Agent 复算",()=>copyString(JSON.stringify({rows:[row()]},null,2)));
  body.append(el("p","","输入快照用于下次重算。结果报告仅供查看，不能作为原始输入。"));
}
function parseText(raw){
  if(new TextEncoder().encode(raw).length>maxBytes)throw Error("单次输入上限 8 MiB");
  const value=raw.trimStart();
  if(!value)throw Error("文件或输入为空");
  if(!/^[\[{]/.test(value))return parseCSV(raw);
  const obj=JSON.parse(value);
  if(Array.isArray(obj))return obj;
  if(obj&&Object.hasOwn(obj,"rows")){
    if(Object.keys(obj).length!==1)throw Error("批量 JSON 顶层仅允许 rows");
    return obj.rows;
  }
  return [obj];
}
function merge(newRows,name){
  reviewBatch(newRows);
  snapshot();
  rows=newRows;batch=name;openRow(0);notify("已载入 "+rows.length+" 条记录，可撤销");
}
function importDialog(){
  showModal("导入复核数据");
  body.append(el("p","","选择本地 CSV、JSON，或粘贴标准输入。导入后会切换到新批次，当前修改请先导出。单批最多 1,000 款，文件不超过 8 MiB。"));
  const area=el("textarea"),error=el("div","error");
  area.placeholder='{"rows":[{"name":"挂钩","price":25,"match":"unknown"}]}';
  const buttons=el("div","dialogActions");
  buttons.append(button("选择文件",()=>$("file").click(),"primary"),button("导入粘贴内容",()=>{
    try{merge(parseText(area.value),"粘贴批次")}catch(e){error.textContent=e.message}
  },""),button("下载 CSV 模板",()=>{
    const keys=Object.keys(fields).filter(k=>k!=="peaks");
    const csv=[keys.concat([1,2,3,4,5].map(i=>"peak"+i)), ...exampleRows.map(x=>keys.map(k=>x[k]).concat(x.peaks))];
    download("sourcing-sample.csv","\ufeff"+csv.map(r=>r.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(",")).join("\r\n"),"text/csv");
  },""));
  error.id="importError";body.append(area,buttons,error);
}
$("file").addEventListener("change",async e=>{
  const file=e.target.files[0];if(!file)return;
  e.target.value="";
  try{
    if(file.size>maxBytes)throw Error("文件超过 8 MiB");
    const raw=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
    merge(parseText(raw),file.name);
  }catch(err){if($("importError"))text("importError",err.message);else notify(err.message)}
});
function searchDialog(showAll){
  showModal(showAll?"本批复核概览":"搜索商品");
  const s=el("input"),choices=el("div","dialogActions"),list=el("div","searchList");
  s.placeholder="商品名称、ASIN 或行标识";s.autocomplete="off";
  let filter="all";
  function update(){
    list.replaceChildren();choices.replaceChildren();
    for(const [key,word] of Object.entries({all:"全部",pass:"已达标",pending:"待补证",replace:"换货源",reject:"未达标"})){
      const count=key==="all"?rows.length:report?.summary[key]??0;
      choices.append(button(word+" "+count,()=>{filter=key;update()},filter===key?"chosen":""));
    }
    rows.forEach((x,i)=>{
      const r=report?.results[i],status=r?.status||"error";
      if(filter!=="all"&&filter!==status)return;
      if(![x.asin,r?.id,x.name,title(i)].join(" ").toLowerCase().includes(s.value.trim().toLowerCase()))return;
      const b=button("",()=>openRow(i));
      b.append(dot(status),el("span","",title(i)),el("small","",labels[status]+"　"+cny(r?.cap)));list.append(b);
    });
    if(!list.childElementCount)list.append(el("p","","没有匹配结果"));
  }
  s.addEventListener("input",update);
  s.addEventListener("keydown",e=>{if(e.key==="Enter")list.querySelector("button")?.click()});
  body.append(s,choices,el("p","","右侧金额为每套采购上限。选中一行继续核对。"),list);update();s.focus();
}
function snippet(caption,code){
  const box=el("div","snippet"),b=button("",()=>copyString(code,b),"icon");
  b.title="复制命令";b.append(icon("copy"));
  box.append(el("pre","",code),b);body.append(el("h3","",caption),box);
}
function collectionDialog(){
  showModal("网页采集 · 使用已登录浏览器");
  body.append(el("p","","在 Chrome 或 Edge 扩展管理中加载完整项目的 browser 目录。打开卖家精灵美国站选品结果，保持 1688 在同一浏览器登录。无需接口密钥。"));
  snippet("在项目根目录开启一次本机接收","node bin/cli.cjs browser examples/browser.json");
  body.append(el("p","","把终端的 16 位配对码填入扩展，选择结果页，确认关键词后点击开始。完成后会自动保存 JSON 和 Excel。本页不读取账号或登录信息。"));
  snippet("Agent · 使用网页采集","调用 browser_start，使用参数 "+JSON.stringify({limit:3,pages:1,offersPerProduct:1,images:true,traffic:true})+"，给我本机配对码。采集完成后用 browser_status 检查结果和 Excel 路径。仅使用浏览器模式，不调用付费接口。");
  snippet("也可以直接下载网页快照后复核","node bin/cli.cjs pipeline snapshot.json --excel sourcing.xlsx --brief");
  body.append(el("p","","把 snapshot.json 换成下载的文件路径。需要 Python、openpyxl 和 Pillow。"));
  option("其他方式 · 官方 API","需要另外授权，可能消耗额度",apiDialog);
}
function apiDialog(){
  showModal("官方 API · 生成采集任务");
  body.append(el("p","","网页只生成任务，密钥由本机管理。使用完整项目中的 CLI 或 MCP 执行，联网会消耗平台额度。"));
  const form=el("div","queryForm");
  function field(label,initial,limit){
    const wrap=el("label","",label),input=el("input");
    if(limit){input.type="number";input.min="1";input.max=String(limit);input.step="1"}
    else input.maxLength=200;
    input.value=initial;wrap.append(input);form.append(wrap);return input;
  }
  const keyword=field("美国站标题关键词","shelf bracket");
  const supplier=field("1688 检索词","层板支架");
  const count=field("候选上限","5",100),max=field("每次搜索商品数","2",10);
  body.append(form);
  function check(label){
    const wrap=el("label","liveCheck"),input=el("input");
    input.type="checkbox";wrap.append(input,document.createTextNode(label));body.append(wrap);
    return input;
  }
  const traffic=check("逐款反查流量词"),images=check("下载允许来源的主图并嵌入 Excel");
  const hint=el("p"),pre=el("pre","taskPreview"),buttons=el("div","dialogActions");
  const copy=button("复制 MCP 参数",()=>copyString(JSON.stringify({...job,exportExcel:true,brief:true},null,2),copy),"primary");
  const save=button("下载 job.json",()=>download("job.json",JSON.stringify(job,null,2),"application/json"),"");
  let job;
  function update(){
    const n=Number(count.value),m=Number(max.value);
    job={mode:"live",keyword:keyword.value.trim(),supplierKeyword:supplier.value.trim(),
      limit:n,offersPerProduct:m,traffic:traffic.checked,images:images.checked};
    const valid=job.keyword&&job.supplierKeyword&&count.validity.valid&&max.validity.valid&&n>=1&&m>=1;
    copy.disabled=save.disabled=!valid;
    copy.textContent="复制 MCP 参数";
    hint.textContent=valid?"卖家精灵最多 "+(1+(job.traffic?n:0))+" 次工具调用。共用一个 1688 关键词，最多 "+(1+m)+" 次商品请求。实际额度由平台决定。":"请输入两组关键词及范围内的正整数。";
    pre.textContent=valid?JSON.stringify(job,null,2):"";
  }
  for(const input of [keyword,supplier,count,max,traffic,images])input.addEventListener("input",update);
  buttons.append(copy,save);body.append(hint,pre,buttons);
  snippet("完整项目 · 在任务文件所在目录运行","node bin/cli.cjs pipeline job.json --snapshot evidence.json --excel sourcing.xlsx --brief");
  body.append(el("p","","将复制的参数交给 run_sourcing。使用命令行时把 job.json 放在项目根目录，输出文件请使用新名称。"));
  update();
}
function agentDialog(){
  showModal("接入 Agent");
  body.append(el("p","","网页采集使用当前浏览器登录，无需接口密钥。请使用 Node.js 22 或更新版本，注册 MCP 时使用 bin/cli.cjs 的绝对路径。"));
  const local=/^file:/.test(location.protocol)&&!document.documentElement.dataset.standalone;
  const path=local?decodeURIComponent(new URL("bin/cli.cjs",location.href).pathname).replace(/^\/([a-z]:\/)/i,"$1"):"/path/to/sourcing-review/bin/cli.cjs";
  if(!local)body.append(el("p","","单文件版只包含网页功能。请下载完整源码，并将下方占位路径替换为实际路径。"));
  option("浏览器采集","配对与 Excel 导出",collectionDialog);
  snippet("检查配置 · 仅检查本机","node bin/cli.cjs doctor");
  snippet("离线试跑 · 需要 Python、openpyxl、Pillow","node bin/cli.cjs pipeline demo --excel sample.xlsx --brief");
  snippet("Agent · 离线测试","调用 run_sourcing，使用参数 "+JSON.stringify({mode:"demo",exportExcel:true,brief:true})+"，回报状态数量及文件路径。");
  snippet("Codex · MCP 注册",'codex mcp add sourcing-review -- node "'+path+'" mcp');
  snippet("Claude Code · MCP 注册",'claude mcp add --transport stdio sourcing-review -- node "'+path+'" mcp');
  snippet("交给 Agent 的指令","调用 sourcing-review 的 review_batch 工具复核附件。按 status 分组，列出采购上限、missing 和 nextAction。原始数据缺失就留空，不能猜测同款。");
  body.append(el("p","","MCP 工具直接接收 {rows:[…]}。把真实业务数据发给外部模型前，请核实该客户端的数据处理设置。"));
  option("复制本条工具参数","JSON",()=>copyString(JSON.stringify({rows:[row()]},null,2)));
}
function help(){
  showModal("使用指南");
  for(const [a,b] of [
    ["从示例开始","打开层板支架，把供方每包报价从 15 改到 15.01。每套多花 0.02 元，较低季净利率将低于 35%。"],
    ["手工录入与批量导入","用新建复核建立空白批次，或导入标准 CSV、JSON。未知数值留空，费用已知为零才填 0。阈值 35% 填 35。"],
    ["价格与证据","按可拆分的同款计算。参考货值 = 美国每套件数 ÷ 每包件数 × 每包报价。起订货款另列，未核同款不出利润。"],
    ["键盘操作","Ctrl / ⌘ K 搜索商品，/ 打开命令菜单，Esc 关闭。用 Alt + ↑ 或 ↓ 切换商品。底部仅接受内置命令及标准数据。"],
    ["本地保存","退出会清空修改。用导出中的输入快照保存进度。仅保留一步撤销。示例数据均为虚构。"]]){
    body.append(el("h3","",a),el("p","",b));
  }
}
function newReview(){
  showModal("新建复核");
  body.append(el("p","","保留默认海运和筛选参数，报价及证据请按实际填写。切换批次前请保存正在编辑的数据。"));
  function create(append){
    const ids=new Set(rows.map(x=>String(x.id??"").trim().toUpperCase()));
    let id;
    do{id="ITEM-"+String(++serial).padStart(3,"0")}while(ids.has(id));
    const x={id,name:"",match:"unknown",divisor:6000,seaRate:10,target:35,adBudget:30,adLimit:35};
    const a=append?[...rows,x]:[x];
    try{reviewBatch(a)}catch(err){body.append(el("p","error",err.message));return}
    snapshot();rows=a;if(!append)batch="新建批次";
    openRow(a.length-1);$("name").focus();
  }
  option("新建空白批次","单品录入",()=>create(false));
  option("向当前批次添加一款","保留其他行",()=>create(true));
}
function setTab(isRaw){
  jsonMode=isRaw;
  $("summaryTab").classList.toggle("active",!jsonMode);
  $("jsonTab").classList.toggle("active",jsonMode);
  $("details").hidden=jsonMode;$("jsonView").hidden=!jsonMode;
  app.classList.remove("noInspector");layout();
}
const actions={
  new:newReview,search:()=>searchDialog(false),batch:()=>searchDialog(true),
  import:importDialog,export:exportDialog,agent:agentDialog,collect:collectionDialog,help,
  theme:()=>theme(document.documentElement.dataset.theme!=="dark"),
  sidebar:()=>{app.classList.toggle("noSidebar");layout()},
  inspector:()=>{app.classList.toggle("noInspector");layout()},
  json:()=>setTab(true),summary:()=>setTab(false),close:closeModal,
  copy:()=>{ensureResult();copyString(JSON.stringify(selected(),null,2))},
  undo:()=>{if(!undo)return;({rows,current,batch}=undo);undo=null;$("undo").disabled=true;openRow(current);notify("已撤销上次修改")},
  demo:()=>merge(clone(exampleRows),"示例批次"),
  run:()=>run($("command").value),
  palette:()=>{$("command").value="/";$("command").focus();suggest()}
};
const commands={batch:"浏览批次及状态",search:"搜索商品",new:"新建复核",import:"导入 JSON 或 CSV",export:"导出本地文件",
  agent:"查看 Codex 与 Claude Code 接入",collect:"生成卖家精灵与 1688 采集任务",json:"查看单品结果",summary:"打开复核结果",copy:"复制结果 JSON",
  theme:"切换外观",undo:"撤销上次修改",demo:"重新载入示例",help:"查看使用指南"};
const command=$("command"),menu=$("suggestions");
let cursor=0,filtered=[];
function suggest(){
  filtered=Object.keys(commands).filter(k=>("/"+k).startsWith(command.value.trim().toLowerCase()));
  menu.hidden=!command.value.startsWith("/")||!filtered.length;
  if(menu.hidden)return;
  menu.replaceChildren(...filtered.map((key,i)=>{
    const b=button("",()=>run("/"+key),i===cursor?"chosen":"");
    b.append(el("code","","/"+key),commands[key]);return b;
  }));
  menu.children[cursor]?.scrollIntoView({block:"nearest"});
}
function run(val){
  const raw=val.trim();
  try{
    if(!raw){actions.palette();return}
    if(raw.startsWith("/")){
      const key=raw.slice(1).toLowerCase();
      if(!Object.hasOwn(commands,key))throw Error("未知命令，输入 / 查看列表");
      actions[key]();
    }else merge(parseText(val),"粘贴批次");
    command.value="";menu.hidden=true;cursor=0;
  }catch(err){notify(err.message)}
}
document.addEventListener("click",e=>{
  const cmd=e.target.closest("[data-cmd]")?.dataset.cmd;
  if(!e.target.closest("#composer"))menu.hidden=true;
  if(cmd&&Object.hasOwn(actions,cmd))safeDo(actions[cmd]);
});
$("shade").onclick=actions.sidebar;
command.oninput=()=>{cursor=0;suggest()};
command.onpaste=e=>{
  const raw=e.clipboardData?.getData("text/plain");
  if(!raw||!/[\r\n]/.test(raw))return;
  e.preventDefault();importDialog();body.querySelector("textarea").value=raw;
};
command.onkeydown=e=>{
  if(e.key==="Enter"&&!e.isComposing){
    e.preventDefault();run(menu.hidden?command.value:"/"+filtered[cursor]);
  }else if(!menu.hidden&&["ArrowDown","ArrowUp"].includes(e.key)){
    e.preventDefault();cursor=(filtered.length+cursor+(e.key==="ArrowDown"?1:-1))%filtered.length;suggest();
  }
};
document.addEventListener("keydown",e=>{
  if(modal.open||e.isComposing)return;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){e.preventDefault();actions.search()}
  else if(e.key==="Escape"){
    menu.hidden=true;if(narrow.matches)app.classList.add("noSidebar");
    if(compact.matches)app.classList.add("noInspector");layout();
  }
  else if(e.key==="/"&&!e.target.closest("input,select,textarea")){e.preventDefault();actions.palette()}
  else if(e.altKey&&["ArrowDown","ArrowUp"].includes(e.key)){
    e.preventDefault();openRow((current+rows.length+(e.key==="ArrowDown"?1:-1))%rows.length);
  }
});
theme(matchMedia("(prefers-color-scheme:dark)").matches);
$("undo").disabled=true;
setTab(false);adapt();openRow(0);

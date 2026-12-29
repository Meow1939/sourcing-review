'use strict';
(function(root, create){
  if(typeof module==='object' && module.exports) module.exports=create(require('./rules.js'));
  else root.Harvest=create(root.SelectionRules);
})(globalThis,function({screen,amount}){
  const asinRE=/^[A-Z0-9]{10}$/;
  const idRE=/^[1-9]\d{0,19}$/;
  const clean=s=>String(s||'').trim().replace(/\s+/g,' ');
  // Search pages use GBK query bytes. Build an inverse table using the local browser codec.
  let gbk;
  function searchURL(raw){
    const term=clean(raw);
    if(!term||term.length>100) throw Error('检索词须为 1–100 字符');
    if(!gbk&&/[^\x00-\x7f]/.test(term)){
      gbk=new Map();
      const dec=new TextDecoder('gb18030');
      for(let i=129;i<=254;i++)for(let j=64;j<=254;j++){
        if(j===127)continue;
        const char=dec.decode(new Uint8Array([i,j]));
        if(char.length===1&&char!=='\uFFFD'&&!gbk.has(char))gbk.set(char,[i,j]);
      }
    }
    let q='';
    for(const c of term) {
      const code=c.charCodeAt(0);
      if(code<128)q+=encodeURIComponent(c);
      else if(gbk.has(c))q+=gbk.get(c).map(b=>'%'+b.toString(16).toUpperCase()).join('');
      else throw Error('检索词中有无法编码的字符，请换用中文或英文关键词');
    }
    return 'https://s.1688.com/selloffer/offer_search.htm?keywords='+q;
  }
  function detailURL(id){
    if(!idRE.test(String(id)))throw Error('商品编号无效');
    return 'https://detail.1688.com/offer/'+id+'.html';
  }
  function validate(opts){
    const out={limit:5,pages:1,offersPerProduct:1,supplierKeyword:'',queries:{},images:true,traffic:false,suppliers:true,...opts};
    for(const [key,max] of [['limit',50],['pages',5],['offersPerProduct',5]]){
      if(!Number.isInteger(out[key])||out[key]<1||out[key]>max)throw Error(key+' 仅允许 1–'+max+' 的整数');
    }
    for(const k of ['images','traffic','suppliers'])if(typeof out[k]!=='boolean')throw Error('任务开关错误');
    if(typeof out.supplierKeyword!=='string'||out.supplierKeyword.length>100)throw Error('供货检索词过长');
    if(!out.queries||typeof out.queries!=='object'||Array.isArray(out.queries)||Object.keys(out.queries).length>50)throw Error('逐款检索词无效');
    for(const [k,v] of Object.entries(out.queries)){
      if(!asinRE.test(k)||typeof v!=='string'||!v.trim()||v.length>100)throw Error('逐款检索词无效');
      if(v.startsWith('#'))detailURL(v.slice(1));
    }
    return out;
  }
  function mergePages(pages,limit) {
    const seen=new Map();
    for(const page of pages){
      if(page?.kind!=='products')continue;
      for(const p of page.products||[]){
        if(seen.size>=limit)break;
        if(!asinRE.test(p.asin)||seen.has(p.asin)) continue;
        seen.set(p.asin,{...p,source:'卖家精灵 · 可见选品结果',checkedAt:new Date().toISOString()});
      }
    }
    return [...seen.values()];
  }
  const trafficValues=['organicWords','paidWords','organicTraffic','paidTraffic','spWords','trafficPeriod'];
  const trafficFields=[...trafficValues,'trafficSource'];
  const trafficView=source=>Object.fromEntries(trafficFields.filter(k=>source[k]!=null).map(k=>[k,source[k]]));
  function applyTraffic(products,pages,issues){
    for(const p of products){
      const hit=pages.filter(t=>t?.kind==='traffic'&&t.asin===p.asin&&t.traffic);
      if(hit.length!==1){
        issues.push({stage:'反查',asin:p.asin,message:hit.length?'多份反查页，未合并':'没有可唯一关联的反查页'});continue;
      }
      const traffic=hit[0].traffic;
      const conflicts=trafficValues.filter(k=>traffic[k]!=null&&p[k]!=null&&p[k]!==traffic[k]);
      if(conflicts.length){
        // Keep both observations intact. A hard failure from either page must
        // still stop sourcing, without forming new ratios across the pages.
        const selection=trafficView(p), reverse=trafficView(traffic);
        p.trafficConflict={selection,reverse};
        const useReverse=!screen(selection).reasons.length&&screen(reverse).reasons.length>0;
        if(useReverse){
          for(const k of trafficFields)delete p[k];
          Object.assign(p,reverse);
        }
        issues.push({stage:'反查',asin:p.asin,message:'选品页与反查页数据冲突（'+conflicts.join('、')+
          '），未混合数值。当前列展示'+(useReverse?'反查页':'选品页')+'，两份原值均在快照中'});
        continue;
      }
      Object.assign(p,trafficView(traffic));
    }
  }
  async function collect(opts,io){
    const options=validate(opts);
    const {limit,pages,suppliers,supplierKeyword,offersPerProduct,queries,images,traffic}=options;
    const issues=[],sourcePages=[],offers={},evidence={},cache=new Map();
    const stopped=()=>Boolean(io.stop?.());
    const warn=(stage,message,asin)=>issues.push({stage,asin,message});
    let products=[];
    for(let pageNo=1;pageNo<=pages&&!stopped();pageNo++){
      let page;
      try{page=await io.seller(pageNo);}
      catch{page={kind:'unknown',issue:'无法读取卖家精灵页面，请检查标签页和权限'};}
      if(page?.kind!=='products'||!page.products?.length){
        if(!products.length)throw Error(page?.issue||'未识别卖家精灵美国站选品结果，请先在原页完成查询');
        warn('卖家精灵',page?.issue||'无下一页');break;
      }
      sourcePages.push(page);
      const before=products.length;
      products=mergePages(sourcePages,limit);
      if(products.length>=limit)break;
      if(before===products.length){warn('卖家精灵','无新增 ASIN，已停止翻页');break;}
    }
    if(!products.length)throw Error('未采到有效子 ASIN');
    if(traffic&&!stopped()){
      try{applyTraffic(products,await io.traffic(),issues);}
      catch{warn('反查','未取得反查页，已保留选品数据');}
    }
    const snapshot={mode:'snapshot',products,offers,evidence,
      capture:{channel:'browser',collectedAt:new Date().toISOString(),issues}};
    io.progress?.(snapshot,'已读取 '+products.length+' 款');
    for(const p of products){
      const {asin}=p;
      if(stopped())break;
      offers[asin]=[];
      if(images&&p.imageUrl){
        try {
          const image=await io.image(p.imageUrl);
          // Bound each thumbnail. The transfer module splits large batches by ASIN.
          if(typeof image==='string'&&image.length&&image.length<=512*1024)p.imageBase64=image;
          else warn('主图','主图无法读取或单张缩略图超过上限',asin);
        }catch{warn('主图','未能取得主图',asin);}
      }
      if(!suppliers||stopped()||screen(p).reasons.length)continue;
      const term=clean(queries[asin]||supplierKeyword||p.keyword||p.name?.slice(0,65));
      if(!term){warn('1688','缺少检索词',asin);continue;}
      io.progress?.(snapshot,'查找 '+asin+' 的候选');
      let hits=[];
      if(cache.has(term)){
        const saved=cache.get(term);
        offers[asin]=saved.rows.map(o=>({...o}));
        for(const message of saved.warnings)warn('1688',message,asin);
        continue;
      }
      const issueStart=issues.length;
      try{
        if(term.startsWith('#'))hits=[{offerId:term.slice(1),url:detailURL(term.slice(1))}];
        else{
          const page=await io.supplier(searchURL(term),'search');
          if(page?.kind!=='search')throw Error(page?.issue||'搜索结果未取得');
          const seen=new Set();
          for(const hit of page.offers||[]){
            const id=String(hit.offerId);
            if(!idRE.test(id)||seen.has(id))continue;
            seen.add(id);hits.push({offerId:id,url:detailURL(id),title:hit.title,minPrice:hit.minPrice});
            if(hits.length===offersPerProduct)break;
          }
        }
        if(!hits.length)warn('1688','无符合的搜索结果',asin);
        for(const hit of hits){
          if(stopped())break;
          let page;
          try{page=await io.supplier(detailURL(hit.offerId),'detail');}catch{ /* retain the lead */ }
          const details=page?.kind==='detail'?page.offers?.filter(o=>String(o.offerId)===hit.offerId).slice(0,20):[];
          if(!details?.length){
            warn('1688',page?.issue||'详情未取得或商品编号不一致',asin);
            offers[asin].push({...hit,detailError:'仅保留搜索线索'});continue;
          }
          if(page.issue)warn('1688',page.issue,asin);
          let incomplete=false;
          for(const row of details){
            const lead={...hit,...row,offerId:hit.offerId,url:hit.url,title:row.title||hit.title};
            if(!row.detailError&&!row.soldOut&&(!row.currency||/^(CNY|RMB)$/i.test(row.currency))&&
               amount(row.quote)&&+row.quote>0){
              lead.quotedAt=new Date().toISOString();
            }else{
              delete lead.quotedAt;
              delete lead.quote;
              lead.detailError=row.detailError||page.issue||'未取得有效规格报价，仅保留线索';
              incomplete=true;
            }
            offers[asin].push(lead);
          }
          if(incomplete&&!page.issue)warn('1688','部分详情没有有效规格报价，仅保留线索',asin);
        }
      }catch(error){
        warn('1688',error.message||'查询失败',asin);
      }
      cache.set(term,{rows:offers[asin],warnings:issues.slice(issueStart).map(i=>i.message)});
    }
    if(stopped())warn('任务','已停止，保留成功采集的部分');
    io.progress?.(snapshot,'已完成本次采集');
    return snapshot;
  }
  return {collect,validate,searchURL,detailURL,mergePages};
});

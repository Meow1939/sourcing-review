const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const vm=require('node:vm');
const {build}=require('../scripts/standalone.cjs');
test('离线单文件包含全部资源、许可证和匹配的安全策略',()=>{
  const html=build();
  assert.doesNotMatch(html,/id="try-price"/);
  assert.match(html,/MIT License/);
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(html,/<script[^>]*src=|<link[^>]*href=|unsafe-inline/);
  const parts=[...html.matchAll(/<(script|style)>([\s\S]*?)<\/\1>/g)];
  assert.deepEqual(parts.map(x=>x[1]),['style','script','script','script']);
  for(const [,type,content] of parts){
    const hash=createHash('sha256').update(content).digest('base64');
    assert.ok(html.includes("'sha256-"+hash+"'"));
    if(type==='script')new vm.Script(content);
  }
  const context={};vm.runInNewContext(parts[1][2],context);vm.runInNewContext(parts[2][2],context);
  const kit=context.ReviewKit;
  assert.equal(kit.reviewBatch(kit.exampleRows).summary.total,8);
});

test('在线版的一分报价演示可往返，其他商品和修改过的记录保持不变',()=>{
  const html=build({hosted:true});
  assert.match(html,/id="try-price"/);
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(html,/<script[^>]*src=|<link[^>]*href=|unsafe-inline/);
  const parts=[...html.matchAll(/<(script|style)>([\s\S]*?)<\/\1>/g)];
  for(const [,type,src] of parts){
    const hash=createHash('sha256').update(src).digest('base64');
    assert.ok(html.includes("'sha256-"+hash+"'"));
    if(type==='script')new vm.Script(src);
  }
  const {exampleRows,editRow,reviewBatch}=require('../review.js');
  const rows=structuredClone(exampleRows);
  let click,update;
  const button={focus(){},addEventListener(_,fn){click=fn}};
  const guide={};
  const quote={focus(){},dispatchEvent(){
    rows[0]=editRow(rows[0],'quote',this.value);
    update();
  }};
  const elements={'try-price':button,'price-example':guide,quote,badge:{}};
  const ctx={rows,current:0,exampleRows,editRow,Event,
    document:{getElementById:id=>elements[id]},
    MutationObserver:class {constructor(fn){update=fn}observe(){}}
  };
  vm.runInNewContext(parts.at(-1)[2],ctx);
  const verdict=()=>reviewBatch(rows).results[0].status;
  assert.equal(guide.hidden,false);
  assert.equal(verdict(),'pass');
  click();
  assert.equal(verdict(),'reject');
  assert.match(button.textContent,/恢复/);
  click();
  assert.equal(verdict(),'pass');
  assert.equal(guide.hidden,false);
  ctx.current=1;update();click();
  assert.equal(guide.hidden,true);
  assert.equal(verdict(),'pass');
  ctx.current=0;rows[0].name='自有商品';update();click();
  assert.equal(guide.hidden,true);
  assert.equal(verdict(),'pass');
});

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const vm=require('node:vm');
const {build}=require('../scripts/standalone.cjs');
test('离线单文件包含全部资源、许可证和匹配的安全策略',()=>{
  const html=build();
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

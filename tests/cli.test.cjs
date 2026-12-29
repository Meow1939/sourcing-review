'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {join} = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const {reviewBatch, exampleRows} = require('../review.js');

const cli = require.resolve('../bin/cli.cjs');
const run = (args, input='') => {
  const res = spawnSync(process.execPath, [cli, ...args], {
    encoding:'utf8', input, cwd:os.tmpdir(), timeout:15000, windowsHide:true
  });
  assert.ifError(res.error);
  return res;
};
function json(args, input) {
  const result = run(args, input);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

test('CLI 无需依赖工作目录，示例、schema、标准输入输出与核心一致', () => {
  assert.match(run(['--help']).stdout, /review <file\|->/);
  assert.equal(run(['--version']).stdout.trim(), require('../package.json').version);
  assert.deepEqual(json(['schema']), require('../schema.json'));
  const example = json(['example']);
  assert.deepEqual(example, {rows:exampleRows});
  const report = reviewBatch(exampleRows);
  for (const value of [example, exampleRows]) {
    assert.deepEqual(json(['review','-'], '\ufeff' + JSON.stringify(value)), report);
  }
  assert.deepEqual(json(['review','-'], JSON.stringify(exampleRows[0])), reviewBatch([exampleRows[0]]));
  assert.ok(report.summary.reject > 0);
});

test('CLI 支持 UTF-8 CSV、多行名称与缺证反馈', () => {
  const text = '\ufeffid,name,price,peak1,peak2\r\nsample,"双钩,\n门扣",30,1.2,\r\n';
  const {results:[item]} = json(['review','-'], text);
  assert.equal(item.name, '双钩,\n门扣');
  assert.equal(item.status, 'pending');
  assert.ok(item.missing.includes('peaks'));
  assert.ok(item.nextAction);
  const report = run(['review','-','--input-format','csv','--format','csv'],text);
  assert.equal(report.status, 0);
  assert.match(report.stdout, /^\ufeffid,name,asin,source,status,/);
  assert.match(report.stdout, /pending/);
});

test('CLI 文件输出独占创建，重复写入或写回原文件均拒绝', t => {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'sourcing-review-'));
  const input = join(dir, '样例.json');
  const output = join(dir, 'report.json');
  t.after(() => {
    for (const file of [input,output]) fs.rmSync(file, {force:true});
    fs.rmdirSync(dir);
  });
  const original = JSON.stringify(exampleRows);
  fs.writeFileSync(input,original);
  const res = run(['review',input,'--output',output]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout + res.stderr, '');
  for (const target of [input,output]) {
    const retry = run(['review',input,'--format','csv','-o',target]);
    assert.equal(retry.status, 4);
    assert.equal(retry.stdout, '');
    assert.equal(JSON.parse(retry.stderr).error.code,4);
  }
  assert.equal(fs.readFileSync(input,'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(output,'utf8')), reviewBatch(exampleRows));
});

test('参数和数据错误只写结构化 stderr', () => {
  for (const [args,source,code] of [
    [['review'],'',2],
    [['review','-','--format','md'],'{}',2],
    [['review','-'],'[]',3],
    [['review','-'],'{"rows":[],"file":"any"}',3],
    [['review','-'],'{"price":',3],
    [['review','-'],Buffer.from([0xff,0x80]),3],
    [['review','-'],Buffer.alloc(8*1024*1024+1,32),3],
    [['review',join(os.tmpdir(),'nonexistent-sourcing-review-123987xyz.json')],'',4]
  ]) {
    const r = run(args,source);
    assert.equal(r.status,code,r.stderr);
    assert.equal(r.stdout,'');
    assert.equal(JSON.parse(r.stderr).error.code,code);
  }
});

const request = (id, method, params) => ({jsonrpc:'2.0',id,method,params});
function mcp(messages) {
  const input = messages.map(m => typeof m === 'string' ? m : JSON.stringify(m)).join('\r\n') + '\n';
  const r = run(['mcp'],input);
  assert.equal(r.status,0,r.stderr);
  assert.equal(r.stderr,'');
  return r.stdout.trim().split('\n').map(line=>JSON.parse(line));
}
const initialize = request(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'tests',version:'1'}});
const callParams = {name:'review_batch', arguments:{rows:exampleRows}};

test('MCP stdio 初始化、工具发现、调用与文本兼容结果', () => {
  const replies = mcp([
    initialize,request(undefined,'notifications/initialized'),request(2,'ping'),
    request('list','tools/list'), request('call','tools/call',callParams)
  ]);
  assert.deepEqual(replies.map(r=>r.id),[1,2,'list','call']);
  const [start,ping,list,call] = replies.map(r=>r.result);
  assert.equal(start.protocolVersion,'2025-11-25');
  assert.deepEqual(ping,{});
  assert.deepEqual(list.tools.map(t=>t.name),['review_batch','sourcing_status','seller_search','find_1688','run_sourcing',
    'browser_start','browser_status','browser_cancel']);
  assert.equal(list.tools[0].name,'review_batch');
  assert.equal(list.tools[0].annotations.readOnlyHint,true);
  assert.deepEqual(list.tools[0].inputSchema,require('../schema.json'));
  assert.equal(call.isError,false);
  assert.deepEqual(call.structuredContent,reviewBatch(exampleRows));
  assert.deepEqual(JSON.parse(call.content[0].text),call.structuredContent);
});

test('MCP 不接受任意文件路径，单条协议或业务错误后仍可复核', () => {
  const replies = mcp([
    '{', initialize, request(2,'unknown'),request(3,'tools/call',{name:'other'}),
    request(4,'tools/call',{name:'review_batch',arguments:{rows:[{}],path:'/test'}}),
    request(5,'tools/call',{name:'review_batch',arguments:{rows:[{price:-1}]}}),
    request(6,'tools/call',callParams)
  ]);
  assert.equal(replies[0].error.code,-32700);
  assert.equal(replies[2].error.code,-32601);
  assert.equal(replies[3].error.code,-32602);
  assert.equal(replies[4].error.code,-32602);
  assert.equal(replies[5].result.isError,true);
  assert.equal(replies[6].result.isError,false);
});

test('MCP 逐请求版本声明、发现与版本错误', () => {
  const key = 'io.modelcontextprotocol/protocolVersion';
  const meta = {[key]:'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}};
  const [discover,list,call,bad] = mcp([
    request(1,'server/discover',{_meta:meta}), request(2,'tools/list',{_meta:meta}),
    request(3,'tools/call',{_meta:meta,...callParams}),
    request(4,'tools/list',{_meta:{...meta,[key]:'1900-01-01'}})
  ]);
  assert.ok(discover.result.supportedVersions.includes(meta[key]));
  assert.equal(list.result.resultType,'complete');
  assert.deepEqual(call.result.structuredContent,reviewBatch(exampleRows));
  assert.equal(bad.error.code,-32022);
});

test('MCP 跨块 UTF-8、超长帧恢复和无末尾换行', async ()=>{
  const {Readable,Writable} = require('node:stream');
  const {serve, MAX_BYTES} = require('../bin/mcp.cjs');
  const last = Buffer.from(JSON.stringify(request(8,'tools/call',callParams)));
  const cut = last.indexOf('层板')+1;
  let output = '';
  const sink = new Writable({write(data,_encoding,done){output += data.toString('utf8'); done();}});
  await serve(Readable.from([
    Buffer.from(JSON.stringify(initialize)+'\n'),Buffer.alloc(MAX_BYTES+1, 32),Buffer.from('\n'),
    last.subarray(0,cut),last.subarray(cut)
  ]),sink);
  const [,oversized,ok] = output.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(oversized.error.code,-32600);
  assert.deepEqual(ok.result.structuredContent,reviewBatch(exampleRows));
});

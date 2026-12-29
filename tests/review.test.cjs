"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {evaluate} = require("../core.js");
const {reviewBatch, parseCSV, toCSV, exampleRows, fields, inputSchema} = require("../review.js");
const sample = exampleRows[0];
const one = row => reviewBatch([row]).results[0];

test("变更 ASIN 重置旧证据，变更装量需重新确认，单独改价可试算", () => {
  const {editRow} = require("../review.js");
  const old = {...sample,asin:"EXAMPLE001"};
  const changed = editRow(old,"asin","EXAMPLE002");
  assert.equal(one(changed).status,"pending");
  assert.equal(one(changed).peakCount,0);
  assert.equal(one(changed).cost,null);
  assert.equal(one(editRow(old,"asin"," example001 ")).status,"pass");
  for (const key of ["pack","units"]) {
    const r = one(editRow(old,key,"8"));
    assert.equal(r.cost,null);
    assert.equal(r.peakCount,5);
    assert.ok(r.missing.includes("match"));
  }
  assert.equal(one(editRow(old,"quote","15.01")).status,"reject");
  assert.equal(one(old).status,"pass");
});

test("合成批次覆盖四个状态，并逐行保留单品核算结果", () => {
  const raw = JSON.stringify(exampleRows);
  const report = reviewBatch(exampleRows);
  assert.deepEqual(report.summary,{total:8,pass:2,pending:2,reject:2,replace:2});
  assert.equal(report.version,"1");
  assert.deepEqual(report.results.map(item=>item.status),
    ["pass","pending","reject","replace","pass","pending","reject","replace"]);
  report.results.forEach((item,i)=>{
    assert.equal(item.id,exampleRows[i].id);
    assert.equal(item.name,exampleRows[i].name);
    assert.ok(item.nextAction.length > 0);
    const expected = evaluate(exampleRows[i]);
    for (const key of Object.keys(expected)) assert.deepEqual(item[key],expected[key]);
  });
  assert.equal(raw,JSON.stringify(exampleRows));
  assert.deepEqual(report.results[1].missing,["match"]);
  assert.deepEqual(report.results[5].missing,["other","peaks"]);
  assert.equal(report.results[1].profit,null);
  assert.equal(report.results[4].cost,15.8);
});

test("待核不使用默认件数，空白、零、部分峰值和失败项分开处理", () => {
  const partial = one({...sample,pack:null,moq:" ",peaks:[1,null,2],other:0,seaRate:"0"});
  assert.equal(partial.status,"pending");
  assert.deepEqual(partial.missing,["pack","moq","peaks"]);
  assert.equal(partial.cost,null);
  assert.equal(partial.order,null);
  assert.equal(partial.adRatio,null);
  assert.equal(partial.peakCount,2);
  assert.equal(partial.sea,0);
  assert.equal(one({price:"20",adLimit:35,peaks:[7.01]}).status,"reject");
  assert.equal(one({...sample,match:"mismatch",quote:200}).cost,null);
  assert.match(one({...sample,peaks:[1]}).nextAction,/4/);
  assert.equal(one({}).status,"pending");
});

test("行标识与子 ASIN 分开去重，忽略大小写、全角及两端空格", () => {
  const result = reviewBatch([{id:23,asin:""},{asin:"  X2 "},{id:null}]).results;
  assert.deepEqual(result.map(v=>v.id),["23","ROW-2","ROW-3"]);
  assert.equal(result[1].asin,"X2");
  assert.throws(()=>reviewBatch([{id:" abc"},{id:"ＡＢＣ"}]),/第 2 行 id.*第 1 行重复/);
  assert.throws(()=>reviewBatch([{asin:"aa"},{id:2,asin:"Ａａ "}]),/asin.*重复/);
  assert.throws(()=>reviewBatch([{id:"row-2"},{}]),/id.*重复/);
});

test("批次结构、行数、字段名和数值范围都有错误提示", () => {
  for (const bad of [null,{},[],Array(1001).fill({})]) {
    assert.throws(()=>reviewBatch(bad),/1 至 1000/);
  }
  assert.equal(reviewBatch(Array(1000).fill({})).results.length,1000);
  for (const bad of [null,2,[],false,"hi"]) assert.throws(()=>one(bad),/第 1 行/);
  for (const k of ["Price","constructor","__proto__","peak1"]) {
    assert.throws(()=>one({[k]:123}),/未知字段/);
  }
  const invalid = [
    {pack:1.1},{moq:"1.000000000000000001"},{units:0},{quote:0},{price:-1},
    {target:"100.000000000000000001"},{commission:101},{highFee:false},{other:-1},
    {price:NaN},{price:Infinity},{price:[]},{price:"$20"},{price:"1e700"},
    {asin:42},{id:1.5},{match:"true"},{source:{}},{peaks:true},{peaks:[1,0]},
    {peaks:["7,9"]},{peaks:[null,1,1,2,1,7.1]},
  ];
  for (const bad of invalid) {
    const key = Object.keys(bad)[0];
    assert.throws(()=>reviewBatch([sample,bad]),new RegExp("第 2 行 "+key));
  }
});

test("UTF-8 CSV 支持 BOM、CRLF、引号、行内换行及非连续周峰", () => {
  const rows = parseCSV('\ufeffid,name,price,peak3,peak1\r\n01,"金属,夹""子""\r\n大号",20, 2 ,1\r\n\r\n02,挂钩,8,,');
  assert.deepEqual(rows[0],{id:"01",name:'金属,夹"子"\r\n大号',price:"20",peaks:["1","","2","",""]});
  assert.equal(rows.length,2);
  assert.equal(one(rows[1]).peakCount,0);
  assert.equal(one(rows[0]).peakSum,3);
  const {peaks,...rest} = sample;
  const headers = [...Object.keys(rest),...peaks.map((_,i)=>"peak"+(i+1))];
  const csv = headers.join(",")+"\n"+[...Object.values(rest),...peaks].join(",");
  assert.deepEqual(reviewBatch(parseCSV(csv)),reviewBatch([sample]));
});

test("CSV 语法错误不容错错列，表头及每行列数严格校验", () => {
  for (const bad of ["","id\n","ID\n123","id, id\n1,2","id,\n1,2","peaks\n1","price,name\n1",
    'id\n"1"2','id\n"1','id\n2"3','name\nA,B',"__proto__\n123"]) {
    assert.throws(()=>parseCSV(bad),/CSV/);
  }
});

test("CSV 导出保护公式文本，保留负数、零与缺值的区别", () => {
  const csv = toCSV(reviewBatch([
    {...sample,id:"@A",name:' =SUM(1,2)',source:"\u200b+test",asin:"－test"},
    {...exampleRows[6],name:'双引号 " 与\n换行'},
    {id:"pending"},
  ]));
  assert.ok(csv.startsWith("\ufeffid,name,asin,source,status,"));
  assert.ok(csv.includes('\r\n\'@A,"\'=SUM(1,2)",\'－test,\'\u200b+test,pass,'));
  assert.ok(csv.includes('"双引号 "" 与\n换行"'));
  assert.ok(csv.includes(",-7.45,"));
  assert.ok(csv.includes("pending,,,,pending,,,,,,,,,,,,0,0,,"));
});

test("输入 schema 与字段字典一致，浏览器与 Node 报告逐项相同", () => {
  assert.deepEqual(Object.keys(inputSchema.properties),Object.keys(fields));
  assert.equal(inputSchema.additionalProperties,false);
  assert.equal(inputSchema.properties.peaks.anyOf[0].maxItems,5);
  for (const key of Object.keys(sample)) assert.ok(fields[key].label);
  const page = vm.createContext({});
  for (const file of ["../core.js","../review.js"]) {
    vm.runInContext(fs.readFileSync(require.resolve(file),"utf8"),page);
  }
  assert.equal(JSON.stringify(page.ReviewKit.reviewBatch(page.ReviewKit.exampleRows)),
    JSON.stringify(reviewBatch(exampleRows)));
});

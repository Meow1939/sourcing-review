"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {reviewBatch, parseCSV, exampleRows, inputSchema} = require("../review.js");
const schema = require("../schema.json");
const {rows} = require("../examples/batch.json");

test("发布的 CSV、JSON 和内置示例生成相同结果", () => {
  const csv = fs.readFileSync(require.resolve("../examples/input.csv"), "utf8");
  const report = reviewBatch(rows);
  assert.deepEqual(rows, exampleRows);
  assert.deepEqual(reviewBatch(parseCSV(csv)), report);
  assert.deepEqual(report.summary, {total:8, pass:2, pending:2, reject:2, replace:2});
  assert.deepEqual(report.results.map(r=>r.id),
    ["DEMO-01","DEMO-02","DEMO-03","DEMO-04","DEMO-05","DEMO-06","DEMO-07","DEMO-08"]);
});

test("发布的 schema 绑定同一行契约和批量上下限", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["rows"]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.properties, {
    rows:{type:"array",minItems:1,maxItems:1000,items:inputSchema},
  });
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(),Object.keys(inputSchema.properties).sort());
  }
});

test("自定义阈值以实际较高费用季核算，边界外任一项即失败", () => {
  const row = {
    price:30, fx:6.5, commission:10, lowFee:5, highFee:4.5, other:2.1,
    length:20, width:15, height:20, divisor:6000, weight:0.9, seaRate:9.9,
    match:"verified", quote:26.5, pack:2, units:4, moq:7,
    target:40, adBudget:20, adLimit:25, peaks:[1.5,1.5,1.5,1.5,1.5],
  };
  // 收入 195 元。前九月费用 19.50 + 32.50 + 9.90 + 2.10 = 64 元。
  // 目标利润 78 元，采购可用 53 元。扣除 39 元广告预算后还剩 39 元。
  const [exact, overCost, overBid] = reviewBatch([
    row, {...row,quote:"26.500001"}, {...row,peaks:[1.5,1.5,1.5,1.5,"1.500001"]},
  ]).results;
  assert.equal(exact.status,"pass");
  assert.equal(exact.cap,53);
  assert.equal(exact.cost,53);
  assert.equal(exact.order,185.5);
  assert.equal(exact.adRatio,25);
  assert.equal(exact.lowMargin,40);
  assert.ok(exact.lowMargin < exact.highMargin);
  assert.equal(exact.netMargin,20);
  assert.equal(exact.profit,39);
  assert.equal(overCost.status,"reject");
  assert.equal(overBid.status,"reject");
});

"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname,"..");
const read = file => fs.readFileSync(path.join(root,file),"utf8");

test("README 与各接入文档的本地链接均存在，版本与离线界面一致", () => {
  const docs = ["README.md","CONTRIBUTING.md", ...fs.readdirSync(path.join(root,"docs"))
    .filter(name=>name.endsWith(".md")).map(name=>"docs/"+name)];
  for (const doc of docs) {
    for(const [,link] of read(doc).matchAll(/\]\(([^)\s]+)\)/g)){
      if (/^(https:\/\/|#)/.test(link)) continue;
      const dest = path.resolve(root,path.dirname(doc),link.split("#")[0]);
      assert.ok(dest.startsWith(root+path.sep) && fs.statSync(dest).isFile(),doc+" -> "+link);
    }
  }
  const version = "v"+require("../package.json").version;
  for(const file of ["index.html","docs/workbench.svg","docs/roadmap.md"]) {
    assert.ok(read(file).includes(version),file+" version");
  }
});

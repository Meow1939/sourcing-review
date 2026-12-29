'use strict';
const {readFileSync,writeFileSync,mkdirSync} = require('node:fs');
const path = require('node:path');
const {inputSchema,exampleRows,fields} = require('../review.js');
const root = path.resolve(__dirname,'..');
const schema = {
  $schema:'https://json-schema.org/draft/2020-12/schema',
  title:'Sourcing Review batch v1',
  type:'object',
  required:['rows'],
  additionalProperties:false,
  properties:{rows:{type:'array',minItems:1,maxItems:1000,items:inputSchema}}
};
const csvKeys = Object.keys(fields).filter(k=>k!=='peaks');
const pretty = val=>JSON.stringify(val,null,2)+'\n';
const skill=readFileSync(path.join(root,'skills/sourcing-review/SKILL.md'),'utf8').replaceAll('\r\n','\n');
const csv = [csvKeys.concat([1,2,3,4,5].map(i=>'peak'+i)),
  ...exampleRows.map(row=>[...csvKeys.map(k=>row[k]),...row.peaks])];
const escapeCell = value=>'"'+String(value??'').replaceAll('"','""')+'"';
const files = {
  '.agents/skills/sourcing-review/SKILL.md':skill,
  '.claude/skills/sourcing-review/SKILL.md':skill,
  'schema.json':pretty(schema),
  'examples/batch.json':pretty({rows:exampleRows}),
  'examples/input.csv':'\ufeff'+csv.map(line=>line.map(escapeCell).join(',')).join('\n')+'\n'
};
for (const [file,data] of Object.entries(files)) {
  const dest=path.join(root,file);
  if (process.argv.includes('--check')) {
    if (readFileSync(dest,'utf8').replaceAll('\r\n','\n')!==data) throw Error('Regenerate '+file+' with npm run generate');
  } else {
    mkdirSync(path.dirname(dest),{recursive:true});
    writeFileSync(dest,data);
  }
}

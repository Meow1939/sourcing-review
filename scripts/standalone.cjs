'use strict';
// Bundle the exact static app with per-resource CSP hashes and no remote dependencies.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root,name),'utf8').replaceAll('\r\n','\n');
const hash = src => "'sha256-"+createHash('sha256').update(src).digest('base64')+"'";
function build({hosted=false}={}){
  let css = read('style.css');
  const scripts = ['core.js','review.js','demo.js'].map(read);
  let template = read("index.html");
  if(hosted){
    // Keep the offline release unchanged. The hosted guide uses the same input
    // handler and undo history as a user editing the quote in the workbench.
    const guide = `<div class="try-guide">
      <span id="price-example">层板支架 · 试试每包涨 1 分钱
        <button type="button" id="try-price">报价改为 ¥15.01</button>
      </span>
      <a href="https://github.com/Meow1939/sourcing-review" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
    </div>`;
    template=template.replace('<div class="topline">',guide+'<div class="topline">');
    css += `
.try-guide{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:16px;color:var(--dim);font-size:13px}
.try-guide a{margin-left:auto;color:var(--green);text-underline-offset:3px}
#try-price{background:var(--soft);color:var(--green);margin-left:4px;padding:5px 9px;border:1px solid var(--line)}
#try-price:hover{background:var(--over)}`;
    scripts.push(`{
      const guide = document.getElementById('price-example');
      const action = document.getElementById('try-price');
      const quote = document.getElementById('quote');
      const original = JSON.stringify(exampleRows[0]);
      const changed = JSON.stringify(editRow(exampleRows[0], 'quote', 15.01));
      const stateOfRow = () => JSON.stringify({...rows[current],quote:Number(rows[current]?.quote)});
      function showExample(){
        const state = stateOfRow();
        guide.hidden = state !== original && state !== changed;
        action.textContent = state === changed ? '恢复 ¥15.00' : '报价改为 ¥15.01';
      }
      action.addEventListener('click',()=>{
        const state = stateOfRow();
        if (state !== original && state !== changed) return;
        quote.focus();
        quote.value = state === original ? '15.01' : '15';
        quote.dispatchEvent(new Event('input',{bubbles:true}));
        action.focus();
      });
      new MutationObserver(showExample).observe(document.getElementById('badge'),{childList:true});
      showExample();
    }`);
  }
  if(scripts.some(s=>/<\/script/i.test(s)) || /<\/style/i.test(css))throw Error("Unsafe inline boundary");
  let html=template
    .replace('<html lang="zh-CN">','<html lang="zh-CN" data-standalone="true">')
    .replace('<link rel="stylesheet" href="style.css">',()=>'<style>'+css+'</style>')
    .replace(/<script defer src="[^"]+"><\/script>/g,'')
    .replace("script-src 'self'","script-src "+scripts.map(hash).join(' '))
    .replace("style-src 'self'","style-src "+hash(css))
    .replace('</body>',()=>scripts.map(s=>'<script>'+s+'</script>').join('\n')+'\n</body>');
  html=html.replace('</html>',()=>'</html>\n<!--\n'+read('LICENSE')+'-->');
  return html;
}
module.exports = {build};
if (require.main===module) {
  const dir=path.join(root,'dist');
  fs.mkdirSync(dir,{recursive:true});
  const dest=path.join(dir,'sourcing-review.html');
  fs.writeFileSync(dest,build());
  console.log('Built dist/sourcing-review.html');
}

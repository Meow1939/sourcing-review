'use strict';
// Bundle the exact static app with per-resource CSP hashes and no remote dependencies.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root,name),'utf8').replaceAll('\r\n','\n');
const hash = src => "'sha256-"+createHash('sha256').update(src).digest('base64')+"'";
function build(){
  const css = read('style.css');
  const scripts = ['core.js','review.js','demo.js'].map(read);
  if(scripts.some(s=>/<\/script/i.test(s)) || /<\/style/i.test(css))throw Error("Unsafe inline boundary");
  let html=read("index.html")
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

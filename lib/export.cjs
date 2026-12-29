'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const os=require('node:os');

let pythonPath;
function python(args,input) {
  const env={...process.env,PYTHONIOENCODING:'utf-8'};
  for(const key of Object.keys(env)) {
    if(/^(SELLERSPRITE_|ALI1688_)/i.test(key)) delete env[key];
  }
  // Resolve Windows python.cmd shims once. No caller data is evaluated by a shell.
  if(!env.SOURCING_PYTHON && !pythonPath && process.platform==='win32'){
    const probe=spawnSync('python -B -c "import sys; print(sys.executable)"',{
      env,shell:true,windowsHide:true,timeout:8000,encoding:'utf8'
    });
    const name=probe.stdout?.trim();
    if(probe.status===0&&name&&path.isAbsolute(name)&&/\.exe$/i.test(name)) pythonPath=name;
  }
  return spawnSync(env.SOURCING_PYTHON||pythonPath||'python',['-B',...args],{
    env,input,windowsHide:true,encoding:'utf8',timeout:120000,maxBuffer:1024*1024
  });
}
function hasExcel(){
  return python(['-c','import sys,openpyxl,PIL; assert sys.version_info >= (3,10)'],'').status===0;
}
function exportExcel(report,file) {
  const target=path.resolve(file);
  if(path.extname(target).toLowerCase()!=='.xlsx'||fs.existsSync(target))
    throw Error('Excel 需要尚不存在的 .xlsx 文件');
  const result=python([path.join(__dirname,'../tools/pipeline_excel.py'),target],JSON.stringify(report));
  if(result.status!==0) throw Error('Excel 导出失败，请核对输出目录、Python 3.10+、openpyxl 和 Pillow。'+
    (result.stderr?.trim().startsWith('Excel 导出失败')?result.stderr.trim().slice(0,220):''));
  return JSON.parse(result.stdout);
}
function agentExport(report){
  const dir=path.resolve(process.env.SOURCING_OUTPUT_DIR||path.join(os.homedir(),'SourcingReview','reports'));
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  return exportExcel(report,path.join(dir,'sourcing-'+report.mode+'-'+randomUUID()+'.xlsx'));
}
module.exports={exportExcel,agentExport,hasExcel};

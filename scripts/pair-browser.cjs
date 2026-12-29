'use strict';
const jobs=require('../lib/browser-jobs.cjs');
const options=require('../examples/browser.json');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function main(){
  const session=await jobs.call('browser_start',options);
  console.log('\n  Sourcing Review    ·    已登录浏览器采集\n');
  console.log('  本机一次性配对码    '+session.pin+'    （15 分钟有效）');
  console.log('\n  在 Chrome 或 Edge 打开 Sourcing Review 扩展。');
  console.log('  粘贴配对码，选择美国站结果页，确认检索词并开始。');
  console.log('  请保留此窗口，完成后将在下方显示 Excel 和快照路径。\n');
  let result;
  do {
    await wait(800);
    result=await jobs.call('browser_status',{});
  }while(result.state==='waiting');
  if(result.snapshot)console.log('  采集快照    '+result.snapshot);
  if(result.state==='completed'){
    const {total,pass,pending,reject,replace}=result.summary;
    console.log('  Excel 报告  '+result.excel.file);
    console.log('\n  共 '+total+' 款，已通过 '+pass+'，待核 '+pending+'，未达标 '+reject+'，换货源 '+replace+'。');
    console.log('  请在工作簿中查看采集异常与缺少的证据。\n');
  }else{
    throw Error('任务未完成（'+result.state+'）。请保留网页快照，检查配置后重试。');
  }
}
main().catch(e=>{jobs.close();console.error(e.message);process.exitCode=1;});

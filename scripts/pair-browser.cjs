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
  let result,phase;
  do {
    await wait(800);
    result=await jobs.call('browser_status',{});
    if(phase!==result.phase){
      phase=result.phase;
      if(phase==='paired')console.log('  扩展已连接。请在采集页开始或继续当前任务。');
      if(phase==='submitting')console.log('  已收到网页数据，正在保存快照和核对工作簿。');
    }
  }while(result.state==='waiting');
  if(result.snapshot)console.log('  采集快照    '+result.snapshot);
  if(result.state==='completed'){
    const {total,pass,pending,reject,replace}=result.summary;
    console.log('  Excel 报告  '+result.excel.file);
    if(result.excel.audit){
      const {pictures,offerRows,pricedRows}=result.excel.audit;
      console.log('  回读核对    主图 '+pictures+' 张，货源 '+offerRows+' 行，其中 '+pricedRows+' 行有规格价。');
    }
    if(result.coverage){
      const {capturedDuringSession,currentListings,withBoth,withMoq}=result.coverage;
      if(!capturedDuringSession)console.log('  注意    快照时间位于本次接收时段之外，请按已有数据复核。');
      console.log('  本次采集    '+currentListings+' 款有美国站售价，'+withBoth+' 款另有 1688 规格价，其中 '+withMoq+' 款含起订量。');
      if(!withBoth)console.log('  尚未取得同一 ASIN 的两端新报价，不能据此认定本次采集已跑通。');
    }
    console.log('\n  共 '+total+' 款，已通过 '+pass+'，待核 '+pending+'，未达标 '+reject+'，换货源 '+replace+'。');
    console.log('  请在工作簿中查看采集异常与缺少的证据。\n');
  }else{
    const recovery={
      snapshot_failed:'快照写入失败。请在扩展中下载快照，并检查本机输出目录及可用空间。',
      pipeline_failed:'快照已保存，复核失败。请检查快照中的数据格式，修正后用 pipeline 离线重算。',
      excel_failed:'快照已保存，Excel 导出失败。请检查 Python、openpyxl、Pillow 和输出目录，再用 pipeline 离线重算。',
      expired:'配对已过期。请在扩展中下载快照或重新配对。',
      closed:'本机接收已关闭。请在扩展中下载已采集的快照。'
    };
    console.error('  任务未完成（'+result.state+'）。'+(recovery[result.state]||'请在扩展中下载快照并检查内容。'));
    process.exitCode=4;
  }
}
main().catch(e=>{jobs.close();console.error(e.message);process.exitCode=1;});

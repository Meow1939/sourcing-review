'use strict';
// Streamable HTTP for SellerSprite only. Neither the endpoint nor auth headers are tool inputs.
const URL = 'https://mcp.sellersprite.com/v2/mcp';
const methods = new Set(['asin_list','keyword_asin_list']);
const MAX = 12 * 1024 * 1024;
const error = msg => new Error('SellerSprite: '+msg);

async function readMessage(response, id) {
  const eventStream = response.headers.get('content-type')?.includes('text/event-stream');
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let pending = '', size = 0;
  if (!response.body) throw error('响应为空');
  function parse(frame) {
    const data = frame.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trimStart()).join('\n');
    if (data && data !== '[DONE]') {
      const m = JSON.parse(data);
      if (m.id === id) return m;
    }
  }
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX) throw error('响应超过 12 MiB，请减小 limit');
    pending += decoder.decode(chunk,{stream:true});
    if (eventStream) {
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop();
      for (const frame of frames) {
        const result = parse(frame);
        if (result) return result;
      }
    }
  }
  pending += decoder.decode();
  return eventStream ? parse(pending) : JSON.parse(pending);
}

function createSellerClient({secret=process.env.SELLERSPRITE_SECRET_KEY,fetchImpl=fetch}={}) {
  if (!secret?.trim()) throw error('缺少 SELLERSPRITE_SECRET_KEY');
  let session, version, serial=0;
  async function send(method,params,notification=false) {
    const id=notification?undefined:++serial;
    const headers={'content-type':'application/json',accept:'application/json, text/event-stream','secret-key':secret.trim()};
    if (session) headers['mcp-session-id']=session;
    if (version) headers['mcp-protocol-version']=version;
    let response;
    try {
      response=await fetchImpl(URL,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id,method,params}),
        redirect:'error',signal:AbortSignal.timeout(30000)});
    } catch {throw error('网络请求失败或超时');}
    if (!response.ok || notification) {
      await response.body?.cancel();
      if (!response.ok) throw error('HTTP '+response.status+([401,403].includes(response.status)?'，请检查密钥和权限':'，请检查服务与额度'));
      return;
    }
    let reply;
    try {reply=await readMessage(response,id);} catch {throw error('响应无法解析或过大');}
    if (reply?.id!==id || reply.error || reply.result?.isError || !reply.result)
      throw error('工具调用失败，请检查权限、额度和参数');
    if (method==='initialize') session=response.headers.get('mcp-session-id');
    return reply.result;
  }
  return async (name,args)=>{
    if (!methods.has(name)) throw error('工具未授权');
    if (!version) {
      const init = await send('initialize',{protocolVersion:'2025-06-18',capabilities:{},
        clientInfo:{name:'sourcing-review',version:require('../package.json').version}});
      if (typeof init.protocolVersion!=='string') throw error('服务未完成初始化');
      version=init.protocolVersion;
      await send('notifications/initialized',{ },true);
    }
    const result=await send('tools/call',{name,arguments:args});
    if (result.structuredContent && Object.keys(result.structuredContent).length) return result.structuredContent;
    for(const item of result.content || []) {
      if(item.type==='text') {
        try {return JSON.parse(item.text);} catch { /* a description may precede JSON */ }
      }
    }
    throw error('工具未返回 JSON 数据');
  };
}
module.exports={createSellerClient};

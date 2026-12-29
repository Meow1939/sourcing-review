'use strict';

// Local stdio. External requests require a host-side opt-in, paths stay host-controlled.
const {tools,callAgentTool}=require('../lib/agent-tools.cjs');
const {once} = require('node:events');
const {reviewBatch} = require('../review.js');
const MAX_BYTES = 8 * 1024 * 1024;
const LEGACY = ['2025-11-25', '2025-06-18'];
const MODERN = '2026-07-28';
const PREFIX = 'io.modelcontextprotocol/';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const failure = (id, code, message, data) => ({jsonrpc:'2.0', id, error:{code, message, data}});
const content = text => [{type:'text', text}];

function createHandler() {
  const serverInfo = {name:'sourcing-review', version:require('../package.json').version};
  const capabilities = {tools:{}};
  const tool = {
    name:'review_batch',
    description:'Review sourcing cost, seasonal margins and up to five keyword bid peaks. Returns status, missing fields and next action per row. No web access. Never infer verified matches or substitute zero for unknowns.',
    inputSchema:require('../schema.json'),
    annotations:{readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false}
  };
  let initialized = false;

  return async request => {
    if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return failure(null, -32600, 'Invalid request');
    }
    const {id, method, params = {}} = request;
    if (id === undefined) return; // Notifications, including notifications/initialized, never receive a reply.
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return failure(null, -32600, 'Invalid request id');
    const invalid = message => failure(id, -32602, message);
    if (!object(params)) return invalid('Expected named parameters');

    // Support both the initialize handshake and requests with per-message version metadata.
    const version = params._meta?.[PREFIX + 'protocolVersion'];
    const modern = version !== undefined;
    const ok = data => ({
      jsonrpc:'2.0', id,
      result: modern ? {...data, resultType:'complete', _meta:{[PREFIX + 'serverInfo']:serverInfo}} : data
    });
    if (modern) {
      if (version !== MODERN) {
        return failure(id, -32022, 'Unsupported protocol version', {supported:[MODERN, ...LEGACY], requested:version});
      }
      if (!object(params._meta[PREFIX + 'clientCapabilities'])) return invalid('Missing client capabilities');
    } else if (method === 'initialize') {
      if (typeof params.protocolVersion !== 'string') return invalid('Missing protocolVersion');
      const protocolVersion = LEGACY.includes(params.protocolVersion) ? params.protocolVersion : LEGACY[0];
      initialized = true;
      return ok({protocolVersion, serverInfo, capabilities});
    } else if (method === 'ping') {
      return ok({});
    }
    const cache = modern ? {ttlMs:300000, cacheScope:'public'} : {};
    if (method === 'server/discover') {
      if (!modern) return invalid('Missing per-request protocol version');
      return ok({supportedVersions:[MODERN, ...LEGACY], capabilities, ...cache});
    }
    if (method !== 'tools/list' && method !== 'tools/call') return failure(id, -32601, 'Method not found');
    if (!modern && !initialized) return invalid('Initialize the server before using tools');

    if (method === 'tools/list') return ok({tools:[tool,...tools], ...cache});
    if (params.name !== tool.name) {
      if(!tools.some(t=>t.name===params.name))return invalid('Unknown tool');
      try {
        const data=await callAgentTool(params.name,params.arguments??{});
        return ok({isError:false,structuredContent:data,content:content(JSON.stringify(data))});
      }catch(e){
        return ok({isError:true,content:content(e.message)});
      }
    }
    const args = params.arguments;
    if (!object(args) || !Array.isArray(args.rows) || Object.keys(args).length !== 1) {
      return invalid('review_batch expects only {rows:[...]}');
    }
    try {
      const report = reviewBatch(args.rows);
      return ok({isError:false, structuredContent:report, content:content(JSON.stringify(report))});
    } catch (error) {
      return ok({isError:true, content:content(error.message)});
    }
  };
}

// Discard oversized frames up to the next newline, keeping subsequent requests usable.
async function* frames(input) {
  let pieces = [], size = 0;
  for await (const chunk of input) {
    let offset = 0;
    while (offset < chunk.length) {
      const end = chunk.indexOf(10, offset);
      const piece = chunk.subarray(offset, end === -1 ? chunk.length : end);
      size += piece.length;
      if (size <= MAX_BYTES) pieces.push(piece);
      if (end === -1) break;
      yield size > MAX_BYTES ? null : Buffer.concat(pieces);
      pieces = [];
      size = 0;
      offset = end + 1;
    }
  }
  if (size) yield size > MAX_BYTES ? null : Buffer.concat(pieces);
}

async function serve(input, output) {
  const respond = createHandler();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  for await (const frame of frames(input)) {
    let reply;
    if (!frame) reply = failure(null, -32600, 'Request exceeds 8 MiB');
    else {
      let request;
      try {
        const line = decoder.decode(frame).trim();
        if (!line) continue;
        request = JSON.parse(line);
      } catch {
        reply = failure(null, -32700, 'Parse error');
      }
      if (!reply) reply = await respond(request);
    }
    if (reply && !output.write(JSON.stringify(reply) + '\n')) await once(output, 'drain');
  }
}

module.exports = {serve, MAX_BYTES};

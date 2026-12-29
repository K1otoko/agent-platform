// Run inside the orchestrator container for a manual end-to-end MCP capability/browser check.
// It only opens and closes one page; it does not create conversation or memory records.
import { signWorkerCapability } from '@agent-platform/shared';

const url = process.env.MCP_URL ?? 'http://82.157.56.196:8080/mcp';
const pageUrl = process.env.MCP_VERIFY_PAGE_URL ?? 'https://www.baidu.com/';
const baseHeaders = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

const unauth = await fetch(url, {
  method: 'POST',
  headers: baseHeaders,
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
});
console.log(JSON.stringify({ unauthorized_status: unauth.status }));
if (unauth.status !== 401) throw new Error('MCP did not reject an unauthenticated request');
await unauth.text();

const token = await signWorkerCapability(
  'wr_deploy_probe',
  ['browser_open', 'browser_close'],
  process.env.MCP_CAPABILITY_SECRET ?? '',
  120,
);
let id = 1;
async function rpc(method, params) {
  id += 1;
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...baseHeaders, authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`MCP ${method} HTTP ${response.status}: ${text.slice(0, 500)}`);
  const body = JSON.parse(text);
  if (body.error) throw new Error(`MCP ${method} error: ${JSON.stringify(body.error)}`);
  return body.result;
}
function parseOutcome(result) {
  const text = result?.content?.find((item) => item.type === 'text')?.text;
  if (!text) throw new Error('MCP tool returned no text outcome');
  return JSON.parse(text);
}

const listed = await rpc('tools/list', {});
console.log(JSON.stringify({ tools_listed: listed.tools?.length ?? 0 }));
const openedRaw = await rpc('tools/call', { name: 'browser_open', arguments: { url: pageUrl } });
const opened = parseOutcome(openedRaw);
console.log(JSON.stringify({ browser_open: opened }, null, 2));
if (opened.ok !== true) throw new Error('MCP browser_open failed');
const closedRaw = await rpc('tools/call', { name: 'browser_close', arguments: { pageId: opened.data.pageId } });
const closed = parseOutcome(closedRaw);
console.log(JSON.stringify({ browser_close: closed }, null, 2));
if (closed.ok !== true) throw new Error('MCP browser_close failed');

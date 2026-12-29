// Loopback DeepSeek Messages stub for the platform DSH Main E2E.
// Scripted sequence: list_bots -> dispatch_bot -> wait_bots -> memory_write ->
// memory_search -> request_approval -> final answer. Never contacts a real model.
import { createServer } from 'node:http';

const PORT = Number(process.env.FAKE_LLM_PORT ?? 7441);
const script = [
  { name: 'mcp__platform__list_bots', input: {} },
  {
    name: 'mcp__platform__dispatch_bot',
    input: {
      botId: 'dsh-researcher',
      task: '核对平台 MCP 兼容性，并总结你是否收到任务。',
      context: '这是平台 E2E 的模拟任务，不访问真实网页。',
      expectedOutput: '一句话说明任务已收到。',
      timeoutMs: 5000,
    },
  },
  { name: 'mcp__platform__wait_bots', input: { runIds: ['wr_e2e_1'], timeoutMs: 5000 } },
  {
    name: 'mcp__platform__memory_write',
    input: {
      facts: [
        { topic: 'travel', content: '用户旅游不喜欢早起（E2E 写入）', source: 'manual', priority: 8 },
      ],
    },
  },
  { name: 'mcp__platform__memory_search', input: { q: '旅游', limit: 3 } },
  {
    name: 'mcp__platform__request_approval',
    input: {
      actionType: 'shell.exec',
      tool: 'shell_exec',
      args: { cmd: 'echo', args: ['hello'] },
      summary: '模拟审批：请求执行 echo（仅验证审批工单创建，不实际执行）',
    },
  },
];
let requestCount = 0;
let auxSeq = 0;

function sse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  let raw = '';
  try { raw = await readBody(req); } catch { /* ignore */ }
  console.error(`[fake-llm] ${req.method} ${url.pathname} bytes=${Buffer.byteLength(raw)}`);
  if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
    return;
  }
  let body;
  try { body = JSON.parse(raw); } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid json' }));
    return;
  }
  const toolNames = Array.isArray(body.tools) ? body.tools.map((tool) => tool?.name).filter((name) => typeof name === 'string') : [];
  const hasToolResult = raw.includes('"tool_result"');
  const messageCount = Array.isArray(body.messages) ? body.messages.length : 0;
  // Auxiliary calls (for example session title) are not part of the scripted turn.
  if (!Array.isArray(body.tools) || body.tools.length === 0) {
    console.error(`[fake-llm] auxiliary call: model=${body.model} stream=${body.stream} messages=${messageCount}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: `msg_aux_${auxSeq++}`, type: 'message', role: 'assistant', model: body.model ?? 'deepseek-flash',
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    }));
    return;
  }
  requestCount += 1;
  console.error(`[fake-llm] request #${requestCount}: model=${body.model} stream=${body.stream} messages=${messageCount} tools=${JSON.stringify(toolNames)} hasToolResult=${hasToolResult}`);
  const step = requestCount <= script.length ? script[requestCount - 1] : null;
  const model = typeof body.model === 'string' ? body.model : 'deepseek-flash';
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  sse(res, 'message_start', {
    type: 'message_start',
    message: {
      id: `msg_stub_${requestCount}`, type: 'message', role: 'assistant', model,
      content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 17, output_tokens: 1 },
    },
  });
  if (step !== null) {
    sse(res, 'content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: `toolu_stub_${requestCount}`, name: step.name, input: {} },
    });
    sse(res, 'content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(step.input) },
    });
    sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
    sse(res, 'message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 9 },
    });
    sse(res, 'message_stop', { type: 'message_stop' });
  } else {
    sse(res, 'content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'text', text: '' },
    });
    sse(res, 'content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'text_delta', text: '平台 MCP 工具链已完成：已列出 Bot、派发任务并取得结果，写入并检索了记忆，并创建了一条模拟审批工单。' },
    });
    sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
    sse(res, 'message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 12 },
    });
    sse(res, 'message_stop', { type: 'message_stop' });
  }
  res.end();
});

server.listen(PORT, '127.0.0.1', () => {
  console.error(`[fake-llm] listening on http://127.0.0.1:${PORT} (script=${script.map((s) => s.name).join(' -> ')})`);
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));

// Loopback DeepSeek Messages stub for the DSH Bot E2E.
// Normal turn: calls mcp__execution__file_read, then answers with the file content.
// Prompts containing SLOW_STREAM or HOLD_STREAM stream a partial answer and hang,
// so the runtime's timeout / cancellation close path can be exercised.
import { createServer } from 'node:http';

const PORT = Number(process.env.FAKE_LLM_PORT ?? 7561);
let normalSeq = 0;
let auxSeq = 0;
const openStreams = new Set();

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

function headers(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
}

function startMessage(res, model) {
  sse(res, 'message_start', {
    type: 'message_start',
    message: {
      id: `msg_bot_${normalSeq}_${Date.now()}`, type: 'message', role: 'assistant', model,
      content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 17, output_tokens: 1 },
    },
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  let raw = '';
  try { raw = await readBody(req); } catch { /* ignore */ }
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
  const model = typeof body.model === 'string' ? body.model : 'deepseek-flash';
  const toolNames = Array.isArray(body.tools) ? body.tools.map((tool) => tool?.name).filter((name) => typeof name === 'string') : [];
  const messageCount = Array.isArray(body.messages) ? body.messages.length : 0;
  if (toolNames.length === 0) {
    console.error(`[fake-llm-bot] auxiliary call: model=${model} stream=${body.stream} messages=${messageCount}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: `msg_aux_${auxSeq++}`, type: 'message', role: 'assistant', model,
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    }));
    return;
  }

  const slow = raw.includes('SLOW_STREAM');
  const hold = raw.includes('HOLD_STREAM');
  console.error(`[fake-llm-bot] main request: model=${model} messages=${messageCount} tools=${JSON.stringify(toolNames)} slow=${slow} hold=${hold}`);
  if (slow || hold) {
    headers(res);
    startMessage(res, model);
    sse(res, 'content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'text', text: '' },
    });
    sse(res, 'content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'text_delta', text: `Partial output (${hold ? 'HOLD_STREAM' : 'SLOW_STREAM'}) before close.` },
    });
    const keepAlive = setInterval(() => { try { res.write(': keepalive\n\n'); } catch { /* ignore */ } }, 1000);
    openStreams.add(keepAlive);
    res.on('close', () => {
      clearInterval(keepAlive);
      openStreams.delete(keepAlive);
    });
    return;
  }

  normalSeq += 1;
  headers(res);
  startMessage(res, model);
  if (normalSeq === 1) {
    sse(res, 'content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: 'toolu_bot_1', name: 'mcp__execution__file_read', input: {} },
    });
    sse(res, 'content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify({ path: 'note.txt' }) },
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
      delta: { type: 'text_delta', text: 'DSH Bot E2E: note.txt says: hello from execution MCP E2E.' },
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
  console.error(`[fake-llm-bot] listening on http://127.0.0.1:${PORT}`);
});
function shutdown() {
  for (const timer of openStreams) clearInterval(timer);
  server.close(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

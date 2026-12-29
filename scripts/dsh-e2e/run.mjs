// Platform DSH Main E2E (no real model, no real execution host, no database):
// fake DeepSeek Messages endpoint + stub Orchestrator Bot API + stub Memory
// Service + real main-agent with MAIN_RUNTIME=dsh + real DSH SDK process +
// real platform MCP route. Run with `pnpm dsh:e2e` after `pnpm build`.
// Optional: DSH_E2E_PORT_BASE overrides the 4 consecutive loopback ports.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const outDir = join(repo, '.tmp', 'dsh-e2e', 'out');
mkdirSync(outDir, { recursive: true });
const PORT_BASE = Number(process.env.DSH_E2E_PORT_BASE ?? 7440);
if (!Number.isInteger(PORT_BASE) || PORT_BASE < 1024 || PORT_BASE > 65000) {
  throw new Error('DSH_E2E_PORT_BASE must be an integer between 1024 and 65000');
}
const ORCH_PORT = PORT_BASE;
const LLM_PORT = PORT_BASE + 1;
const MAIN_PORT = PORT_BASE + 2;
const MEMORY_PORT = PORT_BASE + 3;
const INTERNAL = 'internal-e2e-token';
const MCP_SECRET = 'mcp-e2e-secret-0123456789';
const children = [];
const logs = { main: '', llm: '', orch: '' };

function waitForLog(key, text, timeoutMs = 30000) {
  return new Promise((resolvePromise, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (logs[key].includes(text)) {
        clearInterval(timer);
        resolvePromise(undefined);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`timeout waiting for ${key} log: ${text}`));
      }
    }, 100);
  });
}

function startProcess(key, command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? repo,
    env: options.env ?? process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push(child);
  const append = (chunk) => {
    const text = String(chunk);
    logs[key] += text;
    if (options.echo !== false) process.stdout.write(`[${key}] ${text}`);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('exit', (code) => {
    if (options.echo !== false) console.error(`[${key}] exited code=${code}`);
  });
  return child;
}

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolvePromise(data));
    req.on('error', reject);
  });
}

// Stub Memory Service; records writes so the test proves only Main wrote facts.
const memoryCalls = [];
const memoryServer = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const raw = await readBody(req);
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
  memoryCalls.push({
    method: req.method,
    path: url.pathname,
    body,
    hasInternalToken: typeof req.headers['x-internal-token'] === 'string' && req.headers['x-internal-token'].length > 0,
    hasMainToken: typeof req.headers['x-main-token'] === 'string' && req.headers['x-main-token'].length > 0,
  });
  console.log(`[memory] ${req.method} ${url.pathname}`);
  const json = (status, payload) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  const now = new Date().toISOString();
  const record = {
    id: 'fact_e2e_1',
    userId: 'owner',
    topic: body.topic ?? 'travel',
    content: body.content ?? '用户旅游不喜欢早起（E2E 写入）',
    source: body.source ?? 'manual',
    priority: body.priority ?? 8,
    validUntil: null,
    createdAt: now,
    updatedAt: now,
  };
  if (req.method === 'POST' && url.pathname === '/facts') {
    if (req.headers['x-internal-token'] === undefined || req.headers['x-main-token'] === undefined) {
      return json(401, { error: { code: 'UNAUTHORIZED', message: 'missing memory write tokens' } });
    }
    return json(201, { data: record });
  }
  if (req.method === 'GET' && url.pathname === '/facts') return json(200, { data: [record] });
  if (req.method === 'GET' && url.pathname === '/projects') return json(200, { data: [] });
  return json(404, { error: { code: 'NOT_FOUND', message: 'memory stub route not found' } });
});

// Stub orchestrator Bot API; records calls so the test proves which tools ran.
const orchCalls = [];
const orchServer = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const raw = await readBody(req);
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
  orchCalls.push({ method: req.method, path: url.pathname, body });
  console.log(`[orch] ${req.method} ${url.pathname}`);
  const json = (status, payload) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  if (req.method === 'GET' && url.pathname === '/internal/bots') {
    return json(200, {
      data: [
        {
          id: 'dsh-researcher', name: 'DSH Researcher', role: '研究员',
          description: '使用 DSH + 浏览器/文件工具完成资料研究。', capabilities: ['browser', 'research'],
          runtime: 'dsh', provider: 'deepseek-official', model: 'deepseek-flash',
          allowedTools: ['browser_open', 'browser_snapshot', 'browser_scroll', 'browser_close', 'file_read'],
          environmentProfile: null, memoryPolicy: 'none', approvalPolicy: 'platform-gated',
          limits: { timeoutMs: 300000, maxConcurrent: 1 }, enabled: true,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        },
      ],
    });
  }
  if (req.method === 'POST' && url.pathname === '/internal/bots/dispatch') {
    return json(201, {
      data: {
        workerId: 'wr_e2e_1', id: 'wr_e2e_1', userId: body.userId, conversationId: body.conversationId,
        botId: body.botId, runtime: 'dsh', status: 'pending', timeoutMs: 5000,
        traceId: body.traceId, createdAt: new Date().toISOString(),
      },
    });
  }
  if (req.method === 'POST' && url.pathname === '/internal/approvals') {
    return json(201, {
      data: {
        approvalId: 'ap_e2e_1', id: 'ap_e2e_1', userId: body.userId, conversationId: body.conversationId,
        actionType: body.actionType, tool: body.tool, args: body.args, summary: body.summary,
        status: 'pending', createdAt: new Date().toISOString(),
      },
    });
  }
  if (req.method === 'GET' && url.pathname === '/internal/workers/wr_e2e_1') {
    return json(200, {
      data: {
        workerId: 'wr_e2e_1', id: 'wr_e2e_1', userId: 'owner', conversationId: 'conv_e2e',
        botId: 'dsh-researcher', runtime: 'dsh', status: 'succeeded',
        output: { text: '模拟 Bot 已收到任务：平台 MCP 调用链正常。', artifacts: [], truncated: false, usage: { input: 21, output: 13 } },
        errorCode: null, errorMessage: null, timeoutMs: 5000,
        traceId: 'tr_dsh_e2e', createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
      },
    });
  }
  return json(404, { error: { code: 'NOT_FOUND', message: 'stub route not found' } });
});

function startStub(script, key, env) {
  return startProcess(key, process.execPath, [join(here, script)], { env, cwd: repo });
}

function cleanup() {
  for (const child of children) {
    try { child.kill(); } catch { /* ignore */ }
  }
}

let exitCode = 0;
try {
  await new Promise((resolvePromise) => orchServer.listen(ORCH_PORT, '127.0.0.1', resolvePromise));
  await new Promise((resolvePromise) => memoryServer.listen(MEMORY_PORT, '127.0.0.1', resolvePromise));
  console.log(`[orch] listening on http://127.0.0.1:${ORCH_PORT}`);
  console.log(`[memory] listening on http://127.0.0.1:${MEMORY_PORT}`);

  const baseEnv = {
    ...process.env,
    DEEPSEEK_API_KEY: 'sk-test-placeholder-not-a-real-key',
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${LLM_PORT}`,
    FAKE_LLM_PORT: String(LLM_PORT),
    TZ: 'UTC',
  };
  startStub('fake-llm.mjs', 'llm', baseEnv);
  await waitForLog('llm', 'listening on', 15000);

  const mainEnv = {
    ...baseEnv,
    PORT: String(MAIN_PORT),
    LOG_LEVEL: 'info',
    MAIN_PROVIDER: 'mock',
    MAIN_MODEL: 'main',
    MAIN_RUNTIME: 'dsh',
    INTERNAL_TOKEN: INTERNAL,
    MEMORY_WRITE_TOKEN: 'main-token-e2e',
    MEMORY_SERVICE_URL: `http://127.0.0.1:${MEMORY_PORT}`,
    ORCHESTRATOR_URL: `http://127.0.0.1:${ORCH_PORT}`,
    MCP_CAPABILITY_SECRET: MCP_SECRET,
    PLATFORM_MCP_URL: `http://127.0.0.1:${MAIN_PORT}/mcp/main`,
    DSH_MAIN_HOME: join(repo, '.tmp', 'dsh-e2e', 'main-home'),
    DSH_MAIN_WORKSPACE: join(repo, '.tmp', 'dsh-e2e', 'main-work'),
    DSH_MAIN_PATCH: join(repo, 'apps', 'main-agent', 'dsh', 'main-restricted.yml'),
    DSH_MAIN_PROVIDER: 'deepseek-official',
    DSH_MAIN_MODEL: 'deepseek-flash',
    DSH_MAIN_MAX_TOKENS: '4096',
    DSH_MAIN_INITIALIZE_TIMEOUT_MS: '60000',
    DSH_MAIN_TIME_ZONE: 'UTC',
  };
  mkdirSync(mainEnv.DSH_MAIN_HOME, { recursive: true });
  mkdirSync(mainEnv.DSH_MAIN_WORKSPACE, { recursive: true });
  startProcess('main', process.execPath, ['apps/main-agent/dist/server.js'], { env: mainEnv, cwd: repo });
  await waitForLog('main', 'listening on', 30000);

  const health = await (await fetch(`http://127.0.0.1:${MAIN_PORT}/health`)).json();
  console.log('[health]', JSON.stringify(health));

  const started = Date.now();
  const response = await fetch(`http://127.0.0.1:${MAIN_PORT}/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-token': INTERNAL, 'x-trace-id': 'tr_dsh_e2e' },
    body: JSON.stringify({
      userId: 'owner',
      conversationId: 'conv_e2e',
      traceId: 'tr_dsh_e2e',
      messages: [
        { role: 'user', content: '请列出可用 Bot，派研究员核对平台 MCP 兼容性，再汇总结果。' },
      ],
      memory: { facts: [{ topic: 'preference', content: '偏好简洁中文回答', priority: 8 }], projects: [] },
      summary: '此前讨论过平台 Bot 架构。',
    }),
  });
  console.log('[invoke] status', response.status, 'content-type', response.headers.get('content-type'));
  const raw = await response.text();
  writeFileSync(join(outDir, 'sse.txt'), raw, 'utf8');
  const events = raw
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.startsWith('event:'))
    .map((block) => {
      const lines = block.split('\n');
      const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
      const dataLine = lines.find((line) => line.startsWith('data:'))?.slice(5).trim() ?? '{}';
      let data = dataLine;
      try { data = JSON.parse(dataLine); } catch { /* keep raw */ }
      return { event, data };
    });
  const deltas = events.filter((e) => e.event === 'delta').map((e) => String(e.data.text ?? ''));
  const done = events.find((e) => e.event === 'done');
  const approval = events.find((e) => e.event === 'approval');
  const errors = events.filter((e) => e.event === 'error');
  console.log('[sse] events=', events.map((e) => e.event).join(','));
  console.log('[sse] delta text=', JSON.stringify(deltas.join('')));
  console.log('[sse] approval=', JSON.stringify(approval?.data ?? null));
  console.log('[sse] done=', JSON.stringify(done?.data ?? null), 'errors=', JSON.stringify(errors));
  console.log('[orch] calls=', JSON.stringify(orchCalls.map((c) => `${c.method} ${c.path}`)));
  console.log('[memory] calls=', JSON.stringify(memoryCalls.map((c) => `${c.method} ${c.path}`)));
  console.log('[result] elapsedMs=', Date.now() - started);
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify({ health, events, orchCalls, memoryCalls, elapsedMs: Date.now() - started }, null, 2), 'utf8');

  const memoryWrite = memoryCalls.find((c) => c.method === 'POST' && c.path === '/facts');
  const memorySearch = memoryCalls.find((c) => c.method === 'GET' && c.path === '/facts');
  const pass =
    response.status === 200 &&
    done !== undefined &&
    errors.length === 0 &&
    approval?.data?.approvalId === 'ap_e2e_1' &&
    deltas.join('').includes('平台 MCP 工具链已完成') &&
    orchCalls.some((c) => c.path === '/internal/bots') &&
    orchCalls.some((c) => c.path === '/internal/bots/dispatch') &&
    orchCalls.some((c) => c.path === '/internal/workers/wr_e2e_1') &&
    orchCalls.some((c) => c.path === '/internal/approvals') &&
    memoryWrite !== undefined &&
    memoryWrite.hasMainToken === true &&
    memoryWrite.hasInternalToken === true &&
    memoryWrite.body.content === '用户旅游不喜欢早起（E2E 写入）' &&
    memorySearch !== undefined;
  console.log(pass ? 'E2E_PASS' : 'E2E_FAIL');
  if (!pass) exitCode = 1;
} catch (error) {
  console.error('E2E_ERROR', error instanceof Error ? error.stack : error);
  exitCode = 1;
} finally {
  await new Promise((resolvePromise) => memoryServer.close(resolvePromise));
  await new Promise((resolvePromise) => orchServer.close(resolvePromise));
  cleanup();
  // Give child processes a moment to release handles before the parent exits.
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 800));
  writeFileSync(join(outDir, 'main.log'), logs.main, 'utf8');
  writeFileSync(join(outDir, 'llm.log'), logs.llm, 'utf8');
  process.exitCode = exitCode;
}

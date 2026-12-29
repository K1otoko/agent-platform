// DSH Bot E2E (no real model, no real browser/execution host, local test DB only):
// real DshBotRuntime + real DSH SDK + real worker capability token + real
// execution MCP server (file_read only, least-privilege tool list) + fake model.
// Covers: success output/cleanup/tool visibility, in-flight timeout, cancellation.
//
// Usage:
//   pnpm build
//   $env:DSH_E2E_DATABASE_URL='postgresql://postgres@127.0.0.1:55432/agent_test'
//   pnpm dsh:bot-e2e
// The database URL must point at a loopback host; the script writes and deletes
// its own e2e rows only.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const outDir = join(repo, '.tmp', 'dsh-e2e', 'bot-out');
mkdirSync(outDir, { recursive: true });
const PORT_BASE = Number(process.env.DSH_E2E_BOT_PORT_BASE ?? 7560);
if (!Number.isInteger(PORT_BASE) || PORT_BASE < 1024 || PORT_BASE > 65000) {
  throw new Error('DSH_E2E_BOT_PORT_BASE must be an integer between 1024 and 65000');
}
const MCP_PORT = PORT_BASE;
const LLM_PORT = PORT_BASE + 1;
const MCP_SECRET = 'mcp-e2e-secret-0123456789';
const DATABASE_URL = process.env.DSH_E2E_DATABASE_URL ?? '';
if (DATABASE_URL === '') throw new Error('DSH_E2E_DATABASE_URL is required (loopback test database only)');
const dbHost = new URL(DATABASE_URL).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(dbHost)) {
  throw new Error(`DSH_E2E_DATABASE_URL must point at loopback (got host ${dbHost}); refusing to write to a non-local database`);
}
const runsDir = join(repo, '.tmp', 'dsh-e2e', 'bot-runs');
const workDir = join(repo, '.tmp', 'dsh-e2e', 'bot-mcp-work');
rmSync(runsDir, { recursive: true, force: true });
rmSync(workDir, { recursive: true, force: true });
mkdirSync(runsDir, { recursive: true });
mkdirSync(workDir, { recursive: true });
writeFileSync(join(workDir, 'note.txt'), 'hello from execution MCP E2E', 'utf8');

const BOT_ID = 'dsh-e2e-bot';
const RUN_SUCCESS = 'wr_dsh_e2e_success';
const RUN_TIMEOUT = 'wr_dsh_e2e_timeout';
const RUN_CANCEL = 'wr_dsh_e2e_cancel';
const children = [];
const learnedTools = [];
let llmLog = '';

function startLlm() {
  const env = {
    ...process.env,
    FAKE_LLM_PORT: String(LLM_PORT),
    DEEPSEEK_API_KEY: 'sk-test-placeholder-not-a-real-key',
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${LLM_PORT}`,
    TZ: 'UTC',
  };
  const child = spawn(process.execPath, [join(here, 'fake-llm-bot.mjs')], {
    cwd: repo,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push(child);
  child.stderr.on('data', (chunk) => {
    const text = String(chunk);
    llmLog += text;
    for (const line of text.split(/\r?\n/u)) {
      const match = /tools=(\[.*\]) slow=/u.exec(line);
      if (match !== null) {
        try { learnedTools.push(JSON.parse(match[1])); } catch { /* ignore */ }
      }
    }
  });
}

function writeLog(name, text) {
  writeFileSync(join(outDir, name), text, 'utf8');
}

let db;
let mcp;
let mcpServer;
let exitCode = 0;
const results = {};

try {
  startLlm();
  await new Promise((resolvePromise, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (llmLog.includes('listening on')) {
        clearInterval(timer);
        resolvePromise(undefined);
      } else if (Date.now() - started > 20000) {
        clearInterval(timer);
        reject(new Error(`fake LLM did not start: ${llmLog}`));
      }
    }, 100);
  });

  const { createDb } = await import('../../packages/db/dist/index.js');
  const { createMcpHttpApp } = await import('../../mcp-server/dist/http.js');
  const { DshBotRuntime } = await import('../../apps/worker/dist/dsh-bot.js');
  db = createDb(DATABASE_URL);

  // Real execution MCP app with a real worker-capability auth check.
  mcp = createMcpHttpApp({
    config: {
      port: MCP_PORT,
      workDir,
      browserProfileDir: join(outDir, 'chrome-profile'),
      browserConcurrency: 1,
      browserHeadless: true,
      allowPrivateNetwork: false,
      capabilitySecret: MCP_SECRET,
      orchestratorUrl: 'http://127.0.0.1:1',
      approvalVerifyToken: 'approval-verify-e2e',
      shellAllowlist: [],
      logLevel: 'silent',
    },
  });
  mcpServer = mcp.app.listen(MCP_PORT, '127.0.0.1');
  await new Promise((resolvePromise) => mcpServer.once('listening', resolvePromise));

  // Isolated e2e rows; only this script's ids are touched.
  await db.workerRun.deleteMany({ where: { id: { in: [RUN_SUCCESS, RUN_TIMEOUT, RUN_CANCEL] } } });
  await db.botDefinition.delete({
    where: { id: BOT_ID },
  }).catch(() => undefined);
  await db.botDefinition.create({
    data: {
      id: BOT_ID,
      name: 'DSH E2E Bot',
      role: '文件读取 E2E',
      description: '只允许读取文件并总结。',
      capabilities: ['file_read'],
      runtime: 'dsh',
      runtimeConfig: { provider: 'deepseek-official', model: 'deepseek-flash' },
      allowedTools: ['file_read', 'file_write'],
      memoryPolicy: 'none',
      approvalPolicy: 'platform-gated',
      limits: { timeoutMs: 120000, maxConcurrent: 1 },
      enabled: true,
    },
  });

  const createRun = async (id, task, timeoutMs, traceId) =>
    db.workerRun.create({
      data: {
        id,
        userId: 'owner',
        conversationId: 'conv_bot_e2e',
        botId: BOT_ID,
        runtime: 'dsh',
        depth: 1,
        task,
        context: 'E2E 上下文：仅用于本地协议联调。',
        model: 'dsh:deepseek-flash',
        allowedTools: ['file_read', 'file_write'],
        status: 'pending',
        input: { allowedTools: ['file_read', 'file_write'], expectedOutput: '说明 note.txt 的内容' },
        timeoutMs,
        traceId,
      },
    });

  const runtime = new DshBotRuntime({
    db,
    env: {
      ...process.env,
      DEEPSEEK_API_KEY: 'sk-test-placeholder-not-a-real-key',
      DEEPSEEK_BASE_URL: `http://127.0.0.1:${LLM_PORT}`,
      DSH_BOT_PATCH: join(repo, 'apps', 'worker', 'dsh', 'bot-restricted.yml'),
      DSH_BOT_RUNS_DIR: runsDir,
      DSH_BOT_MODEL: 'deepseek-flash',
      DSH_BOT_INITIALIZE_TIMEOUT_MS: '60000',
      DSH_BOT_TIME_ZONE: 'UTC',
    },
    mcp: { url: `http://127.0.0.1:${MCP_PORT}/mcp`, capabilitySecret: MCP_SECRET },
    maxOutputTokens: 2000,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });

  // 1) Success: file_read -> final answer, least-privilege tool visibility, cleanup.
  await createRun(RUN_SUCCESS, '读取 note.txt 并汇报内容。', 120000, 'tr_dsh_bot_e2e_success');
  const successStarted = Date.now();
  await runtime.run(RUN_SUCCESS);
  const success = await db.workerRun.findUniqueOrThrow({ where: { id: RUN_SUCCESS } });
  results.success = {
    status: success.status,
    output: success.output,
    errorCode: success.errorCode,
    errorMessage: success.errorMessage,
    elapsedMs: Date.now() - successStarted,
    runDirExists: existsSync(join(runsDir, RUN_SUCCESS)),
    toolsSeenByModel: learnedTools[0] ?? null,
  };
  console.log('[success]', JSON.stringify(results.success));
  if (success.status !== 'succeeded') throw new Error(`success run status=${success.status} error=${success.errorCode}:${success.errorMessage}`);
  const output = success.output;
  if (typeof output !== 'object' || output === null) throw new Error('success run has no output');
  if (!String(output.text ?? '').includes('hello from execution MCP E2E')) throw new Error(`unexpected output text: ${JSON.stringify(output.text)}`);
  if (output.truncated !== false || !Array.isArray(output.artifacts) || output.artifacts.length !== 0) throw new Error('unexpected output shape');
  if (!(output.usage?.input > 0) || !(output.usage?.output > 0)) throw new Error('usage was not accumulated');
  if (results.success.runDirExists) throw new Error('per-run directory was not cleaned up');
  const firstTools = results.success.toolsSeenByModel;
  const expectedTools = ['mcp__execution__file_read', 'mcp__execution__file_write'];
  if (firstTools === null || firstTools.length !== expectedTools.length || [...firstTools].sort().join(',') !== [...expectedTools].sort().join(',')) {
    throw new Error(`model saw unexpected tool list: ${JSON.stringify(firstTools)}`);
  }
  if (firstTools.some((tool) => tool.startsWith('mcp__platform__') || /click|shell|submit|delete/u.test(tool))) {
    throw new Error(`model saw forbidden tools: ${JSON.stringify(firstTools)}`);
  }

  // 2) Timeout: the fake model hangs; runtime must close the harness and record timeout.
  await createRun(RUN_TIMEOUT, 'SLOW_STREAM 请一直等待模型输出。', 7000, 'tr_dsh_bot_e2e_timeout');
  const timeoutStarted = Date.now();
  await runtime.run(RUN_TIMEOUT);
  const timedOut = await db.workerRun.findUniqueOrThrow({ where: { id: RUN_TIMEOUT } });
  results.timeout = {
    status: timedOut.status,
    errorCode: timedOut.errorCode,
    errorMessage: timedOut.errorMessage,
    elapsedMs: Date.now() - timeoutStarted,
    runDirExists: existsSync(join(runsDir, RUN_TIMEOUT)),
  };
  console.log('[timeout]', JSON.stringify(results.timeout));
  if (timedOut.status !== 'timeout' || timedOut.errorCode !== 'WORKER_TIMEOUT') {
    throw new Error(`timeout run expected status=timeout code=WORKER_TIMEOUT, got ${timedOut.status}/${timedOut.errorCode}`);
  }
  if (results.timeout.runDirExists) throw new Error('timeout run directory was not cleaned up');

  // 3) Cancel: set the DB status to cancelled while the model is hanging; the
  // runtime's poll must close the harness and leave the cancelled state intact.
  await createRun(RUN_CANCEL, 'HOLD_STREAM 等待取消。', 30000, 'tr_dsh_bot_e2e_cancel');
  const cancelStarted = Date.now();
  const cancelPromise = runtime.run(RUN_CANCEL);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 3000));
  await db.workerRun.updateMany({ where: { id: RUN_CANCEL, status: { in: ['pending', 'running'] } }, data: { status: 'cancelled', finishedAt: new Date() } });
  await Promise.race([
    cancelPromise,
    new Promise((_resolve, reject) => setTimeout(() => reject(new Error('cancel run did not finish within 15s')), 15000)),
  ]);
  const cancelled = await db.workerRun.findUniqueOrThrow({ where: { id: RUN_CANCEL } });
  results.cancel = {
    status: cancelled.status,
    errorCode: cancelled.errorCode,
    errorMessage: cancelled.errorMessage,
    elapsedMs: Date.now() - cancelStarted,
    runDirExists: existsSync(join(runsDir, RUN_CANCEL)),
  };
  console.log('[cancel]', JSON.stringify(results.cancel));
  if (cancelled.status !== 'cancelled') throw new Error(`cancel run status=${cancelled.status}`);
  if (results.cancel.runDirExists) throw new Error('cancel run directory was not cleaned up');

  writeLog('summary.json', JSON.stringify({ results, learnedTools }, null, 2));
  console.log('BOT_E2E_PASS');
} catch (error) {
  console.error('BOT_E2E_ERROR', error instanceof Error ? error.stack : error);
  exitCode = 1;
  writeLog('summary.json', JSON.stringify({ results, learnedTools, error: String(error) }, null, 2));
} finally {
  writeLog('fake-llm.log', llmLog);
  for (const child of children) {
    try { child.kill(); } catch { /* ignore */ }
  }
  if (mcpServer !== undefined) await new Promise((resolvePromise) => mcpServer.close(resolvePromise));
  if (mcp !== undefined) await mcp.close().catch(() => undefined);
  if (db !== undefined) {
    try {
      await db.workerRun.deleteMany({ where: { id: { in: [RUN_SUCCESS, RUN_TIMEOUT, RUN_CANCEL] } } });
      await db.botDefinition.delete({ where: { id: BOT_ID } }).catch(() => undefined);
      await db.$disconnect();
    } catch { /* ignore cleanup errors */ }
  }
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  process.exitCode = exitCode;
}

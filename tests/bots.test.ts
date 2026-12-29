import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HeuristicMockProvider, ScriptedLlmProvider } from '@agent-platform/llm';
import { MemoryClient } from '@agent-platform/memory-client';
import { isWorkerCallableTool, signMainToolsToken } from '@agent-platform/shared';
import { createMainApp } from '../apps/main-agent/dist/app.js';
import { executeMainTool, type MainToolOptions, type ToolContext } from '../apps/main-agent/dist/tools.js';
import { createOrchestrator, type OrchestratorInstance } from '../apps/orchestrator/dist/app.js';
import type { BotDto } from '../apps/orchestrator/dist/bot-service.js';
import type { OrchestratorConfig } from '../apps/orchestrator/dist/config.js';
import { reapStaleWorkerRuns } from '../apps/orchestrator/dist/worker-reaper.js';
import type { WorkerDto, WorkerQueue } from '../apps/orchestrator/dist/worker-service.js';
import type { Db } from '../packages/db/dist/index.js';
import { jsonRequest, makeDb, resetDb, startApp, waitFor, type RunningApp } from './helpers/db.js';

const INTERNAL = 'internal-token-bots-v1';
const JWT_SECRET = 'jwt-secret-bots-v1-1234567890';
const MAIN_MCP_SECRET = 'main-mcp-secret-bots-v1-1234567890';
const PASS = 'admin-pass-bots-v1';
const DSH_ALLOWED_TOOLS = ['browser_open', 'browser_snapshot', 'browser_scroll', 'browser_close', 'file_read'];
const ALL_TOOL_NAMES = ['memory_search', 'memory_write', 'list_bots', 'dispatch_bot', 'wait_bots', 'cancel_bot', 'request_approval'];

/** Keeps runs pending forever so dispatch/limit semantics can be asserted deterministically. */
class FakeWorkerQueue implements WorkerQueue {
  enqueued: string[] = [];
  cancelled: string[] = [];

  async enqueue(runId: string): Promise<void> {
    this.enqueued.push(runId);
  }

  async cancel(runId: string): Promise<void> {
    this.cancelled.push(runId);
  }

  async close(): Promise<void> {
    // Nothing to drain: the fake queue never executes runs.
  }
}

/**
 * tests/helpers/db.ts resetDb() truncates bot_definition, so re-create the two
 * migration seed rows (identical to prisma/migrations/20261230000000_bot_registry)
 * after every reset. upsert keeps this idempotent if resetDb() later re-seeds itself.
 */
const SEEDED_BOTS = [
  {
    id: 'dsh-researcher',
    name: 'DSH 调研 Bot',
    role: '网页调研与信息整理',
    description: '负责网页搜索、只读浏览器调研、比价与资料整理；不做点击、填表、提交或外部副作用动作。',
    capabilities: ['browser', 'research', 'web_research', 'price', 'travel'],
    runtime: 'dsh',
    runtimeConfig: { provider: 'deepseek-official', model: '' },
    skillRefs: [],
    allowedTools: DSH_ALLOWED_TOOLS,
    environmentProfile: 'execution-mcp',
    memoryPolicy: 'none',
    approvalPolicy: 'platform-gated',
    limits: { timeoutMs: 300000, maxConcurrent: 1 },
    enabled: true,
  },
  {
    id: 'api-fast',
    name: 'API 快速 Bot',
    role: '轻量总结与分类',
    description: '适合短文本总结、分类等不需要 Agent 工具循环的轻量任务；也是旧 Worker 链路的回退实现。',
    capabilities: ['summarize', 'classify'],
    runtime: 'api',
    runtimeConfig: { model: 'mock:worker' },
    skillRefs: [],
    allowedTools: [],
    environmentProfile: null,
    memoryPolicy: 'none',
    approvalPolicy: 'platform-gated',
    limits: { timeoutMs: 120000, maxConcurrent: 2 },
    enabled: true,
  },
];

function errorCode(body: unknown): string | undefined {
  return (body as { error?: { code?: string } }).error?.code;
}

function apiBotBody(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `API Bot ${id}`,
    role: '轻量总结与分类',
    description: 'Test-only API bot for tests/bots.test.ts.',
    capabilities: ['summarize'],
    runtime: 'api',
    runtimeConfig: { model: 'mock:worker' },
    allowedTools: ['file_read', 'browser_open'],
    limits: { timeoutMs: 5000, maxConcurrent: 5 },
    ...overrides,
  };
}

interface McpBody {
  result?: {
    tools?: { name: string }[];
    content?: { type?: string; text?: string }[];
    isError?: boolean;
  };
  error?: { code?: number | string; message?: string };
}

describe('V1 Bot registry, dispatch and Main tool wiring', () => {
  let db: Db;
  let fakeQueue: FakeWorkerQueue;
  let orchestrator: OrchestratorInstance;
  let orchApp: RunningApp;
  let bullmqOrchestrator: OrchestratorInstance;
  let bullmqApp: RunningApp;
  let mainApp: RunningApp;
  const mcpProvider = new ScriptedLlmProvider([{ text: '慢回复', delayMs: 2000 }], 'mock:main');

  beforeAll(async () => {
    db = await makeDb();
    fakeQueue = new FakeWorkerQueue();
    const baseConfig: OrchestratorConfig = {
      port: 0,
      databaseUrl: '',
      redisUrl: undefined,
      queueDriver: 'inline',
      internalToken: INTERNAL,
      jwtSecret: JWT_SECRET,
      adminUserId: 'owner',
      adminPassword: PASS,
      adminPasswordHash: undefined,
      mainAgentUrl: 'http://127.0.0.1:1',
      memoryServiceUrl: 'http://127.0.0.1:1',
      mcpUrl: undefined,
      mcpCapabilitySecret: 'capability-secret-bots-v1-123456',
      approvalVerifyToken: 'verify-token-bots-v1',
      workerDefaultModel: 'mock:worker',
      workerMaxConcurrent: 32,
      workerDefaultTimeoutMs: 180000,
      workerMaxDepth: 2,
      approvalTtlMs: 30 * 60_000,
      approvalMaxPending: 3,
      summarizeMessageThreshold: 40,
      summarizeTokenThreshold: 12000,
      summarizeBatch: 20,
      summarizerModelId: 'mock:summary',
      eventTtlMs: 600_000,
      logLevel: 'silent',
    };
    const env = { ...process.env, MAIN_PROVIDER: 'mock', MAIN_MODEL: 'main' };
    const summarizerProvider = new HeuristicMockProvider('mock:summary', 'summary');

    // queueDriver 'inline' + injected fake queue: no Redis, runs stay pending.
    orchestrator = createOrchestrator({ db, config: baseConfig, env, summarizerProvider, workerQueue: fakeQueue });
    orchApp = await startApp(orchestrator.app);

    // Same fake queue, but bullmq config: allowed to accept DSH bot dispatch (no Redis needed).
    bullmqOrchestrator = createOrchestrator({
      db,
      config: { ...baseConfig, queueDriver: 'bullmq', redisUrl: 'redis://127.0.0.1:1' },
      env,
      summarizerProvider,
      workerQueue: fakeQueue,
    });
    bullmqApp = await startApp(bullmqOrchestrator.app);

    mainApp = await startApp(
      createMainApp({
        config: {
          port: 0,
          internalToken: INTERNAL,
          mainRuntime: 'api',
          memoryServiceUrl: 'http://127.0.0.1:1',
          memoryWriteToken: 'unused-main-write-token',
          orchestratorUrl: orchApp.url,
          mcpCapabilitySecret: MAIN_MCP_SECRET,
          modelId: 'mock:main',
          maxToolRounds: 8,
          workerWaitMs: 5000,
          logLevel: 'silent',
        },
        provider: mcpProvider,
      }),
    );
  });

  beforeEach(async () => {
    await resetDb(db);
    for (const bot of SEEDED_BOTS) {
      await db.botDefinition.upsert({ where: { id: bot.id }, update: {}, create: { ...bot } });
    }
    fakeQueue.enqueued = [];
    fakeQueue.cancelled = [];
  });

  afterAll(async () => {
    await bullmqApp.close();
    await bullmqOrchestrator.close();
    await orchApp.close();
    await orchestrator.close();
    await mainApp.close();
    await db.$disconnect();
  });

  async function login(): Promise<string> {
    const response = await jsonRequest<{ data: { token: string } }>(`${orchApp.url}/api/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ userId: 'owner', password: PASS }),
    });
    expect(response.status).toBe(200);
    return response.body.data.token;
  }

  async function createBotViaApi(token: string, id: string, overrides: Record<string, unknown> = {}): Promise<BotDto> {
    const response = await jsonRequest<{ data: BotDto }>(`${orchApp.url}/api/bots`, {
      method: 'POST',
      token,
      body: JSON.stringify(apiBotBody(id, overrides)),
    });
    expect(response.status).toBe(201);
    return response.body.data;
  }

  async function dispatchBot(
    body: Record<string, unknown>,
    target: RunningApp = orchApp,
  ): Promise<{ status: number; body: { data?: WorkerDto; error?: { code: string; message: string } } }> {
    return jsonRequest<{ data?: WorkerDto; error?: { code: string; message: string } }>(
      `${target.url}/internal/bots/dispatch`,
      {
        method: 'POST',
        internalToken: INTERNAL,
        body: JSON.stringify({ userId: 'owner', conversationId: 'conv_bot_test', task: '默认任务', ...body }),
      },
    );
  }

  async function insertRawBot(
    id: string,
    overrides: {
      runtime?: string;
      allowedTools?: string[];
      memoryPolicy?: string;
      approvalPolicy?: string;
      limits?: { timeoutMs?: number; maxConcurrent?: number };
    } = {},
  ): Promise<void> {
    await db.botDefinition.create({
      data: {
        id,
        name: `Raw ${id}`,
        role: 'Raw test bot',
        description: 'Inserted directly to simulate a tampered or legacy bot definition.',
        capabilities: [],
        runtime: overrides.runtime ?? 'api',
        runtimeConfig: { model: 'mock:worker' },
        skillRefs: [],
        allowedTools: overrides.allowedTools ?? [],
        environmentProfile: null,
        memoryPolicy: overrides.memoryPolicy ?? 'none',
        approvalPolicy: overrides.approvalPolicy ?? 'platform-gated',
        limits: overrides.limits ?? {},
        enabled: true,
      },
    });
  }

  it('requires a user JWT for the bot API and returns only public DTO fields for the seeded bots', async () => {
    const anonymous = await jsonRequest(`${orchApp.url}/api/bots`);
    expect(anonymous.status).toBe(401);
    const internalTokenAsBearer = await jsonRequest(`${orchApp.url}/api/bots`, { token: INTERNAL });
    expect(internalTokenAsBearer.status).toBe(401);

    const token = await login();
    const listed = await jsonRequest<{ data: BotDto[] }>(`${orchApp.url}/api/bots`, { token });
    expect(listed.status).toBe(200);
    const ids = listed.body.data.map((bot) => bot.id);
    expect(ids).toEqual(expect.arrayContaining(['dsh-researcher', 'api-fast']));
    expect(ids).toHaveLength(2);

    const dsh = listed.body.data.find((bot) => bot.id === 'dsh-researcher');
    expect(dsh).toMatchObject({
      id: 'dsh-researcher',
      runtime: 'dsh',
      provider: 'deepseek-official',
      model: null,
      memoryPolicy: 'none',
      approvalPolicy: 'platform-gated',
      environmentProfile: 'execution-mcp',
      enabled: true,
      allowedTools: DSH_ALLOWED_TOOLS,
      limits: { timeoutMs: 300000, maxConcurrent: 1 },
    });
    expect(dsh?.allowedTools.every((tool) => isWorkerCallableTool(tool))).toBe(true);
    expect(isWorkerCallableTool('browser_click')).toBe(false);

    const api = listed.body.data.find((bot) => bot.id === 'api-fast');
    expect(api).toMatchObject({
      id: 'api-fast',
      runtime: 'api',
      provider: null,
      model: 'mock:worker',
      memoryPolicy: 'none',
      approvalPolicy: 'platform-gated',
      enabled: true,
      allowedTools: [],
      limits: { timeoutMs: 120000, maxConcurrent: 2 },
    });

    // Public DTO only: prompt/runtimeConfig/skillRefs/outputSchema must never be serialized.
    for (const bot of listed.body.data) {
      expect(bot).not.toHaveProperty('systemPrompt');
      expect(bot).not.toHaveProperty('runtimeConfig');
      expect(bot).not.toHaveProperty('skillRefs');
      expect(bot).not.toHaveProperty('outputSchema');
    }
    const single = await jsonRequest<{ data: BotDto }>(`${orchApp.url}/api/bots/dsh-researcher`, { token });
    expect(single.status).toBe(200);
    expect(single.body.data).toMatchObject({ id: 'dsh-researcher', runtime: 'dsh' });
    expect(single.body.data).not.toHaveProperty('systemPrompt');
    const missing = await jsonRequest(`${orchApp.url}/api/bots/does-not-exist`, { token });
    expect(missing.status).toBe(404);
    expect(errorCode(missing.body)).toBe('NOT_FOUND');
  });

  it('validates bot create/update: duplicate ids, high-risk/unknown tools, unsupported runtimes and policy fields', async () => {
    const token = await login();
    const created = await jsonRequest<{ data: BotDto }>(`${orchApp.url}/api/bots`, {
      method: 'POST',
      token,
      body: JSON.stringify(
        apiBotBody('test-api-bot', {
          systemPrompt: 'internal prompt must not leak',
          limits: { timeoutMs: 5000, maxConcurrent: 5 },
        }),
      ),
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      id: 'test-api-bot',
      name: 'API Bot test-api-bot',
      runtime: 'api',
      provider: null,
      model: 'mock:worker',
      allowedTools: ['file_read', 'browser_open'],
      limits: { timeoutMs: 5000, maxConcurrent: 5 },
      enabled: true,
    });
    expect(created.body.data).not.toHaveProperty('systemPrompt');
    const row = await db.botDefinition.findUnique({ where: { id: 'test-api-bot' } });
    expect(row).not.toBeNull();
    expect(row?.runtime).toBe('api');
    expect(row?.systemPrompt).toBe('internal prompt must not leak');
    expect(row?.allowedTools).toEqual(['file_read', 'browser_open']);
    const listed = await jsonRequest<{ data: BotDto[] }>(`${orchApp.url}/api/bots`, { token });
    expect(listed.body.data.map((bot) => bot.id)).toContain('test-api-bot');

    const duplicate = await jsonRequest(`${orchApp.url}/api/bots`, {
      method: 'POST',
      token,
      body: JSON.stringify(apiBotBody('test-api-bot')),
    });
    expect(duplicate.status).toBe(409);
    expect(errorCode(duplicate.body)).toBe('CONFLICT');

    for (const [label, allowedTools] of [
      ['click', ['browser_click']],
      ['shell', ['shell_exec']],
      ['unknown', ['definitely_not_a_tool']],
      ['mixed', ['file_read', 'browser_submit']],
    ] as [string, string[]][]) {
      const rejected = await jsonRequest(`${orchApp.url}/api/bots`, {
        method: 'POST',
        token,
        body: JSON.stringify(apiBotBody(`bad-tool-${label}`, { allowedTools })),
      });
      expect(rejected.status).toBe(400);
      expect(errorCode(rejected.body)).toBe('VALIDATION_FAILED');
    }

    for (const runtime of ['codex', 'claude-code']) {
      const rejected = await jsonRequest(`${orchApp.url}/api/bots`, {
        method: 'POST',
        token,
        body: JSON.stringify(apiBotBody(`bad-runtime-${runtime}`, { runtime })),
      });
      expect(rejected.status).toBe(400);
      expect(errorCode(rejected.body)).toBe('VALIDATION_FAILED');
    }

    // memoryPolicy / approvalPolicy are not part of the strict API schema and cannot be raised.
    for (const [id, policy] of [
      ['bad-policy-memory', { memoryPolicy: 'read' }],
      ['bad-policy-approval', { approvalPolicy: 'none' }],
    ] as [string, Record<string, unknown>][]) {
      const rejected = await jsonRequest(`${orchApp.url}/api/bots`, {
        method: 'POST',
        token,
        body: JSON.stringify(apiBotBody(id, policy)),
      });
      expect(rejected.status).toBe(400);
      expect(errorCode(rejected.body)).toBe('VALIDATION_FAILED');
    }

    const badId = await jsonRequest(`${orchApp.url}/api/bots`, {
      method: 'POST',
      token,
      body: JSON.stringify(apiBotBody('Bad ID!')),
    });
    expect(badId.status).toBe(400);
    expect(errorCode(badId.body)).toBe('VALIDATION_FAILED');

    expect(await db.botDefinition.count({ where: { id: { startsWith: 'bad-' } } })).toBe(0);

    const patched = await jsonRequest<{ data: BotDto }>(`${orchApp.url}/api/bots/test-api-bot`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({
        name: 'Renamed API Bot',
        limits: { timeoutMs: 9000, maxConcurrent: 3 },
        systemPrompt: 'updated prompt',
      }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({
      id: 'test-api-bot',
      name: 'Renamed API Bot',
      limits: { timeoutMs: 9000, maxConcurrent: 3 },
      runtime: 'api',
      allowedTools: ['file_read', 'browser_open'],
    });
    expect(patched.body.data).not.toHaveProperty('systemPrompt');
    const updatedRow = await db.botDefinition.findUnique({ where: { id: 'test-api-bot' } });
    expect(updatedRow?.name).toBe('Renamed API Bot');
    expect(updatedRow?.limits).toEqual({ timeoutMs: 9000, maxConcurrent: 3 });
    expect(updatedRow?.systemPrompt).toBe('updated prompt');

    const missing = await jsonRequest(`${orchApp.url}/api/bots/does-not-exist`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ name: 'Nope' }),
    });
    expect(missing.status).toBe(404);
    expect(errorCode(missing.body)).toBe('NOT_FOUND');

    const badToolPatch = await jsonRequest(`${orchApp.url}/api/bots/test-api-bot`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ allowedTools: ['browser_click'] }),
    });
    expect(badToolPatch.status).toBe(400);
    expect(errorCode(badToolPatch.body)).toBe('VALIDATION_FAILED');

    const badRuntimePatch = await jsonRequest(`${orchApp.url}/api/bots/test-api-bot`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ runtime: 'codex' }),
    });
    expect(badRuntimePatch.status).toBe(400);
    expect(errorCode(badRuntimePatch.body)).toBe('VALIDATION_FAILED');

    const emptyPatch = await jsonRequest(`${orchApp.url}/api/bots/test-api-bot`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({}),
    });
    expect(emptyPatch.status).toBe(400);
    expect(errorCode(emptyPatch.body)).toBe('VALIDATION_FAILED');

    const unchanged = await db.botDefinition.findUnique({ where: { id: 'test-api-bot' } });
    expect(unchanged?.allowedTools).toEqual(['file_read', 'browser_open']);
    expect(unchanged?.runtime).toBe('api');
    expect(unchanged?.name).toBe('Renamed API Bot');
  });

  it('dispatches an API bot, persists botId/runtime/expectedOutput/allowedTools/traceId and clamps timeouts', async () => {
    const token = await login();
    await createBotViaApi(token, 'dispatch-api-bot', {
      runtimeConfig: { model: 'mock:worker' },
      systemPrompt: 'top secret bot prompt',
      limits: { timeoutMs: 5000, maxConcurrent: 5 },
    });

    const first = await dispatchBot({
      botId: 'dispatch-api-bot',
      task: '总结这段文字',
      context: '只总结第三段',
      expectedOutput: '三点摘要',
      timeoutMs: 1_800_000,
      conversationId: 'conv_dispatch',
      traceId: 'tr_bots_dispatch_fixed',
    });
    expect(first.status).toBe(201);
    const worker = first.body.data;
    expect(worker).toBeDefined();
    expect(worker?.workerId).toMatch(/^wr_/);
    expect(worker).toMatchObject({
      botId: 'dispatch-api-bot',
      runtime: 'api',
      status: 'pending',
      userId: 'owner',
      conversationId: 'conv_dispatch',
      task: '总结这段文字',
      model: 'mock:worker',
      allowedTools: ['file_read', 'browser_open'],
      timeoutMs: 5000,
      traceId: 'tr_bots_dispatch_fixed',
    });
    expect(JSON.stringify(worker)).not.toContain('top secret bot prompt');

    const row = await db.workerRun.findUnique({ where: { id: worker?.workerId ?? '' } });
    expect(row).not.toBeNull();
    expect(row).toMatchObject({
      botId: 'dispatch-api-bot',
      runtime: 'api',
      userId: 'owner',
      conversationId: 'conv_dispatch',
      status: 'pending',
      model: 'mock:worker',
      timeoutMs: 5000,
      traceId: 'tr_bots_dispatch_fixed',
    });
    expect(row?.allowedTools).toEqual(['file_read', 'browser_open']);
    expect(row?.input).toMatchObject({
      allowedTools: ['file_read', 'browser_open'],
      context: '只总结第三段',
      expectedOutput: '三点摘要',
    });
    expect(fakeQueue.enqueued).toEqual([worker?.workerId]);
    const audit = await db.auditLog.findMany({ where: { traceId: 'tr_bots_dispatch_fixed', action: 'worker.create' } });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.payload).toMatchObject({ botId: 'dispatch-api-bot', runtime: 'api' });

    // A smaller caller timeout is preserved; omitted traceId is generated; bot timeout is the default.
    const second = await dispatchBot({
      botId: 'dispatch-api-bot',
      task: '短任务',
      timeoutMs: 250,
      conversationId: 'conv_dispatch',
    });
    expect(second.status).toBe(201);
    expect(second.body.data?.timeoutMs).toBe(250);
    const secondRow = await db.workerRun.findUnique({ where: { id: second.body.data?.workerId ?? '' } });
    expect(secondRow?.traceId).toMatch(/^tr_/);
    expect(secondRow?.traceId).not.toBe('tr_bots_dispatch_fixed');
    expect(secondRow?.input).not.toHaveProperty('expectedOutput');

    const third = await dispatchBot({ botId: 'dispatch-api-bot', task: '默认超时', conversationId: 'conv_dispatch' });
    expect(third.status).toBe(201);
    expect(third.body.data?.timeoutMs).toBe(5000);
    expect(await db.workerRun.count({ where: { botId: 'dispatch-api-bot' } })).toBe(3);
  });

  it('rejects dispatch for disabled, unknown and tampered raw bot definitions before creating any run', async () => {
    const token = await login();
    await createBotViaApi(token, 'disabled-bot', { enabled: false, allowedTools: [] });
    await createBotViaApi(token, 'toggle-bot', { allowedTools: [] });
    const toggledOff = await jsonRequest<{ data: BotDto }>(`${orchApp.url}/api/bots/toggle-bot`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggledOff.status).toBe(200);
    expect(toggledOff.body.data.enabled).toBe(false);

    for (const botId of ['disabled-bot', 'toggle-bot', 'ghost-bot']) {
      const rejected = await dispatchBot({ botId, task: '不应派发' });
      expect(rejected.status).toBe(404);
      expect(errorCode(rejected.body)).toBe('NOT_FOUND');
    }

    // Tampered rows bypass POST /api/bots validation, so dispatch must re-validate from the DB.
    await insertRawBot('raw-high-risk', { allowedTools: ['browser_click', 'file_read'] });
    await insertRawBot('raw-unknown-tool', { allowedTools: ['definitely_not_a_tool'] });
    await insertRawBot('raw-codex-runtime', { runtime: 'codex' });
    await insertRawBot('raw-memory-policy', { memoryPolicy: 'read' });
    await insertRawBot('raw-approval-policy', { approvalPolicy: 'none' });
    for (const botId of [
      'raw-high-risk',
      'raw-unknown-tool',
      'raw-codex-runtime',
      'raw-memory-policy',
      'raw-approval-policy',
    ]) {
      const rejected = await dispatchBot({ botId, task: '不应派发' });
      expect(rejected.status).toBe(400);
      expect(errorCode(rejected.body)).toBe('VALIDATION_FAILED');
    }

    expect(await db.workerRun.count()).toBe(0);
    expect(fakeQueue.enqueued).toEqual([]);
    expect(await db.auditLog.count({ where: { action: 'worker.create' } })).toBe(0);
  });

  it('rejects DSH bot dispatch with 400 under queueDriver inline and leaves no orphan worker_run', async () => {
    const rejected = await dispatchBot({
      botId: 'dsh-researcher',
      task: '调研某个公开网页',
      conversationId: 'conv_inline',
      traceId: 'tr_bots_inline_guard',
    });
    expect(rejected.status).toBe(400);
    expect(errorCode(rejected.body)).toBe('VALIDATION_FAILED');
    expect(rejected.body.error?.message).toContain('QUEUE_DRIVER=bullmq');
    // Guard must fire before workers.create: no pending row, no enqueue, no audit entry.
    expect(await db.workerRun.count()).toBe(0);
    expect(fakeQueue.enqueued).toEqual([]);
    expect(await db.auditLog.count({ where: { action: 'worker.create' } })).toBe(0);
  });

  it('accepts DSH bot dispatch under queueDriver bullmq and persists runtime dsh, model, limits and expectedOutput', async () => {
    const created = await dispatchBot(
      {
        botId: 'dsh-researcher',
        task: '调研某个公开网页',
        context: '只看官网',
        expectedOutput: '三点摘要',
        conversationId: 'conv_dsh',
        traceId: 'tr_bots_dsh_bullmq',
      },
      bullmqApp,
    );
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      botId: 'dsh-researcher',
      runtime: 'dsh',
      status: 'pending',
      model: 'dsh:default',
      allowedTools: DSH_ALLOWED_TOOLS,
      timeoutMs: 300000,
      traceId: 'tr_bots_dsh_bullmq',
    });
    const row = await db.workerRun.findUnique({ where: { id: created.body.data?.workerId ?? '' } });
    expect(row).toMatchObject({
      botId: 'dsh-researcher',
      runtime: 'dsh',
      status: 'pending',
      model: 'dsh:default',
      traceId: 'tr_bots_dsh_bullmq',
      timeoutMs: 300000,
    });
    expect(row?.allowedTools).toEqual(DSH_ALLOWED_TOOLS);
    expect(row?.input).toMatchObject({
      allowedTools: DSH_ALLOWED_TOOLS,
      context: '只看官网',
      expectedOutput: '三点摘要',
    });
    expect(fakeQueue.enqueued).toEqual([created.body.data?.workerId]);
  });

  it('enforces bot.limits.maxConcurrent per bot and releases it when the limit is raised', async () => {
    const token = await login();
    await createBotViaApi(token, 'limited-bot', { allowedTools: [], limits: { timeoutMs: 60000, maxConcurrent: 1 } });
    await createBotViaApi(token, 'other-bot', { allowedTools: [], limits: { timeoutMs: 60000, maxConcurrent: 1 } });

    const first = await dispatchBot({ botId: 'limited-bot', task: '第一个任务', conversationId: 'conv_conc' });
    expect(first.status).toBe(201);
    expect(first.body.data?.status).toBe('pending');

    const second = await dispatchBot({ botId: 'limited-bot', task: '第二个任务', conversationId: 'conv_conc' });
    expect(second.status).toBe(429);
    expect(errorCode(second.body)).toBe('WORKER_LIMIT');
    expect(await db.workerRun.count({ where: { botId: 'limited-bot' } })).toBe(1);

    // A different bot has its own budget and is not blocked by limited-bot.
    const other = await dispatchBot({ botId: 'other-bot', task: '另一个 Bot 的任务', conversationId: 'conv_conc' });
    expect(other.status).toBe(201);

    const raised = await jsonRequest<{ data: BotDto }>(`${orchApp.url}/api/bots/limited-bot`, {
      method: 'PATCH',
      token,
      body: JSON.stringify({ limits: { timeoutMs: 60000, maxConcurrent: 2 } }),
    });
    expect(raised.status).toBe(200);
    const third = await dispatchBot({ botId: 'limited-bot', task: '第三个任务', conversationId: 'conv_conc' });
    expect(third.status).toBe(201);
    expect(await db.workerRun.count({ where: { botId: 'limited-bot' } })).toBe(2);
    expect(await db.workerRun.count({ where: { botId: 'other-bot' } })).toBe(1);
  });

  it('serializes parallel dispatch admission so per-bot maxConcurrent cannot be exceeded', async () => {
    const token = await login();
    await createBotViaApi(token, 'race-bot', { allowedTools: [], limits: { timeoutMs: 60000, maxConcurrent: 1 } });
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        dispatchBot({ botId: 'race-bot', task: `并发任务 ${index}`, conversationId: 'conv_race' }),
      ),
    );
    const statuses = results.map((result) => result.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
    expect(results.filter((result) => result.status === 429).every((result) => errorCode(result.body) === 'WORKER_LIMIT')).toBe(true);
    expect(await db.workerRun.count({ where: { botId: 'race-bot' } })).toBe(1);
    expect(fakeQueue.enqueued).toHaveLength(1);
  });

  it('reaps stale pending/running runs so a crashed worker cannot pin bot concurrency forever', async () => {
    const token = await login();
    await createBotViaApi(token, 'reaper-bot', { allowedTools: [], limits: { timeoutMs: 1000, maxConcurrent: 1 } });
    const first = await dispatchBot({ botId: 'reaper-bot', task: '排队过久的旧任务', conversationId: 'conv_reap' });
    expect(first.status).toBe(201);
    const firstId = first.body.data?.workerId ?? '';
    await db.workerRun.update({ where: { id: firstId }, data: { createdAt: new Date(Date.now() - 31 * 60_000) } });
    expect((await dispatchBot({ botId: 'reaper-bot', task: '被旧任务阻塞', conversationId: 'conv_reap' })).status).toBe(429);

    const pendingReap = await reapStaleWorkerRuns(db, { now: new Date() });
    expect(pendingReap.reaped).toContainEqual({ runId: firstId, from: 'pending' });
    const pendingRow = await db.workerRun.findUnique({ where: { id: firstId } });
    expect(pendingRow?.status).toBe('timeout');
    expect(pendingRow?.errorCode).toBe('WORKER_TIMEOUT');
    const pendingAudit = await db.auditLog.findMany({ where: { target: firstId, action: 'worker.transition' } });
    expect(pendingAudit.some((entry) => entry.actor === 'system:worker-reaper')).toBe(true);

    const second = await dispatchBot({ botId: 'reaper-bot', task: '运行中崩溃的旧任务', conversationId: 'conv_reap' });
    expect(second.status).toBe(201);
    const secondId = second.body.data?.workerId ?? '';
    await db.workerRun.update({
      where: { id: secondId },
      data: { status: 'running', startedAt: new Date(Date.now() - 5 * 60_000), timeoutMs: 1000 },
    });
    const runningReap = await reapStaleWorkerRuns(db, { now: new Date() });
    expect(runningReap.reaped).toContainEqual({ runId: secondId, from: 'running' });
    const runningRow = await db.workerRun.findUnique({ where: { id: secondId } });
    expect(runningRow?.status).toBe('timeout');
    expect(runningRow?.errorMessage).toContain('without a terminal update');

    const third = await dispatchBot({ botId: 'reaper-bot', task: '回收后恢复派发', conversationId: 'conv_reap' });
    expect(third.status).toBe(201);
  });

  it('guards the internal bot catalog and returns only enabled, safe bots to the Main list_bots tool', async () => {
    const token = await login();
    await createBotViaApi(token, 'hidden-bot', {
      enabled: false,
      systemPrompt: 'hidden secret prompt',
      allowedTools: [],
    });

    expect((await jsonRequest(`${orchApp.url}/internal/bots`)).status).toBe(401);
    expect(
      (await jsonRequest(`${orchApp.url}/internal/bots`, { internalToken: 'wrong-internal-token' })).status,
    ).toBe(401);

    const catalog = await jsonRequest<{ data: BotDto[] }>(`${orchApp.url}/internal/bots`, { internalToken: INTERNAL });
    expect(catalog.status).toBe(200);
    const ids = catalog.body.data.map((bot) => bot.id);
    expect(ids).toEqual(expect.arrayContaining(['api-fast', 'dsh-researcher']));
    expect(ids).not.toContain('hidden-bot');
    for (const bot of catalog.body.data) {
      expect(bot).not.toHaveProperty('systemPrompt');
      expect(bot).not.toHaveProperty('runtimeConfig');
    }
    expect(JSON.stringify(catalog.body.data)).not.toContain('hidden secret prompt');

    const memory = new MemoryClient({ baseUrl: 'http://127.0.0.1:1', internalToken: 'unused' });
    const options: MainToolOptions = {
      memory,
      orchestratorUrl: orchApp.url,
      internalToken: INTERNAL,
      workerWaitMs: 5000,
    };
    const emitted: unknown[] = [];
    const ctx: ToolContext = {
      userId: 'owner',
      conversationId: 'conv_bot_tools',
      traceId: 'tr_bots_list_tool',
      emit: (event) => {
        emitted.push(event);
      },
    };
    const listed = await executeMainTool({ id: 'call_list_bots', name: 'list_bots', args: {} }, options, ctx);
    expect(listed.ok).toBe(true);
    const bots = (listed.data as { bots: Record<string, unknown>[] }).bots;
    const toolIds = bots.map((bot) => bot.id);
    expect(toolIds).toEqual(expect.arrayContaining(['api-fast', 'dsh-researcher']));
    expect(toolIds).not.toContain('hidden-bot');
    for (const bot of bots) {
      expect(bot).not.toHaveProperty('systemPrompt');
      expect(bot).not.toHaveProperty('runtimeConfig');
      expect(bot).not.toHaveProperty('outputSchema');
    }
    expect(emitted).toEqual([]);
  });

  it('binds dispatch_bot/wait_bots/cancel_bot to the Main turn user and returns only safe run fields', async () => {
    const memory = new MemoryClient({ baseUrl: 'http://127.0.0.1:1', internalToken: 'unused' });
    const options: MainToolOptions = {
      memory,
      orchestratorUrl: orchApp.url,
      internalToken: INTERNAL,
      workerWaitMs: 5000,
    };
    const emitted: unknown[] = [];
    const ctx: ToolContext = {
      userId: 'owner',
      conversationId: 'conv_bot_tools',
      traceId: 'tr_bots_dispatch_tool',
      emit: (event) => {
        emitted.push(event);
      },
    };

    const dispatched = await executeMainTool(
      {
        id: 'call_dispatch_bot',
        name: 'dispatch_bot',
        args: { botId: 'api-fast', task: '总结一下', expectedOutput: '一句话摘要', timeoutMs: 1000 },
      },
      options,
      ctx,
    );
    expect(dispatched.ok).toBe(true);
    const run = dispatched.data as {
      runId: string;
      botId: string;
      runtime: string;
      status: string;
      timeoutMs: number;
    };
    expect(run).toMatchObject({ botId: 'api-fast', runtime: 'api', status: 'pending', timeoutMs: 1000 });
    expect(Object.keys(run).sort()).toEqual(['botId', 'runId', 'runtime', 'status', 'timeoutMs']);
    expect(emitted).toContainEqual({ type: 'status', stage: 'worker' });
    const row = await db.workerRun.findUnique({ where: { id: run.runId } });
    expect(row).toMatchObject({
      botId: 'api-fast',
      runtime: 'api',
      userId: 'owner',
      conversationId: 'conv_bot_tools',
      traceId: 'tr_bots_dispatch_tool',
      status: 'pending',
    });

    // Another user must not be able to wait on or cancel this run through Main tools.
    const intruder: ToolContext = { ...ctx, userId: 'intruder', emit: () => undefined };
    const crossUserWait = await executeMainTool(
      { id: 'call_cross_wait', name: 'wait_bots', args: { runIds: [run.runId], timeoutMs: 200 } },
      options,
      intruder,
    );
    expect(crossUserWait.ok).toBe(false);
    expect((crossUserWait as { error?: { code?: string } }).error?.code).toBe('FORBIDDEN_ACTOR');
    const crossUserCancel = await executeMainTool(
      { id: 'call_cross_cancel', name: 'cancel_bot', args: { runId: run.runId } },
      options,
      intruder,
    );
    expect(crossUserCancel.ok).toBe(false);
    expect((crossUserCancel as { error?: { code?: string } }).error?.code).toBe('FORBIDDEN_ACTOR');
    expect((await db.workerRun.findUnique({ where: { id: run.runId } }))?.status).toBe('pending');

    // The owning turn can wait (bounded) and then cancel; results contain no prompt/DTO secrets.
    const ownWait = await executeMainTool(
      { id: 'call_own_wait', name: 'wait_bots', args: { runIds: [run.runId], timeoutMs: 200 } },
      options,
      ctx,
    );
    expect(ownWait.ok).toBe(true);
    expect(ownWait.data).toMatchObject({
      timedOut: true,
      runs: [
        {
          runId: run.runId,
          botId: 'api-fast',
          runtime: 'api',
          status: 'pending',
          output: null,
          errorCode: null,
          errorMessage: null,
        },
      ],
    });
    const waitPayload = JSON.stringify(ownWait.data);
    expect(waitPayload).not.toContain('systemPrompt');
    expect(waitPayload).not.toContain('runtimeConfig');

    const ownCancel = await executeMainTool(
      { id: 'call_own_cancel', name: 'cancel_bot', args: { runId: run.runId } },
      options,
      ctx,
    );
    expect(ownCancel.ok).toBe(true);
    expect((ownCancel.data as { status?: string }).status).toBe('cancelled');
    expect((await db.workerRun.findUnique({ where: { id: run.runId } }))?.status).toBe('cancelled');
    expect(fakeQueue.cancelled).toEqual([run.runId]);

    const missing = await executeMainTool(
      { id: 'call_missing_bot', name: 'dispatch_bot', args: { botId: 'ghost-bot', task: '不存在' } },
      options,
      ctx,
    );
    expect(missing.ok).toBe(false);
    expect((missing as { error?: { code?: string } }).error?.code).toBe('NOT_FOUND');
  });

  it('fails closed on /mcp/main when the capability token is missing, invalid, expired, or not bound to an active turn', async () => {
    const rpc = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const post = (token?: string) =>
      jsonRequest<McpBody>(`${mainApp.url}/mcp/main`, {
        method: 'POST',
        ...(token !== undefined ? { token } : {}),
        headers: { accept: 'application/json, text/event-stream' },
        body: rpc,
      });

    expect((await post()).status).toBe(401);
    expect((await post('not-a-jwt')).status).toBe(401);
    expect((await post(INTERNAL)).status).toBe(401);
    expect((await post(await login())).status).toBe(401);

    const expired = await signMainToolsToken('owner', 'conv_mcp', 'tr_bots_mcp_expired', MAIN_MCP_SECRET, -10);
    expect((await post(expired)).status).toBe(401);

    const inactive = await signMainToolsToken('owner', 'conv_mcp', 'tr_bots_mcp_inactive', MAIN_MCP_SECRET);
    const noTurn = await post(inactive);
    expect(noTurn.status).toBe(409);
    expect(errorCode(noTurn.body)).toBe('TURN_INACTIVE');

    expect((await jsonRequest(`${mainApp.url}/mcp/main`)).status).toBe(405);
    expect((await jsonRequest(`${mainApp.url}/mcp/main`, { method: 'DELETE' })).status).toBe(405);
  });

  it(
    'binds /mcp/main to the active turn: serves tools/list and list_bots, maps tool errors to isError, rejects other users and dies with the turn',
    async () => {
      const traceId = 'tr_bots_mcp_active';
      const correct = await signMainToolsToken('owner', 'conv_mcp', traceId, MAIN_MCP_SECRET);
      const invoke = await fetch(`${mainApp.url}/invoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-token': INTERNAL },
        body: JSON.stringify({
          userId: 'owner',
          conversationId: 'conv_mcp',
          messages: [{ role: 'user', content: '慢任务' }],
          memory: { facts: [], projects: [] },
          traceId,
        }),
      });
      expect(invoke.status).toBe(200);
      expect(invoke.headers.get('content-type') ?? '').toContain('text/event-stream');
      const mcpPost = (token: string, payload: unknown) =>
        jsonRequest<McpBody>(`${mainApp.url}/mcp/main`, {
          method: 'POST',
          token,
          headers: { accept: 'application/json, text/event-stream' },
          body: JSON.stringify(payload),
        });

      let sse = '';
      try {
        // The provider is only invoked after the active turn (and its tool context) is registered.
        await waitFor(async () => (mcpProvider.requests.length > 0 ? true : undefined), 4000);

        const listed = await mcpPost(correct, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
        expect(listed.status).toBe(200);
        expect(listed.body.result?.tools?.map((tool) => tool.name).sort()).toEqual([...ALL_TOOL_NAMES].sort());

        const listedBots = await mcpPost(correct, {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'list_bots', arguments: {} },
        });
        expect(listedBots.status).toBe(200);
        expect(listedBots.body.result?.isError).toBe(false);
        const listPayload = JSON.parse(listedBots.body.result?.content?.[0]?.text ?? '{}') as {
          ok?: boolean;
          data?: { bots?: Record<string, unknown>[] };
        };
        expect(listPayload.ok).toBe(true);
        const toolBotIds = (listPayload.data?.bots ?? []).map((bot) => bot.id);
        expect(toolBotIds).toEqual(expect.arrayContaining(['dsh-researcher', 'api-fast']));
        expect(
          (listPayload.data?.bots ?? []).every((bot) => !('systemPrompt' in bot) && !('runtimeConfig' in bot)),
        ).toBe(true);

        const failed = await mcpPost(correct, {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'dispatch_bot', arguments: { botId: 'ghost-bot', task: '不存在' } },
        });
        expect(failed.status).toBe(200);
        expect(failed.body.result?.isError).toBe(true);
        const failure = JSON.parse(failed.body.result?.content?.[0]?.text ?? '{}') as {
          ok?: boolean;
          error?: { code?: string };
        };
        expect(failure.ok).toBe(false);
        expect(failure.error?.code).toBe('NOT_FOUND');

        // A token for the same trace but another user/conversation must not reach this turn.
        const wrongUser = await signMainToolsToken('intruder', 'conv_mcp', traceId, MAIN_MCP_SECRET);
        const wrongConversation = await signMainToolsToken('owner', 'conv_other', traceId, MAIN_MCP_SECRET);
        for (const [label, token] of [
          ['user', wrongUser],
          ['conversation', wrongConversation],
        ] as [string, string][]) {
          const denied = await mcpPost(token, { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} });
          expect(denied.status, `token bound to another ${label} must be rejected`).toBe(409);
          expect(errorCode(denied.body)).toBe('TURN_INACTIVE');
        }
      } finally {
        sse = await invoke.text().catch(() => '');
      }
      expect(sse).toContain('"type":"done"');
      // Once the turn has ended its capability token no longer maps to an active turn.
      const afterTurn = await mcpPost(correct, { jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} });
      expect(afterTurn.status).toBe(409);
      expect(errorCode(afterTurn.body)).toBe('TURN_INACTIVE');
    },
    15_000,
  );
});

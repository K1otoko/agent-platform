import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HeuristicMockProvider, ScriptedLlmProvider } from '@agent-platform/llm';
import { createMemoryApp } from '../apps/memory-service/dist/app.js';
import { createMainApp } from '../apps/main-agent/dist/app.js';
import { createOrchestrator, type OrchestratorInstance } from '../apps/orchestrator/dist/app.js';
import type { OrchestratorConfig } from '../apps/orchestrator/dist/config.js';
import type { Db } from '../packages/db/dist/index.js';
import {
  collectSse,
  jsonRequest,
  makeDb,
  resetDb,
  startApp,
  waitFor,
  type RunningApp,
} from './helpers/db.js';

const INTERNAL = 'internal-token-m3';
const MAIN_TOKEN = 'main-token-m3';
const JWT_SECRET = 'jwt-secret-m3-1234567890';
const PASS = 'admin-pass-m3';

describe('M3 Worker scheduling, isolation, limits and timeouts', () => {
  let db: Db;
  let memoryApp: RunningApp;
  let mainApp: RunningApp;
  let orchestrator: OrchestratorInstance;
  let orchApp: RunningApp;
  let orchConfig: OrchestratorConfig;

  beforeAll(async () => {
    db = await makeDb();
    memoryApp = await startApp(
      createMemoryApp({
        db,
        config: { internalToken: INTERNAL, memoryWriteToken: MAIN_TOKEN, logLevel: 'silent' },
      }),
    );
    orchConfig = {
      port: 0,
      databaseUrl: '',
      redisUrl: undefined,
      queueDriver: 'inline',
      internalToken: INTERNAL,
      jwtSecret: JWT_SECRET,
      adminUserId: 'owner',
      adminPassword: PASS,
      adminPasswordHash: undefined,
      mainAgentUrl: '',
      memoryServiceUrl: memoryApp.url,
      mcpUrl: undefined,
      mcpCapabilitySecret: 'capability-secret-m3-123456',
      approvalVerifyToken: 'verify-token-m3',
      workerDefaultModel: 'mock:worker',
      workerMaxConcurrent: 6,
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
    orchestrator = createOrchestrator({
      db,
      config: orchConfig,
      env: { ...process.env, MAIN_PROVIDER: 'mock', MAIN_MODEL: 'main' },
      summarizerProvider: new HeuristicMockProvider('mock:summary', 'summary'),
      workerProviderResolver: (model) => {
        if (model === 'mock:slow') return new ScriptedLlmProvider([{ text: '慢任务完成', delayMs: 700 }], model);
        if (model === 'mock:timeout') return new ScriptedLlmProvider([{ text: '永远不会按时完成', delayMs: 350 }], model);
        if (model === 'mock:fast') return new ScriptedLlmProvider([{ text: '快速完成' }], model);
        return new HeuristicMockProvider(model, 'worker');
      },
    });
    orchApp = await startApp(orchestrator.app);
    mainApp = await startApp(
      createMainApp({
        config: {
          port: 0,
          internalToken: INTERNAL,
          memoryServiceUrl: memoryApp.url,
          memoryWriteToken: MAIN_TOKEN,
          orchestratorUrl: orchApp.url,
          modelId: 'mock:main',
          maxToolRounds: 8,
          workerWaitMs: 5000,
          logLevel: 'silent',
        },
        provider: new HeuristicMockProvider('mock:main', 'main'),
      }),
    );
    orchConfig.mainAgentUrl = mainApp.url;
  });

  beforeEach(async () => {
    await resetDb(db);
  });

  afterAll(async () => {
    await orchApp.close();
    await orchestrator.close();
    await mainApp.close();
    await memoryApp.close();
    await db.$disconnect();
  });

  async function createWorker(body: Record<string, unknown>) {
    const response = await jsonRequest<{ data: { workerId: string; status: string; depth: number } }>(
      `${orchApp.url}/internal/workers`,
      {
        method: 'POST',
        internalToken: INTERNAL,
        body: JSON.stringify({ userId: 'owner', conversationId: 'conv_test', ...body }),
      },
    );
    return response;
  }

  async function workerStatus(workerId: string): Promise<{ status: string; [key: string]: unknown }> {
    const response = await jsonRequest<{ data: { status: string; [key: string]: unknown } }>(
      `${orchApp.url}/internal/workers/${workerId}`,
      { internalToken: INTERNAL },
    );
    expect(response.status).toBe(200);
    return response.body.data;
  }

  it('Main creates two Workers, waits for both, and summarizes their outputs', async () => {
    const login = await jsonRequest<{ data: { token: string } }>(`${orchApp.url}/api/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ userId: 'owner', password: PASS }),
    });
    const token = login.body.data.token;
    const conversation = await jsonRequest<{ data: { id: string } }>(`${orchApp.url}/api/conversations`, {
      method: 'POST',
      token,
      body: JSON.stringify({ title: '云南旅游' }),
    });
    const conversationId = conversation.body.data.id;
    const posted = await jsonRequest<{ data: { traceId: string; streamUrl: string } }>(
      `${orchApp.url}/api/messages`,
      {
        method: 'POST',
        token,
        body: JSON.stringify({ conversationId, content: '帮我做一份云南旅游攻略' }),
      },
    );
    expect(posted.status).toBe(200);
    const traceId = posted.body.data.traceId;
    const events = await collectSse(`${orchApp.url}${posted.body.data.streamUrl}`, {
      authorization: `Bearer ${token}`,
    });
    expect(events.at(-1)?.type).toBe('done');
    expect(events.some((event) => event.type === 'status' && event.stage === 'worker')).toBe(true);
    const final = events
      .filter((event) => event.type === 'delta')
      .map((event) => String(event.text))
      .join('');
    expect(final).toContain('云南旅游攻略');
    expect(final).toContain('mock worker');

    const runs = await db.workerRun.findMany({ orderBy: { createdAt: 'asc' } });
    expect(runs).toHaveLength(2);
    expect(new Set(runs.map((run) => run.id)).size).toBe(2);
    for (const run of runs) {
      expect(run.status).toBe('succeeded');
      expect(run.userId).toBe('owner');
      expect(run.conversationId).toBe(conversationId);
      expect(run.traceId).toBe(traceId);
      expect(run.parentRunId).toBeNull();
      expect(run.depth).toBe(1);
      expect(JSON.stringify(run.output)).toContain('mock worker');
    }
    const assistant = await db.message.findFirst({
      where: { conversationId, role: 'assistant' },
      orderBy: { id: 'desc' },
    });
    expect(assistant?.content).toContain('mock worker');

    const audit = await db.auditLog.findMany({ where: { traceId } });
    expect(audit.filter((entry) => entry.action === 'worker.create')).toHaveLength(2);
    expect(audit.some((entry) => entry.action === 'worker.transition' && entry.actor.startsWith('worker:'))).toBe(true);
    expect(audit.some((entry) => entry.action === 'llm.call' && entry.actor.startsWith('worker:'))).toBe(true);
  });

  it('enforces the per-user concurrent Worker limit', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const created = await createWorker({ task: `慢任务 ${index}`, model: 'mock:slow' });
      expect(created.status).toBe(201);
      ids.push(created.body.data.workerId);
    }
    const rejected = await createWorker({ task: '第 7 个 Worker', model: 'mock:slow' });
    expect(rejected.status).toBe(429);
    expect((rejected.body as unknown as { error: { code: string } }).error.code).toBe('WORKER_LIMIT');
    for (const id of ids) {
      await waitFor(async () => ((await workerStatus(id)).status === 'succeeded' ? true : undefined), 5000);
    }
  });

  it('supports depth 2 and rejects depth 3', async () => {
    const root = await createWorker({ task: '根 Worker', model: 'mock:fast' });
    expect(root.status).toBe(201);
    await waitFor(async () => ((await workerStatus(root.body.data.workerId)).status === 'succeeded' ? true : undefined));
    const child = await createWorker({
      task: '子 Worker',
      model: 'mock:fast',
      parentRunId: root.body.data.workerId,
    });
    expect(child.status).toBe(201);
    expect(child.body.data.depth).toBe(2);
    await waitFor(async () => ((await workerStatus(child.body.data.workerId)).status === 'succeeded' ? true : undefined));
    const grandchild = await createWorker({
      task: '孙 Worker',
      model: 'mock:fast',
      parentRunId: child.body.data.workerId,
    });
    expect(grandchild.status).toBe(400);
    expect((grandchild.body as unknown as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });

  it('times out a Worker and records the timeout state', async () => {
    const created = await createWorker({ task: '超时任务', model: 'mock:timeout', timeoutMs: 120 });
    expect(created.status).toBe(201);
    const finished = await waitFor(async () => {
      const run = await workerStatus(created.body.data.workerId);
      return run.status === 'timeout' ? run : undefined;
    }, 5000);
    expect(finished.status).toBe('timeout');
    expect(finished.errorCode).toBe('WORKER_TIMEOUT');
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
});

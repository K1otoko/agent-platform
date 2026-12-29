import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HeuristicMockProvider } from '@agent-platform/llm';
import { signUserToken } from '@agent-platform/shared';
import { createOrchestrator, type OrchestratorInstance } from '../apps/orchestrator/dist/app.js';
import type { AdminOverview, AuditEntry } from '../apps/orchestrator/dist/admin-service.js';
import type { BotDto } from '../apps/orchestrator/dist/bot-service.js';
import type { OrchestratorConfig } from '../apps/orchestrator/dist/config.js';
import type { WorkerQueue } from '../apps/orchestrator/dist/worker-service.js';
import type { Db, Prisma } from '../packages/db/dist/index.js';
import { jsonRequest, makeDb, resetDb, startApp, type RunningApp } from './helpers/db.js';

const INTERNAL = 'internal-token-admin-v1';
const JWT_SECRET = 'jwt-secret-admin-v1-1234567890';
const MCP_CAPABILITY_SECRET = 'capability-secret-admin-v1-123456';
const APPROVAL_VERIFY_TOKEN = 'verify-token-admin-v1';
const PASS = 'admin-pass-admin-v1';

const OVERVIEW_KEYS = ['counts', 'generatedAt', 'health', 'runtime'];
const COUNT_KEYS = [
  'approvalsPending',
  'approvalsQueued',
  'bots',
  'botsEnabled',
  'conversations',
  'conversationsToday',
  'facts',
  'messagesToday',
  'projects',
  'projectsActive',
  'runsFailedToday',
  'runsRunning',
  'runsSucceededToday',
  'runsToday',
];
const RUNTIME_KEYS = [
  'approvalMaxPending',
  'approvalTtlMin',
  'mainRuntime',
  'queueDriver',
  'workerMaxConcurrent',
  'workerMaxDepth',
];
const HEALTH_KEYS = ['db', 'mainAgent', 'mcp', 'memoryService', 'redis'];
const AUDIT_ENTRY_KEYS = ['action', 'actor', 'createdAt', 'durationMs', 'id', 'payload', 'result', 'target', 'traceId'];
const BOT_DTO_KEYS = [
  'allowedTools',
  'approvalPolicy',
  'capabilities',
  'createdAt',
  'description',
  'enabled',
  'environmentProfile',
  'id',
  'limits',
  'memoryPolicy',
  'model',
  'name',
  'provider',
  'role',
  'runtime',
  'updatedAt',
];

/** Keeps runs pending forever; overview tests only count rows, they never execute them. */
class FakeWorkerQueue implements WorkerQueue {
  async enqueue(): Promise<void> {
    // The fake queue never executes runs.
  }

  async cancel(): Promise<void> {
    // Nothing to cancel.
  }

  async close(): Promise<void> {
    // Nothing to drain.
  }
}

type SeedApprovalStatus = 'queued' | 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
type SeedWorkerStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timeout';
type SeedProjectStatus = 'active' | 'paused' | 'archived' | 'finished';

interface SeedBotOptions {
  id: string;
  name: string;
  enabled?: boolean;
  runtime?: string;
  runtimeConfig?: Record<string, unknown>;
  systemPrompt?: string | null;
  allowedTools?: string[];
  capabilities?: string[];
  limits?: Record<string, unknown>;
}

function errorCode(body: unknown): string | undefined {
  return (body as { error?: { code?: string } }).error?.code;
}

async function seedBot(db: Db, options: SeedBotOptions): Promise<void> {
  await db.botDefinition.create({
    data: {
      id: options.id,
      name: options.name,
      role: 'Admin API test bot',
      description: `Seeded by tests/admin-api.test.ts (${options.id})`,
      capabilities: (options.capabilities ?? []) as Prisma.InputJsonValue,
      runtime: options.runtime ?? 'api',
      runtimeConfig: (options.runtimeConfig ?? { model: 'mock:worker' }) as Prisma.InputJsonValue,
      systemPrompt: options.systemPrompt ?? null,
      skillRefs: [],
      allowedTools: (options.allowedTools ?? []) as Prisma.InputJsonValue,
      environmentProfile: null,
      memoryPolicy: 'none',
      approvalPolicy: 'platform-gated',
      limits: (options.limits ?? {}) as Prisma.InputJsonValue,
      enabled: options.enabled ?? true,
    },
  });
}

async function seedConversation(
  db: Db,
  input: {
    id: string;
    userId: string;
    createdAt: Date;
    messages?: { role: 'user' | 'assistant'; content: string; createdAt: Date }[];
  },
): Promise<void> {
  await db.conversation.create({
    data: {
      id: input.id,
      userId: input.userId,
      channel: 'web',
      mainProvider: 'mock:main',
      title: `Seeded ${input.id}`,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    },
  });
  for (const message of input.messages ?? []) {
    await db.message.create({
      data: {
        conversationId: input.id,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
      },
    });
  }
}

async function seedApproval(db: Db, id: string, userId: string, status: SeedApprovalStatus): Promise<void> {
  await db.approval.create({
    data: {
      id,
      userId,
      actor: 'main',
      actionType: 'action.request',
      tool: 'browser_open',
      args: { url: 'https://example.com' },
      argsHash: `hash-${id}`,
      summary: `Seeded approval ${id}`,
      riskLevel: 'medium',
      status,
      traceId: `tr_${id}`,
      expiresAt: new Date(Date.now() + 30 * 60_000),
    },
  });
}

async function seedWorkerRun(
  db: Db,
  input: { id: string; userId: string; status: SeedWorkerStatus; createdAt: Date },
): Promise<void> {
  await db.workerRun.create({
    data: {
      id: input.id,
      userId: input.userId,
      conversationId: 'conv_seed',
      task: `Seeded run ${input.id}`,
      model: 'mock:worker',
      status: input.status,
      traceId: `tr_${input.id}`,
      createdAt: input.createdAt,
    },
  });
}

async function seedAuditRow(
  db: Db,
  input: {
    actor: string;
    action: string;
    traceId?: string;
    target?: string;
    payload?: unknown;
    result?: unknown;
    durationMs?: number;
    createdAt: Date;
  },
): Promise<string> {
  const row = await db.auditLog.create({
    data: {
      actor: input.actor,
      action: input.action,
      target: input.target ?? null,
      payload: (input.payload ?? {}) as Prisma.InputJsonValue,
      ...(input.result !== undefined ? { result: input.result as Prisma.InputJsonValue } : {}),
      ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
      traceId: input.traceId ?? null,
      createdAt: input.createdAt,
    },
  });
  return row.id.toString();
}

async function getClosedPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

describe('Admin console backend APIs', () => {
  let db: Db;
  let baseConfig: OrchestratorConfig;
  let env: NodeJS.ProcessEnv;
  let summarizerProvider: HeuristicMockProvider;
  let orchestrator: OrchestratorInstance;
  let orchApp: RunningApp;

  beforeAll(async () => {
    db = await makeDb();
    baseConfig = {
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
      mcpCapabilitySecret: MCP_CAPABILITY_SECRET,
      approvalVerifyToken: APPROVAL_VERIFY_TOKEN,
      workerDefaultModel: 'mock:worker',
      // Deliberately non-default values prove /admin/overview reports config, not constants.
      workerMaxConcurrent: 11,
      workerDefaultTimeoutMs: 180000,
      workerMaxDepth: 3,
      approvalTtlMs: 45 * 60_000,
      approvalMaxPending: 7,
      summarizeMessageThreshold: 40,
      summarizeTokenThreshold: 12000,
      summarizeBatch: 20,
      summarizerModelId: 'mock:summary',
      eventTtlMs: 600_000,
      logLevel: 'silent',
    };
    env = { ...process.env, MAIN_PROVIDER: 'mock', MAIN_MODEL: 'main' };
    summarizerProvider = new HeuristicMockProvider('mock:summary', 'summary');
    orchestrator = createOrchestrator({
      db,
      config: baseConfig,
      env,
      summarizerProvider,
      workerQueue: new FakeWorkerQueue(),
    });
    orchApp = await startApp(orchestrator.app);
  });

  beforeEach(async () => {
    await resetDb(db);
  });

  afterAll(async () => {
    await orchApp.close();
    await orchestrator.close();
    await db.$disconnect();
  });

  async function login(app: RunningApp = orchApp): Promise<string> {
    const response = await jsonRequest<{ data: { token: string } }>(`${app.url}/api/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ userId: 'owner', password: PASS }),
    });
    expect(response.status).toBe(200);
    return response.body.data.token;
  }

  async function getOverview(app: RunningApp, token: string): Promise<AdminOverview> {
    const response = await jsonRequest<{ data: AdminOverview }>(`${app.url}/api/admin/overview`, { token });
    expect(response.status).toBe(200);
    return response.body.data;
  }

  it('requires a user JWT for the admin APIs and keeps the existing bot and audit routes guarded', async () => {
    await seedBot(db, { id: 'guard-enabled', name: 'Guard Enabled' });
    await seedBot(db, { id: 'guard-disabled', name: 'Guard Disabled', enabled: false });

    for (const path of ['/api/admin/overview', '/api/admin/bots', '/api/audit', '/api/bots', '/api/audit/tr_guard']) {
      const anonymous = await jsonRequest(`${orchApp.url}${path}`);
      expect(anonymous.status, `anonymous ${path}`).toBe(401);
      expect(errorCode(anonymous.body), `anonymous ${path}`).toBe('UNAUTHORIZED');

      // The internal service token is not a user JWT and must never open /api/*.
      const internalAsBearer = await jsonRequest(`${orchApp.url}${path}`, { token: INTERNAL });
      expect(internalAsBearer.status, `internal token as bearer ${path}`).toBe(401);
      expect(errorCode(internalAsBearer.body), `internal token as bearer ${path}`).toBe('UNAUTHORIZED');
    }

    // Existing /api/bots behavior is unchanged: authenticated users still see enabled bots only.
    const token = await login();
    const enabledOnly = await jsonRequest<{ data: BotDto[] }>(`${orchApp.url}/api/bots`, { token });
    expect(enabledOnly.status).toBe(200);
    expect(enabledOnly.body.data.map((bot) => bot.id)).toEqual(['guard-enabled']);
  });

  it('lists disabled bots on /api/admin/bots with the safe public DTO while /api/bots and /internal/bots stay enabled-only', async () => {
    await seedBot(db, {
      id: 'bot-zeta',
      name: 'Zeta',
      enabled: false,
      systemPrompt: 'zeta secret prompt',
      runtimeConfig: { provider: 'deepseek-official', model: 'zeta-model', apiKey: 'runtime-config-secret-zeta' },
    });
    await seedBot(db, {
      id: 'bot-alpha',
      name: 'Alpha',
      enabled: true,
      systemPrompt: 'alpha secret prompt',
      runtimeConfig: { provider: 'deepseek-official', model: 'alpha-model', apiKey: 'runtime-config-secret-alpha' },
      allowedTools: ['file_read', 'browser_open'],
      capabilities: ['research'],
      limits: { timeoutMs: 5000, maxConcurrent: 2 },
    });
    await seedBot(db, {
      id: 'bot-aardvark',
      name: 'Aardvark',
      enabled: false,
      systemPrompt: 'aardvark secret prompt',
      runtimeConfig: { model: 'mock:worker', apiKey: 'runtime-config-secret-aardvark' },
    });
    await seedBot(db, {
      id: 'bot-beta',
      name: 'Beta',
      enabled: true,
      allowedTools: [],
      runtimeConfig: { model: 'mock:worker' },
    });

    const token = await login();
    const adminList = await jsonRequest<{ data: BotDto[] }>(`${orchApp.url}/api/admin/bots`, { token });
    expect(adminList.status).toBe(200);
    // Enabled first (name asc), then disabled (name asc); ids are intentionally not name-ordered.
    expect(adminList.body.data.map((bot) => bot.id)).toEqual(['bot-alpha', 'bot-beta', 'bot-aardvark', 'bot-zeta']);

    for (const bot of adminList.body.data) {
      expect(Object.keys(bot).sort()).toEqual(BOT_DTO_KEYS);
    }
    const alpha = adminList.body.data.find((bot) => bot.id === 'bot-alpha');
    expect(alpha).toMatchObject({
      id: 'bot-alpha',
      name: 'Alpha',
      enabled: true,
      runtime: 'api',
      provider: 'deepseek-official',
      model: 'alpha-model',
      allowedTools: ['file_read', 'browser_open'],
      capabilities: ['research'],
      limits: { timeoutMs: 5000, maxConcurrent: 2 },
      memoryPolicy: 'none',
      approvalPolicy: 'platform-gated',
    });
    const zeta = adminList.body.data.find((bot) => bot.id === 'bot-zeta');
    expect(zeta).toMatchObject({ id: 'bot-zeta', name: 'Zeta', enabled: false, provider: 'deepseek-official', model: 'zeta-model' });

    // Neither systemPrompt nor raw runtimeConfig/skillRefs/outputSchema may leak, including nested secrets.
    const raw = JSON.stringify(adminList.body);
    for (const leak of [
      'systemPrompt',
      'runtimeConfig',
      'skillRefs',
      'outputSchema',
      'secret prompt',
      'runtime-config-secret',
      'apiKey',
    ]) {
      expect(raw).not.toContain(leak);
    }

    // Existing catalogs are untouched: enabled-only for chat users and for Main.
    const publicList = await jsonRequest<{ data: BotDto[] }>(`${orchApp.url}/api/bots`, { token });
    expect(publicList.status).toBe(200);
    expect(publicList.body.data.map((bot) => bot.id)).toEqual(['bot-alpha', 'bot-beta']);
    expect(JSON.stringify(publicList.body)).not.toContain('bot-zeta');

    const internalList = await jsonRequest<{ data: BotDto[] }>(`${orchApp.url}/internal/bots`, {
      internalToken: INTERNAL,
    });
    expect(internalList.status).toBe(200);
    expect(internalList.body.data.map((bot) => bot.id)).toEqual(['bot-alpha', 'bot-beta']);
  });

  it('lists audit entries newest-first by id, supports exact AND filters and keeps /api/audit/:traceId detail intact', async () => {
    const base = Date.now();
    // Creation order == ascending id. c1 is created last (highest id) but has the oldest timestamp,
    // so newest-first ordering must come from id desc, not createdAt desc.
    const ids = {
      a1: await seedAuditRow(db, {
        actor: 'main',
        action: 'llm.call',
        traceId: 'tr_audit_a',
        target: 'conv_a',
        payload: { step: 1 },
        result: { ok: true },
        durationMs: 15,
        createdAt: new Date(base - 60_000),
      }),
      a2: await seedAuditRow(db, {
        actor: 'main',
        action: 'memory.fact.create',
        traceId: 'tr_audit_a',
        payload: { factId: '1' },
        createdAt: new Date(base - 50_000),
      }),
      b1: await seedAuditRow(db, {
        actor: 'main',
        action: 'llm.call',
        traceId: 'tr_audit_b',
        payload: { step: 2 },
        createdAt: new Date(base - 40_000),
      }),
      b2: await seedAuditRow(db, {
        actor: 'user:owner',
        action: 'bot.create',
        traceId: 'tr_audit_b',
        target: 'bot-x',
        payload: { fields: ['name'] },
        createdAt: new Date(base - 30_000),
      }),
      c1: await seedAuditRow(db, {
        actor: 'user:owner',
        action: 'llm.call',
        traceId: 'tr_audit_c',
        payload: { step: 5 },
        createdAt: new Date(base - 120_000),
      }),
    };

    const token = await login();
    const list = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit`, { token });
    expect(list.status).toBe(200);
    expect(list.body.data.map((entry) => entry.id)).toEqual([ids.c1, ids.b2, ids.b1, ids.a2, ids.a1]);

    const newest = list.body.data[0];
    expect(newest).toEqual({
      id: ids.c1,
      actor: 'user:owner',
      action: 'llm.call',
      target: null,
      payload: { step: 5 },
      result: null,
      durationMs: null,
      traceId: 'tr_audit_c',
      createdAt: new Date(base - 120_000).toISOString(),
    });
    for (const entry of list.body.data) {
      expect(Object.keys(entry).sort()).toEqual(AUDIT_ENTRY_KEYS);
      expect(typeof entry.id).toBe('string');
    }

    const teamAudit = (query: string) =>
      jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit${query}`, { token }).then((response) =>
        response.body.data.map((entry) => entry.id),
      );

    // Exact traceId, actor and action filters (always newest-first within the match set).
    expect(await teamAudit('?traceId=tr_audit_a')).toEqual([ids.a2, ids.a1]);
    expect(await teamAudit('?actor=main')).toEqual([ids.b1, ids.a2, ids.a1]);
    expect(await teamAudit('?action=llm.call')).toEqual([ids.c1, ids.b1, ids.a1]);
    expect(await teamAudit(`?actor=${encodeURIComponent('user:owner')}`)).toEqual([ids.c1, ids.b2]);

    // Composite filters are ANDed.
    expect(await teamAudit('?traceId=tr_audit_b&actor=main')).toEqual([ids.b1]);
    expect(await teamAudit('?traceId=tr_audit_b&actor=main&action=llm.call')).toEqual([ids.b1]);
    expect(await teamAudit(`?traceId=tr_audit_b&actor=${encodeURIComponent('user:owner')}`)).toEqual([ids.b2]);
    expect(await teamAudit('?actor=main&action=memory.fact.create')).toEqual([ids.a2]);
    expect(await teamAudit('?actor=main&limit=1')).toEqual([ids.b1]);
    expect(await teamAudit('?traceId=tr_audit_a&limit=1')).toEqual([ids.a2]);

    // Filters are exact matches, never substrings.
    expect(await teamAudit('?actor=mai')).toEqual([]);
    expect(await teamAudit('?traceId=tr_audit')).toEqual([]);
    expect(await teamAudit('?action=llm')).toEqual([]);
    expect(await teamAudit('?actor=nobody')).toEqual([]);

    // Blank optional filters are treated as absent so an untouched UI input does not filter everything out.
    expect(await teamAudit('?traceId=tr_audit_a&actor=&action=')).toEqual([ids.a2, ids.a1]);

    // Existing trace-detail endpoint: same DTO, still id-ascending with its own limit semantics.
    const detail = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit/tr_audit_a`, { token });
    expect(detail.status).toBe(200);
    expect(detail.body.data.map((entry) => entry.id)).toEqual([ids.a1, ids.a2]);
    expect(detail.body.data[0]).toEqual({
      id: ids.a1,
      actor: 'main',
      action: 'llm.call',
      target: 'conv_a',
      payload: { step: 1 },
      result: { ok: true },
      durationMs: 15,
      traceId: 'tr_audit_a',
      createdAt: new Date(base - 60_000).toISOString(),
    });
    expect(Object.keys(detail.body.data[0] ?? {}).sort()).toEqual(AUDIT_ENTRY_KEYS);
    const detailLimited = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit/tr_audit_a?limit=1`, { token });
    expect(detailLimited.status).toBe(200);
    expect(detailLimited.body.data.map((entry) => entry.id)).toEqual([ids.a1]);
    const detailMissing = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit/tr_missing`, { token });
    expect(detailMissing.status).toBe(200);
    expect(detailMissing.body.data).toEqual([]);

    // Detail limit validation is unchanged.
    expect((await jsonRequest(`${orchApp.url}/api/audit/tr_audit_a?limit=0`, { token })).status).toBe(400);
    expect((await jsonRequest(`${orchApp.url}/api/audit/tr_audit_a?limit=501`, { token })).status).toBe(400);
  });

  it('validates audit list limit (default 200, max 500, 400 for invalid values)', async () => {
    const token = await login();
    const base = Date.now();
    await db.auditLog.createMany({
      data: Array.from({ length: 205 }, (_, index) => ({
        actor: 'bulk',
        action: 'bulk.event',
        target: `bulk-${index}`,
        payload: { index },
        traceId: 'tr_audit_bulk',
        createdAt: new Date(base - (205 - index) * 1000),
      })),
    });
    const expectedIds = (await db.auditLog.findMany({ orderBy: { id: 'desc' }, select: { id: true } })).map((row) =>
      row.id.toString(),
    );
    expect(expectedIds).toHaveLength(205);

    const defaulted = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit`, { token });
    expect(defaulted.status).toBe(200);
    expect(defaulted.body.data).toHaveLength(200);
    expect(defaulted.body.data.map((entry) => entry.id)).toEqual(expectedIds.slice(0, 200));

    const max = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit?limit=500`, { token });
    expect(max.status).toBe(200);
    expect(max.body.data).toHaveLength(205);
    expect(max.body.data.map((entry) => entry.id)).toEqual(expectedIds);

    const one = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit?limit=1`, { token });
    expect(one.status).toBe(200);
    expect(one.body.data.map((entry) => entry.id)).toEqual(expectedIds.slice(0, 1));

    // Unknown query keys are ignored (zod strips them) and do not break the list.
    const unknownKey = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit?limit=2&bogus=1`, { token });
    expect(unknownKey.status).toBe(200);
    expect(unknownKey.body.data).toHaveLength(2);

    for (const limit of ['0', '501', 'abc', '1.5', '-1', '']) {
      const invalid = await jsonRequest(`${orchApp.url}/api/audit?limit=${limit}`, { token });
      expect(invalid.status, `limit=${limit}`).toBe(400);
      expect(errorCode(invalid.body), `limit=${limit}`).toBe('VALIDATION_FAILED');
    }

    // Existing detail endpoint keeps id-ascending order: limit=1 returns the oldest row.
    const detail = await jsonRequest<{ data: AuditEntry[] }>(`${orchApp.url}/api/audit/tr_audit_bulk?limit=1`, { token });
    expect(detail.status).toBe(200);
    expect(detail.body.data.map((entry) => entry.id)).toEqual([expectedIds[expectedIds.length - 1]]);
  });

  it('returns authenticated-user counts, config runtime fields and graceful health fallbacks in /admin/overview', async () => {
    const now = new Date();
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const yesterday = new Date(startOfToday.getTime() - 60 * 60_000);

    // Conversations/messages: owner has 3 conversations (2 today), with today's rows including
    // one exactly at local midnight; an intruder's conversations/messages must never be counted.
    await seedConversation(db, {
      id: 'conv_owner_today_1',
      userId: 'owner',
      createdAt: now,
      messages: [
        { role: 'user', content: 'owner today 1', createdAt: now },
        { role: 'assistant', content: 'owner today 2', createdAt: now },
      ],
    });
    await seedConversation(db, {
      id: 'conv_owner_today_2',
      userId: 'owner',
      createdAt: startOfToday,
      messages: [
        { role: 'user', content: 'owner today at local midnight', createdAt: startOfToday },
        { role: 'assistant', content: 'owner yesterday', createdAt: yesterday },
      ],
    });
    await seedConversation(db, {
      id: 'conv_owner_old',
      userId: 'owner',
      createdAt: yesterday,
      messages: [{ role: 'user', content: 'owner old', createdAt: yesterday }],
    });
    await seedConversation(db, {
      id: 'conv_intruder_today',
      userId: 'intruder',
      createdAt: now,
      messages: [
        { role: 'user', content: 'intruder today 1', createdAt: now },
        { role: 'assistant', content: 'intruder today 2', createdAt: now },
      ],
    });

    await db.userFact.createMany({
      data: [
        { userId: 'owner', topic: 'work', content: 'Owner fact 1' },
        { userId: 'owner', topic: 'preference', content: 'Owner fact 2' },
        { userId: 'intruder', topic: 'work', content: 'Intruder fact' },
      ],
    });

    await db.userProject.createMany({
      data: [
        { userId: 'owner', title: 'Owner active 1', goal: 'g', status: 'active', payload: {} },
        { userId: 'owner', title: 'Owner active 2', goal: 'g', status: 'active', payload: {} },
        { userId: 'owner', title: 'Owner paused', goal: 'g', status: 'paused', payload: {} },
        { userId: 'owner', title: 'Owner finished', goal: 'g', status: 'finished', payload: {} },
        { userId: 'intruder', title: 'Intruder active', goal: 'g', status: 'active', payload: {} },
      ],
    });

    for (const [id, userId, status] of [
      ['ap_owner_pending_1', 'owner', 'pending'],
      ['ap_owner_pending_2', 'owner', 'pending'],
      ['ap_owner_queued_1', 'owner', 'queued'],
      ['ap_owner_approved', 'owner', 'approved'],
      ['ap_owner_rejected', 'owner', 'rejected'],
      ['ap_owner_expired', 'owner', 'expired'],
      ['ap_intruder_pending', 'intruder', 'pending'],
      ['ap_intruder_queued', 'intruder', 'queued'],
    ] as [string, string, SeedApprovalStatus][]) {
      await seedApproval(db, id, userId, status);
    }

    // owner runs today: pending, running, succeeded, failed, cancelled, timeout => 6
    for (const status of ['pending', 'running', 'succeeded', 'failed', 'cancelled', 'timeout'] as SeedWorkerStatus[]) {
      await seedWorkerRun(db, { id: `wr_owner_today_${status}`, userId: 'owner', status, createdAt: now });
    }
    // Yesterday's runs only contribute to the running count when still pending/running.
    await seedWorkerRun(db, { id: 'wr_owner_yesterday_succeeded', userId: 'owner', status: 'succeeded', createdAt: yesterday });
    await seedWorkerRun(db, { id: 'wr_owner_yesterday_failed', userId: 'owner', status: 'failed', createdAt: yesterday });
    await seedWorkerRun(db, { id: 'wr_owner_yesterday_running', userId: 'owner', status: 'running', createdAt: yesterday });
    await seedWorkerRun(db, { id: 'wr_intruder_today_succeeded', userId: 'intruder', status: 'succeeded', createdAt: now });

    // Bots are system-wide: 3 definitions, 2 enabled, independent of the requesting user.
    await seedBot(db, { id: 'ov-bot-enabled-1', name: 'Overview Enabled 1' });
    await seedBot(db, { id: 'ov-bot-enabled-2', name: 'Overview Enabled 2' });
    await seedBot(db, { id: 'ov-bot-disabled', name: 'Overview Disabled', enabled: false });

    const token = await login();
    const overview = await getOverview(orchApp, token);

    expect(Object.keys(overview).sort()).toEqual(OVERVIEW_KEYS);
    expect(Object.keys(overview.counts).sort()).toEqual(COUNT_KEYS);
    expect(Object.keys(overview.runtime).sort()).toEqual(RUNTIME_KEYS);
    expect(Object.keys(overview.health).sort()).toEqual(HEALTH_KEYS);
    expect(Number.isNaN(Date.parse(overview.generatedAt))).toBe(false);
    expect(Math.abs(Date.now() - Date.parse(overview.generatedAt))).toBeLessThan(60_000);

    expect(overview.counts).toEqual({
      approvalsPending: 2,
      approvalsQueued: 1,
      conversations: 3,
      conversationsToday: 2,
      messagesToday: 3,
      facts: 2,
      projects: 4,
      projectsActive: 2,
      bots: 3,
      botsEnabled: 2,
      runsToday: 6,
      runsRunning: 3,
      runsSucceededToday: 1,
      runsFailedToday: 3,
    });

    // Runtime comes from config: non-default values in baseConfig, not hardcoded constants.
    expect(overview.runtime).toEqual({
      mainRuntime: 'unknown',
      queueDriver: 'inline',
      workerMaxConcurrent: 11,
      workerMaxDepth: 3,
      approvalTtlMin: 45,
      approvalMaxPending: 7,
    });

    // Closed local ports + unset REDIS_URL/MCP_URL: probes degrade instead of throwing.
    expect(overview.health).toEqual({
      db: 'ok',
      mainAgent: 'error',
      memoryService: 'error',
      redis: 'not_configured',
      mcp: 'not_configured',
    });

    // No tokens, passwords, connection strings or URLs are ever serialized.
    const raw = JSON.stringify(overview);
    for (const secret of [INTERNAL, JWT_SECRET, PASS, MCP_CAPABILITY_SECRET, APPROVAL_VERIFY_TOKEN]) {
      expect(raw).not.toContain(secret);
    }
    for (const endpoint of ['127.0.0.1', 'http://', 'https://', 'postgresql://', 'redis://']) {
      expect(raw).not.toContain(endpoint);
    }

    // A second authenticated user sees only their own rows for user-owned models; system-level
    // bot counts and health/runtime are shared.
    const intruderToken = await signUserToken('intruder', JWT_SECRET);
    const intruderOverview = await getOverview(orchApp, intruderToken);
    expect(intruderOverview.counts).toEqual({
      approvalsPending: 1,
      approvalsQueued: 1,
      conversations: 1,
      conversationsToday: 1,
      messagesToday: 2,
      facts: 1,
      projects: 1,
      projectsActive: 1,
      bots: 3,
      botsEnabled: 2,
      runsToday: 1,
      runsRunning: 0,
      runsSucceededToday: 1,
      runsFailedToday: 0,
    });
    expect(intruderOverview.runtime).toEqual(overview.runtime);
    expect(intruderOverview.health).toEqual(overview.health);
  });

  it('probes main/memory/MCP in parallel, detects mainRuntime from /health JSON and maps MCP_URL to /health', async () => {
    const paths: string[] = [];
    let runtime: unknown = 'dsh';
    let healthRequests = 0;
    let barrierTimedOut = false;
    let parallelReached = false;
    let releaseBarrier: (() => void) | undefined;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    // If the three HTTP probes run sequentially the first request waits here instead of all
    // arriving together; a timeout keeps that failure mode from hanging the test.
    const barrierFallback = setTimeout(() => {
      barrierTimedOut = true;
      releaseBarrier?.();
    }, 1200);
    barrierFallback.unref?.();

    const stub: Server = createServer((req, res) => {
      paths.push(req.url ?? '');
      if (req.url !== '/health') {
        // A wrong MCP probe URL (`/mcp/health`) must not be treated as healthy.
        res.statusCode = 404;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      healthRequests += 1;
      if (healthRequests === 3) {
        parallelReached = !barrierTimedOut;
        releaseBarrier?.();
      }
      void barrier.then(() => {
        if (res.writableEnded) return;
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            ok: true,
            service: 'health-stub',
            runtime,
            provider: 'stub-provider',
            secret: 'probe-body-secret',
          }),
        );
      });
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    const stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
    const closedPort = await getClosedPort();
    const config: OrchestratorConfig = {
      ...baseConfig,
      mainAgentUrl: stubUrl,
      memoryServiceUrl: `${stubUrl}/`,
      mcpUrl: `${stubUrl}/mcp`,
      redisUrl: `redis://127.0.0.1:${closedPort}`,
      queueDriver: 'bullmq',
      workerMaxConcurrent: 17,
      workerMaxDepth: 4,
      approvalTtlMs: 12 * 60_000,
      approvalMaxPending: 5,
    };
    const local = createOrchestrator({
      db,
      config,
      env,
      summarizerProvider,
      workerQueue: new FakeWorkerQueue(),
    });
    const localApp = await startApp(local.app);
    try {
      const token = await login(localApp);
      const healthy = await getOverview(localApp, token);

      expect(healthy.health).toEqual({
        db: 'ok',
        mainAgent: 'ok',
        memoryService: 'ok',
        redis: 'error',
        mcp: 'ok',
      });
      expect(healthy.runtime).toEqual({
        mainRuntime: 'dsh',
        queueDriver: 'bullmq',
        workerMaxConcurrent: 17,
        workerMaxDepth: 4,
        approvalTtlMin: 12,
        approvalMaxPending: 5,
      });
      expect(parallelReached, 'main/memory/MCP health requests must be in flight together').toBe(true);
      expect(paths.slice(0, 3)).toEqual(['/health', '/health', '/health']);
      expect(paths).not.toContain('/mcp/health');

      // Probe bodies and service URLs are never forwarded in the overview payload.
      const raw = JSON.stringify(healthy);
      for (const leak of ['probe-body-secret', 'stub-provider', 'health-stub', stubUrl, 'redis://', String(closedPort)]) {
        expect(raw).not.toContain(leak);
      }

      // mainRuntime only trusts the api/dsh runtime values from a successful main-agent /health.
      runtime = 'api';
      expect((await getOverview(localApp, token)).runtime.mainRuntime).toBe('api');

      runtime = 'codex';
      const unknownRuntime = await getOverview(localApp, token);
      expect(unknownRuntime.health.mainAgent).toBe('ok');
      expect(unknownRuntime.runtime.mainRuntime).toBe('unknown');

      runtime = 42;
      const nonStringRuntime = await getOverview(localApp, token);
      expect(nonStringRuntime.health.mainAgent).toBe('ok');
      expect(nonStringRuntime.runtime.mainRuntime).toBe('unknown');
    } finally {
      clearTimeout(barrierFallback);
      await localApp.close();
      await local.close();
      await new Promise<void>((resolve) => {
        stub.closeAllConnections();
        stub.close(() => resolve());
      });
    }
  }, 20_000);

  it('reports db: error in health without failing the overview response', async () => {
    const brokenDb = new Proxy(db, {
      get(target, property) {
        if (property === '$queryRaw') {
          return async () => {
            throw new Error('database unavailable');
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    }) as Db;
    const local = createOrchestrator({
      db: brokenDb,
      config: baseConfig,
      env,
      summarizerProvider,
      workerQueue: new FakeWorkerQueue(),
    });
    const localApp = await startApp(local.app);
    try {
      const token = await login(localApp);
      const response = await jsonRequest<{ data: AdminOverview }>(`${localApp.url}/api/admin/overview`, { token });
      expect(response.status).toBe(200);
      expect(response.body.data.health).toEqual({
        db: 'error',
        mainAgent: 'error',
        memoryService: 'error',
        redis: 'not_configured',
        mcp: 'not_configured',
      });
      // Counters still use the real DB through the delegating proxy.
      expect(response.body.data.counts).toEqual({
        approvalsPending: 0,
        approvalsQueued: 0,
        conversations: 0,
        conversationsToday: 0,
        messagesToday: 0,
        facts: 0,
        projects: 0,
        projectsActive: 0,
        bots: 0,
        botsEnabled: 0,
        runsToday: 0,
        runsRunning: 0,
        runsSucceededToday: 0,
        runsFailedToday: 0,
      });
      expect(response.body.data.runtime.mainRuntime).toBe('unknown');
    } finally {
      await localApp.close();
      await local.close();
    }
  }, 20_000);
});

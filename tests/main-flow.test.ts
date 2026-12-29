import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HeuristicMockProvider, ScriptedLlmProvider } from '@agent-platform/llm';
import { createMemoryApp } from '../apps/memory-service/dist/app.js';
import { createMainApp } from '../apps/main-agent/dist/app.js';
import { createOrchestrator, type OrchestratorInstance } from '../apps/orchestrator/dist/app.js';
import type { Db } from '../packages/db/dist/index.js';
import {
  collectSse,
  jsonRequest,
  makeDb,
  resetDb,
  startApp,
  type RunningApp,
} from './helpers/db.js';

const INTERNAL = 'internal-token-m2';
const MAIN_TOKEN = 'main-token-m2';
const JWT_SECRET = 'jwt-secret-m2-1234567890';
const PASS = 'admin-pass-m2';

describe('M2 Main single-turn loop with memory and SSE', () => {
  let db: Db;
  let memoryApp: RunningApp;
  let mainApp: RunningApp;
  let orchestrator: OrchestratorInstance;
  let orchApp: RunningApp;
  const mainProvider = new ScriptedLlmProvider(
    [
      {
        toolCalls: [
          {
            name: 'memory_write',
            args: { facts: [{ topic: 'preference', content: '我不爱早起', source: 'manual', priority: 8 }] },
          },
        ],
      },
      { text: '好的，已记住：你不爱早起。' },
      { text: '根据长期记忆，你不爱早起。' },
      { text: '在新会话里我仍然知道：你不爱早起。' },
      { text: '这条不应被消费。' },
    ],
    'mock:main',
  );

  beforeAll(async () => {
    db = await makeDb();
    const memoryConfig = { internalToken: INTERNAL, memoryWriteToken: MAIN_TOKEN, logLevel: 'silent' };
    memoryApp = await startApp(createMemoryApp({ db, config: memoryConfig }));
    mainApp = await startApp(
      createMainApp({
        config: {
          port: 0,
          internalToken: INTERNAL,
          memoryServiceUrl: memoryApp.url,
          memoryWriteToken: MAIN_TOKEN,
          orchestratorUrl: 'http://127.0.0.1:1',
          modelId: mainProvider.id,
          maxToolRounds: 8,
          workerWaitMs: 5000,
          logLevel: 'silent',
        },
        provider: mainProvider,
      }),
    );
    orchestrator = createOrchestrator({
      db,
      config: {
        port: 0,
        databaseUrl: '',
        redisUrl: undefined,
        queueDriver: 'inline',
        internalToken: INTERNAL,
        jwtSecret: JWT_SECRET,
        adminUserId: 'owner',
        adminPassword: PASS,
        adminPasswordHash: undefined,
        mainAgentUrl: mainApp.url,
        memoryServiceUrl: memoryApp.url,
        mcpUrl: undefined,
        mcpCapabilitySecret: 'capability-secret-m2-123456',
        approvalVerifyToken: 'verify-token-m2',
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
      },
      env: { ...process.env, MAIN_PROVIDER: 'mock', MAIN_MODEL: 'main' },
      summarizerProvider: new HeuristicMockProvider('mock:summary', 'summary'),
      workerProviderResolver: () => new HeuristicMockProvider('mock:worker', 'worker'),
    });
    orchApp = await startApp(orchestrator.app);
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

  async function login(): Promise<string> {
    const login = await jsonRequest<{ data: { token: string } }>(`${orchApp.url}/api/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ userId: 'owner', password: PASS }),
    });
    expect(login.status).toBe(200);
    return login.body.data.token;
  }

  async function createConversation(token: string, title?: string): Promise<string> {
    const created = await jsonRequest<{ data: { id: string } }>(`${orchApp.url}/api/conversations`, {
      method: 'POST',
      token,
      body: JSON.stringify(title ? { title } : {}),
    });
    expect(created.status).toBe(201);
    return created.body.data.id;
  }

  async function sendAndCollect(token: string, conversationId: string, content: string) {
    const posted = await jsonRequest<{ data: { traceId: string; streamUrl: string } }>(`${orchApp.url}/api/messages`, {
      method: 'POST',
      token,
      body: JSON.stringify({ conversationId, content }),
    });
    expect(posted.status).toBe(200);
    const events = await collectSse(`${orchApp.url}${posted.body.data.streamUrl}`, {
      authorization: `Bearer ${token}`,
    });
    return { traceId: posted.body.data.traceId, events };
  }

  it('saves a fact via tool call and recalls it across turns and a new conversation', async () => {
    const token = await login();
    const conversationA = await createConversation(token, '会话 A');

    const first = await sendAndCollect(token, conversationA, '记住我不爱早起');
    expect(first.events.some((event) => event.type === 'delta' && String(event.text).includes('已记住'))).toBe(true);
    expect(first.events.at(-1)?.type).toBe('done');

    const facts = await db.userFact.findMany({ where: { userId: 'owner' } });
    expect(facts).toHaveLength(1);
    expect(facts[0]?.content).toBe('我不爱早起');
    expect(facts[0]?.source).toBe('manual');
    expect(facts[0]?.priority).toBe(8);

    const second = await sendAndCollect(token, conversationA, '我有什么偏好？');
    expect(second.events.at(-1)?.type).toBe('done');
    const secondRequest = mainProvider.requests[2];
    expect(secondRequest?.system).toContain('我不爱早起');
    expect(secondRequest?.system).toContain('<facts>');

    const conversationB = await createConversation(token, '会话 B');
    const third = await sendAndCollect(token, conversationB, '你还记得我的喜好吗？');
    expect(third.events.at(-1)?.type).toBe('done');
    const thirdRequest = mainProvider.requests[3];
    expect(thirdRequest?.system).toContain('我不爱早起');
    expect(thirdRequest?.messages.at(-1)?.content).toBe('你还记得我的喜好吗？');

    const stored = await db.message.findMany({ where: { conversationId: conversationA }, orderBy: { id: 'asc' } });
    expect(stored.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(stored[1]?.content).toContain('已记住');

    const audit = await db.auditLog.findMany({ where: { traceId: first.traceId } });
    expect(audit.some((entry) => entry.action === 'llm.call' && entry.actor === 'main')).toBe(true);
    expect(audit.some((entry) => entry.action === 'memory.fact.create')).toBe(true);

    const memoryApi = await jsonRequest<{ data: { content: string }[] }>(
      `${orchApp.url}/api/memory/facts`,
      { token },
    );
    expect(memoryApi.body.data.map((fact) => fact.content)).toContain('我不爱早起');

    const auditApi = await jsonRequest<{ data: { action: string; traceId: string }[] }>(
      `${orchApp.url}/api/audit/${first.traceId}`,
      { token },
    );
    expect(auditApi.status).toBe(200);
    expect(auditApi.body.data.every((entry) => entry.traceId === first.traceId)).toBe(true);
    expect(auditApi.body.data.some((entry) => entry.action === 'llm.call')).toBe(true);
    const auditUnauthorized = await jsonRequest(`${orchApp.url}/api/audit/${first.traceId}`);
    expect(auditUnauthorized.status).toBe(401);

    const summary = await orchestrator.conversations.maybeSummarize(
      conversationA,
      new HeuristicMockProvider('mock:summary', 'summary'),
      { summarizeMessageThreshold: 40, summarizeTokenThreshold: 12000, summarizeBatch: 20 },
    );
    expect(summary).toBe(0);
  });

  it('rolls the earliest 20 messages into a summary and keeps raw messages', async () => {
    const userId = 'owner';
    const conversation = await orchestrator.conversations.create(userId, { channel: 'web', title: '长会话' });
    const rows = Array.from({ length: 45 }, (_, index) => ({
      conversationId: conversation.id,
      role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第 ${index + 1} 条消息，内容用于测试滚动摘要。`,
      meta: {},
    }));
    await db.message.createMany({ data: rows });
    const created = await db.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { id: 'asc' },
    });
    const summaryProvider = new HeuristicMockProvider('mock:summary', 'summary');
    const count = await orchestrator.conversations.maybeSummarize(conversation.id, summaryProvider, {
      summarizeMessageThreshold: 40,
      summarizeTokenThreshold: 12000,
      summarizeBatch: 20,
    });
    expect(count).toBe(1);
    const summaries = await db.conversationSummary.findMany({ where: { conversationId: conversation.id } });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.rangeStart).toBe(created[0]?.id);
    expect(summaries[0]?.rangeEnd).toBe(created[19]?.id);
    const context = await orchestrator.conversations.context(conversation.id);
    expect(context.summary).toContain('摘要');
    expect(context.messages).toHaveLength(25);
    expect(context.messages[0]?.content).toContain('第 21 条');
    const rawCount = await db.message.count({ where: { conversationId: conversation.id } });
    expect(rawCount).toBe(45);
  });

  it('rejects unauthenticated access and wrong passwords', async () => {
    const unauth = await jsonRequest(`${orchApp.url}/api/conversations`);
    expect(unauth.status).toBe(401);
    const wrong = await jsonRequest(`${orchApp.url}/api/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ userId: 'owner', password: 'wrong' }),
    });
    expect(wrong.status).toBe(401);
    const forbidden = await jsonRequest(`${orchApp.url}/api/messages`, {
      method: 'POST',
      body: JSON.stringify({ conversationId: 'x', content: 'hi' }),
    });
    expect(forbidden.status).toBe(401);
  });
});

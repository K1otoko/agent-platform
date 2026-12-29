import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import pino from 'pino';
import { Redis } from 'ioredis';
import { ZodError, z } from 'zod';
import {
  ApiError,
  WORKER_TERMINAL_STATUSES,
  approvalCreateSchema,
  approvalDecisionSchema,
  approvalVerifySchema,
  attachmentSchema,
  auditQuerySchema,
  botDefinitionInputSchema,
  botDefinitionUpdateSchema,
  botDispatchSchema,
  createConversationSchema,
  errorBody,
  formatSse,
  loginSchema,
  postMessageSchema,
  signUserToken,
  verifyUserToken,
  workerCreateSchema,
  type ErrorCode,
} from '@agent-platform/shared';
import type { Db } from '@agent-platform/db';
import { currentMainModelId, resolveProvider, type LlmProvider } from '@agent-platform/llm';
import { MemoryClient } from '@agent-platform/memory-client';
import type { OrchestratorConfig } from './config.js';
import {
  requireApprovalVerifyToken,
  requireInternal,
  requireUser,
  secureEqual,
  verifyPassword,
} from './auth.js';
import { TurnEventBus, sseLine } from './event-bus.js';
import { ConversationService } from './conversations.js';
import { TurnRunner } from './turn-runner.js';
import { ApprovalService, type ApprovalExecutor } from './approval-service.js';
import { BotService } from './bot-service.js';
import { AdminService, toAuditEntry } from './admin-service.js';
import {
  WorkerService,
  createWorkerQueue,
  createWorkerRuntime,
  type WorkerQueue,
} from './worker-service.js';
import { reapStaleWorkerRuns } from './worker-reaper.js';

export interface OrchestratorAppDeps {
  db: Db;
  config: OrchestratorConfig;
  env?: NodeJS.ProcessEnv;
  summarizerProvider?: LlmProvider;
  workerProviderResolver?: (model: string) => LlmProvider;
  workerQueue?: WorkerQueue;
  approvalExecutor?: ApprovalExecutor;
}

export interface OrchestratorInstance {
  app: Express;
  events: TurnEventBus;
  conversations: ConversationService;
  approvals: ApprovalService;
  workers: WorkerService;
  bots: BotService;
  admin: AdminService;
  close: () => Promise<void>;
}

const internalTurnSchema = z
  .object({
    userId: z.string().min(1),
    conversationId: z.string().min(1),
    channel: postMessageSchema.shape.channel,
    content: z.string().min(1).max(20000),
    attachments: z.array(attachmentSchema).max(5).optional(),
  })
  .strict();

const approvalListQuerySchema = z.object({ status: z.string().min(1).optional() });
const auditLimitSchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
// Audit filters are exact matches; an empty/blank value means "no filter", which
// keeps the console's URL builder from tripping validation on untouched inputs.
const optionalAuditFilter = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);
const auditListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
  traceId: optionalAuditFilter,
  actor: optionalAuditFilter,
  action: optionalAuditFilter,
});
const projectStatusQuerySchema = z.object({
  status: z.string().min(1).optional(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function routeParam(req: Request, name: string): string {
  const value: unknown = req.params[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

export function createOrchestrator(deps: OrchestratorAppDeps): OrchestratorInstance {
  const { db, config } = deps;
  const env = deps.env ?? process.env;
  const logger = pino({ level: config.logLevel, name: 'orchestrator' });
  const events = new TurnEventBus(config.eventTtlMs);
  const conversations = new ConversationService(db, currentMainModelId(env));
  const summarizer = deps.summarizerProvider ?? resolveProvider(config.summarizerModelId, env, 'summary');
  const turnRunner = new TurnRunner(db, config, conversations, events, summarizer);
  const workerRuntime = createWorkerRuntime(db, config, env, {
    ...(deps.workerProviderResolver !== undefined ? { resolveProvider: deps.workerProviderResolver } : {}),
    logger: logger.child({ component: 'worker-runtime' }),
  });
  const workerQueue = deps.workerQueue ?? createWorkerQueue(workerRuntime, config, logger);
  const workers = new WorkerService(db, config, workerQueue);
  const bots = new BotService(db, config, workers);
  const admin = new AdminService(db, config);
  const approvals = new ApprovalService({
    db,
    config,
    ...(deps.approvalExecutor !== undefined ? { executor: deps.approvalExecutor } : {}),
  });
  const memoryRead = new MemoryClient({
    baseUrl: config.memoryServiceUrl,
    internalToken: config.internalToken,
  });

  const sweeper = setInterval(() => {
    void approvals.expireStale().catch((error: unknown) => {
      logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Approval sweeper failed');
    });
  }, Math.min(30_000, Math.max(1_000, Math.floor(config.approvalTtlMs / 4))));
  sweeper.unref?.();
  const workerReaper = setInterval(() => {
    void reapStaleWorkerRuns(db, { logger }).catch((error: unknown) => {
      logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Worker reaper failed');
    });
  }, 30_000);
  workerReaper.unref?.();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));
  app.use((req, res, next) => {
    const origin = req.header('origin');
    if (origin !== undefined) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'Origin');
      res.setHeader('access-control-allow-headers', 'content-type, authorization, x-trace-id, x-internal-token');
      res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  async function callMainMemory<T>(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): Promise<T> {
    let response: globalThis.Response;
    try {
      response = await fetch(`${config.mainAgentUrl.replace(/\/+$/u, '')}${path}`, {
        method,
        headers: {
          'x-internal-token': config.internalToken,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new ApiError('MEMORY_UNAVAILABLE', `Main memory proxy unreachable: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    let parsed: unknown = {};
    try {
      parsed = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!response.ok) {
      const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined;
      throw new ApiError(
        (typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR') as ErrorCode,
        typeof error?.message === 'string' ? error.message : `Main Agent HTTP ${response.status}`,
      );
    }
    return (parsed as { data: T }).data;
  }

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'orchestrator' });
  });

  app.post('/api/auth/login', async (req, res) => {
    const input = loginSchema.parse(req.body);
    if (input.userId !== config.adminUserId || !verifyPassword(input.password, config.adminPassword, config.adminPasswordHash)) {
      throw new ApiError('UNAUTHORIZED', 'Invalid credentials');
    }
    const token = await signUserToken(input.userId, config.jwtSecret);
    res.json({ data: { token, userId: input.userId } });
  });

  app.get('/api/stream/:traceId', async (req, res, next) => {
    try {
      let userId: string | undefined;
      if (secureEqual(req.header('x-internal-token'), config.internalToken)) {
        userId = undefined;
      } else {
        const header = req.header('authorization') ?? '';
        const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
        if (token === '') throw new ApiError('UNAUTHORIZED', 'Bearer token is required');
        userId = (await verifyUserToken(token, config.jwtSecret)).userId;
      }
      const traceId = routeParam(req, 'traceId');
      if (!events.has(traceId)) throw new ApiError('NOT_FOUND', `Trace ${traceId} not found or expired`);
      if (userId !== undefined && events.owner(traceId) !== userId) throw new ApiError('NOT_FOUND', `Trace ${traceId} not found`);
      const rawAfter = req.header('last-event-id') ?? req.query.after;
      const parsedAfter = typeof rawAfter === 'string' ? Number.parseInt(rawAfter, 10) : 0;
      const afterSeq = Number.isFinite(parsedAfter) && parsedAfter > 0 ? parsedAfter : 0;

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      res.write(': connected\n\n');
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(': heartbeat\n\n');
      }, 15_000);
      heartbeat.unref?.();
      try {
        for await (const stored of events.stream(traceId, afterSeq, controller.signal)) {
          if (res.writableEnded) break;
          res.write(sseLine(stored));
          if (controller.signal.aborted) break;
        }
      } finally {
        clearInterval(heartbeat);
        if (!res.writableEnded) res.end();
      }
    } catch (error) {
      next(error);
    }
  });

  app.post('/internal/approvals/:id/verify', requireApprovalVerifyToken(config.approvalVerifyToken), async (req, res) => {
    const input = approvalVerifySchema.parse(req.body);
    const approval = await approvals.verifyAndConsume(routeParam(req, 'id'), input.tool, input.args);
    res.json({ ok: true, data: approval });
  });

  const api = express.Router();
  api.use(requireUser(config.jwtSecret));

  api.get('/me', (_req, res) => {
    res.json({ data: { userId: res.locals.userId as string } });
  });

  api.get('/admin/overview', async (_req, res) => {
    const userId = res.locals.userId as string;
    res.json({ data: await admin.overview(userId) });
  });

  api.get('/admin/bots', async (_req, res) => {
    res.json({ data: await bots.listAll() });
  });

  api.get('/conversations', async (_req, res) => {
    const userId = res.locals.userId as string;
    res.json({ data: await conversations.list(userId) });
  });

  api.get('/bots', async (_req, res) => {
    res.json({ data: await bots.listEnabled() });
  });

  api.get('/bots/:id', async (req, res) => {
    res.json({ data: await bots.get(routeParam(req, 'id')) });
  });

  api.post('/bots', async (req, res) => {
    const input = botDefinitionInputSchema.parse(req.body);
    res.status(201).json({ data: await bots.create(input, `user:${res.locals.userId as string}`) });
  });

  api.patch('/bots/:id', async (req, res) => {
    const input = botDefinitionUpdateSchema.parse(req.body);
    res.json({ data: await bots.update(routeParam(req, 'id'), input, `user:${res.locals.userId as string}`) });
  });

  api.post('/conversations', async (req, res) => {
    const userId = res.locals.userId as string;
    const input = createConversationSchema.parse(req.body);
    res.status(201).json({ data: await conversations.create(userId, input) });
  });

  api.get('/conversations/:id/messages', async (req, res) => {
    const userId = res.locals.userId as string;
    res.json({ data: await conversations.messages(userId, routeParam(req, 'id')) });
  });

  api.post('/messages', async (req, res) => {
    const userId = res.locals.userId as string;
    const input = postMessageSchema.parse(req.body);
    if (input.userId !== undefined && input.userId !== userId) {
      throw new ApiError('FORBIDDEN_ACTOR', 'userId does not match authenticated user');
    }
    const result = await turnRunner.createTurn({
      userId,
      conversationId: input.conversationId,
      channel: input.channel,
      content: input.content,
      ...(input.attachments !== undefined ? { attachments: input.attachments } : {}),
    });
    res.json({ data: result });
  });

  api.get('/approvals', async (req, res) => {
    const userId = res.locals.userId as string;
    const query = approvalListQuerySchema.parse(req.query);
    res.json({ data: await approvals.list(userId, query.status) });
  });

  api.get('/approvals/:id', async (req, res) => {
    const userId = res.locals.userId as string;
    res.json({ data: await approvals.get(routeParam(req, 'id'), userId) });
  });

  api.post('/approvals/:id/decide', async (req, res) => {
    const userId = res.locals.userId as string;
    const input = approvalDecisionSchema.parse(req.body);
    const id = routeParam(req, 'id');
    await approvals.get(id, userId);
    res.json({ data: await approvals.decide(id, input.decision, `user:${userId}`) });
  });

  api.get('/audit', async (req, res) => {
    const query = auditListQuerySchema.parse(req.query);
    res.json({
      data: await admin.listAudit({
        limit: query.limit,
        ...(query.traceId !== undefined ? { traceId: query.traceId } : {}),
        ...(query.actor !== undefined ? { actor: query.actor } : {}),
        ...(query.action !== undefined ? { action: query.action } : {}),
      }),
    });
  });

  api.get('/audit/:traceId', async (req, res) => {
    const userId = res.locals.userId as string;
    const traceId = routeParam(req, 'traceId');
    if (events.has(traceId) && events.owner(traceId) !== userId) {
      throw new ApiError('NOT_FOUND', `Trace ${traceId} not found`);
    }
    const query = auditLimitSchema.parse(req.query);
    const logs = await db.auditLog.findMany({
      where: { traceId },
      orderBy: { id: 'asc' },
      take: query.limit,
    });
    res.json({
      data: logs.map(toAuditEntry),
    });
  });

  api.get('/memory/facts', async (req, res) => {
    const userId = res.locals.userId as string;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const topic = typeof req.query.topic === 'string' ? req.query.topic : undefined;
    const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : undefined;
    const limit = limitRaw !== undefined && Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, limitRaw)) : undefined;
    const facts = await memoryRead.listFacts({ userId, ...(q !== undefined ? { q } : {}), ...(topic !== undefined ? { topic } : {}), ...(limit !== undefined ? { limit } : {}) });
    res.json({ data: facts });
  });

  api.post('/memory/facts', async (req, res) => {
    const userId = res.locals.userId as string;
    const body = isRecord(req.body) ? req.body : {};
    const fact = await callMainMemory('/internal/memory/facts', 'POST', { ...body, userId });
    res.status(201).json({ data: fact });
  });

  api.patch('/memory/facts/:id', async (req, res) => {
    const fact = await callMainMemory(`/internal/memory/facts/${encodeURIComponent(routeParam(req, 'id'))}`, 'PATCH', req.body);
    res.json({ data: fact });
  });

  api.delete('/memory/facts/:id', async (req, res) => {
    await callMainMemory(`/internal/memory/facts/${encodeURIComponent(routeParam(req, 'id'))}`, 'DELETE');
    res.status(204).end();
  });

  api.get('/memory/projects', async (req, res) => {
    const userId = res.locals.userId as string;
    const query = projectStatusQuerySchema.parse(req.query);
    res.json({ data: await memoryRead.listProjects({ userId, status: query.status }) });
  });

  api.post('/memory/projects', async (req, res) => {
    const userId = res.locals.userId as string;
    const body = isRecord(req.body) ? req.body : {};
    res.status(201).json({ data: await callMainMemory('/internal/memory/projects', 'POST', { ...body, userId }) });
  });

  api.patch('/memory/projects/:id', async (req, res) => {
    res.json({ data: await callMainMemory(`/internal/memory/projects/${encodeURIComponent(routeParam(req, 'id'))}`, 'PATCH', req.body) });
  });

  api.post('/memory/projects/:id/history', async (req, res) => {
    res.status(201).json({ data: await callMainMemory(`/internal/memory/projects/${encodeURIComponent(routeParam(req, 'id'))}/history`, 'POST', req.body) });
  });

  app.use('/api', api);

  const internal = express.Router();
  internal.use(requireInternal(config.internalToken));

  internal.get('/health', async (_req, res) => {
    const probes: Record<string, string> = {};
    try {
      await db.$queryRaw`SELECT 1`;
      probes.db = 'ok';
    } catch {
      probes.db = 'error';
    }
    const probeHttp = async (url: string): Promise<string> => {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
        return response.ok ? 'ok' : 'error';
      } catch {
        return 'error';
      }
    };
    probes.memory = await probeHttp(`${config.memoryServiceUrl.replace(/\/+$/u, '')}/health`);
    probes.mcp = config.mcpUrl === undefined
      ? 'not_configured'
      : await probeHttp(new URL('/health', config.mcpUrl).toString());
    if (config.redisUrl === undefined) {
      probes.redis = 'not_configured';
    } else {
      const redis = new Redis(config.redisUrl, {
        lazyConnect: true,
        connectTimeout: 2000,
        maxRetriesPerRequest: 1,
        retryStrategy: () => null,
      });
      try {
        await redis.connect();
        probes.redis = (await redis.ping()) === 'PONG' ? 'ok' : 'error';
      } catch {
        probes.redis = 'error';
      } finally {
        redis.disconnect();
      }
    }
    const ok = probes.db === 'ok' && probes.memory === 'ok' && probes.mcp !== 'error' && probes.redis !== 'error';
    res.json({ data: { ok, queueDriver: config.queueDriver, probes } });
  });

  internal.post('/turn', async (req, res) => {
    const input = internalTurnSchema.parse(req.body);
    const result = await turnRunner.createTurn(input);
    res.json({ data: result });
  });

  internal.post('/workers', async (req, res) => {
    const input = workerCreateSchema.parse(req.body);
    res.status(201).json({ data: await workers.create(input) });
  });

  internal.get('/bots', async (_req, res) => {
    res.json({ data: await bots.listEnabled() });
  });

  internal.post('/bots/dispatch', async (req, res) => {
    const input = botDispatchSchema.parse(req.body);
    res.status(201).json({ data: await bots.dispatch(input) });
  });

  internal.get('/workers/:id', async (req, res) => {
    res.json({ data: await workers.get(routeParam(req, 'id')) });
  });

  internal.post('/workers/:id/cancel', async (req, res) => {
    res.json({ data: await workers.cancel(routeParam(req, 'id')) });
  });

  internal.post('/approvals', async (req, res) => {
    const input = approvalCreateSchema.parse(req.body);
    res.status(201).json({ data: await approvals.create(input) });
  });

  internal.post('/approvals/:id/decide', async (req, res) => {
    const input = approvalDecisionSchema.parse(req.body);
    res.json({ data: await approvals.decide(routeParam(req, 'id'), input.decision, input.by ?? 'internal') });
  });

  internal.post('/approvals/:id/execute', async (req, res) => {
    res.json({ data: await approvals.execute(routeParam(req, 'id')) });
  });

  app.use('/internal', internal);

  app.use((_req, _res, next) => next(new ApiError('NOT_FOUND', 'Route not found')));

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (error instanceof ApiError) {
      res.status(error.status).json(errorBody(error.code, error.message, error.details));
      return;
    }
    if (error instanceof ZodError) {
      res.status(400).json(errorBody('VALIDATION_FAILED', 'Request validation failed', error.issues));
      return;
    }
    if (error instanceof SyntaxError) {
      res.status(400).json(errorBody('VALIDATION_FAILED', 'Invalid JSON body'));
      return;
    }
    logger.error({ err: error }, 'Unhandled orchestrator error');
    res.status(500).json(errorBody('INTERNAL_ERROR', error instanceof Error ? error.message : 'Internal error'));
  });

  return {
    app,
    events,
    conversations,
    approvals,
    workers,
    bots,
    admin,
    close: async () => {
      clearInterval(sweeper);
      clearInterval(workerReaper);
      await workerQueue.close();
    },
  };
}

import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { pino } from 'pino';
import { ZodError, z } from 'zod';
import {
  ApiError,
  appendProjectHistorySchema,
  createFactSchema,
  createProjectSchema,
  errorBody,
  listFactsQuerySchema,
  projectStatusSchema,
  updateFactSchema,
  updateProjectSchema,
  type ErrorCode,
} from '@agent-platform/shared';
import type { Db } from '@agent-platform/db';
import type { MemoryServiceConfig } from './config.js';
import { requireInternal, requireMainToken } from './auth.js';
import { MemoryService } from './service.js';

export interface MemoryAppDeps {
  db: Db;
  config: Pick<MemoryServiceConfig, 'internalToken' | 'memoryWriteToken' | 'logLevel'>;
}

const idSchema = z.string().regex(/^\d+$/, 'id must be a positive integer');
const projectQuerySchema = z.object({
  userId: z.string().min(1),
  status: projectStatusSchema.optional(),
});

function traceIdOf(req: Request): string | undefined {
  const raw = req.header('x-trace-id');
  return raw === undefined || raw.trim() === '' ? undefined : raw;
}

function auditMeta(req: Request) {
  return { actor: 'main', traceId: traceIdOf(req) };
}

export function createMemoryApp(deps: MemoryAppDeps): Express {
  const logger = pino({ level: deps.config.logLevel, name: 'memory-service' });
  const service = new MemoryService(deps.db);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', async (_req, res) => {
    try {
      await deps.db.$queryRaw`SELECT 1`;
      res.json({ ok: true, service: 'memory-service', database: 'ok' });
    } catch (error) {
      res.status(503).json({ ok: false, service: 'memory-service', database: 'error', message: error instanceof Error ? error.message : 'unknown' });
    }
  });

  app.use(requireInternal(deps.config.internalToken));

  app.get('/facts', async (req, res) => {
    const query = listFactsQuerySchema.parse(req.query);
    const facts = await service.listFacts(query);
    res.json({ data: facts });
  });

  app.post('/facts', requireMainToken(deps.config.memoryWriteToken), async (req, res) => {
    const input = createFactSchema.parse(req.body);
    const fact = await service.createFact(input, auditMeta(req));
    res.status(201).json({ data: fact });
  });

  app.patch('/facts/:id', requireMainToken(deps.config.memoryWriteToken), async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = updateFactSchema.parse(req.body);
    const fact = await service.updateFact(id, input, auditMeta(req));
    res.json({ data: fact });
  });

  app.delete('/facts/:id', requireMainToken(deps.config.memoryWriteToken), async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await service.deleteFact(id, auditMeta(req));
    res.status(204).end();
  });

  app.get('/projects', async (req, res) => {
    const query = projectQuerySchema.parse(req.query);
    const projects = await service.listProjects(query);
    res.json({ data: projects });
  });

  app.post('/projects', requireMainToken(deps.config.memoryWriteToken), async (req, res) => {
    const input = createProjectSchema.parse(req.body);
    const project = await service.createProject(input, auditMeta(req));
    res.status(201).json({ data: project });
  });

  app.patch('/projects/:id', requireMainToken(deps.config.memoryWriteToken), async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = updateProjectSchema.parse(req.body);
    const project = await service.updateProject(id, input, auditMeta(req));
    res.json({ data: project });
  });

  app.post('/projects/:id/history', requireMainToken(deps.config.memoryWriteToken), async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const input = appendProjectHistorySchema.parse(req.body);
    const history = await service.appendProjectHistory(id, input, auditMeta(req));
    res.status(201).json({ data: history });
  });

  app.use((_req, _res, next) => next(new ApiError('NOT_FOUND', 'Route not found')));

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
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
    const status = typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status: unknown }).status) : 500;
    logger.error({ err: error }, 'Unhandled memory-service error');
    const code: ErrorCode = status === 400 ? 'VALIDATION_FAILED' : 'INTERNAL_ERROR';
    res.status(Number.isFinite(status) ? status : 500).json(errorBody(code, error instanceof Error ? error.message : 'Internal error'));
  });

  return app;
}

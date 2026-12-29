import { timingSafeEqual } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import {
  ApiError,
  appendProjectHistorySchema,
  createFactSchema,
  createProjectSchema,
  errorBody,
  formatSse,
  mainInvokeSchema,
  updateFactSchema,
  updateProjectSchema,
} from '@agent-platform/shared';
import { MemoryClient } from '@agent-platform/memory-client';
import type { LlmProvider } from '@agent-platform/llm';
import { MainAgent } from './agent.js';
import type { MainConfig } from './config.js';

export interface MainAppDeps {
  config: MainConfig;
  provider: LlmProvider;
}

function secureEqual(actual: string | undefined, expected: string): boolean {
  if (actual === undefined) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function requireInternal(expected: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!secureEqual(req.header('x-internal-token'), expected)) {
      next(new ApiError('UNAUTHORIZED', 'Valid X-Internal-Token is required'));
      return;
    }
    next();
  };
}

export function createMainApp(deps: MainAppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  const memory = new MemoryClient({
    baseUrl: deps.config.memoryServiceUrl,
    internalToken: deps.config.internalToken,
    mainToken: deps.config.memoryWriteToken,
  });
  const agent = new MainAgent({
    provider: deps.provider,
    maxToolRounds: deps.config.maxToolRounds,
    memory,
    orchestratorUrl: deps.config.orchestratorUrl,
    internalToken: deps.config.internalToken,
    workerWaitMs: deps.config.workerWaitMs,
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'main-agent', provider: deps.provider.id });
  });

  app.post('/internal/memory/facts', requireInternal(deps.config.internalToken), async (req, res) => {
    const input = createFactSchema.parse(req.body);
    const fact = await memory.createFact(input, req.header('x-trace-id'));
    res.status(201).json({ data: fact });
  });

  app.patch('/internal/memory/facts/:id', requireInternal(deps.config.internalToken), async (req, res) => {
    const input = updateFactSchema.parse(req.body);
    const fact = await memory.updateFact(String(req.params.id ?? ''), input, req.header('x-trace-id'));
    res.json({ data: fact });
  });

  app.delete('/internal/memory/facts/:id', requireInternal(deps.config.internalToken), async (req, res) => {
    await memory.deleteFact(String(req.params.id ?? ''), req.header('x-trace-id'));
    res.status(204).end();
  });

  app.post('/internal/memory/projects', requireInternal(deps.config.internalToken), async (req, res) => {
    const input = createProjectSchema.parse(req.body);
    const project = await memory.createProject(input, req.header('x-trace-id'));
    res.status(201).json({ data: project });
  });

  app.patch('/internal/memory/projects/:id', requireInternal(deps.config.internalToken), async (req, res) => {
    const input = updateProjectSchema.parse(req.body);
    const project = await memory.updateProject(String(req.params.id ?? ''), input, req.header('x-trace-id'));
    res.json({ data: project });
  });

  app.post('/internal/memory/projects/:id/history', requireInternal(deps.config.internalToken), async (req, res) => {
    const input = appendProjectHistorySchema.parse(req.body);
    const history = await memory.appendProjectHistory(String(req.params.id ?? ''), input, req.header('x-trace-id'));
    res.status(201).json({ data: history });
  });

  app.post('/invoke', requireInternal(deps.config.internalToken), async (req, res, next) => {
    let input: ReturnType<typeof mainInvokeSchema.parse>;
    try {
      input = mainInvokeSchema.parse(req.body);
    } catch (error) {
      next(error);
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const controller = new AbortController();
    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
        controller.abort();
      }
    });
    const emit = (event: Parameters<typeof formatSse>[0]): void => {
      if (closed || res.writableEnded) return;
      res.write(formatSse(event));
    };
    try {
      await agent.run(
        { ...input, ...(req.header('x-trace-id') ? { traceId: req.header('x-trace-id') } : {}) },
        emit,
        controller.signal,
      );
    } catch (error) {
      if (!closed && !res.writableEnded) {
        const apiError = error instanceof ApiError ? error : new ApiError('PROVIDER_ERROR', error instanceof Error ? error.message : 'Main invocation failed');
        emit({ type: 'error', code: apiError.code, message: apiError.message });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  app.use((_req, _res, next) => next(new ApiError('NOT_FOUND', 'Route not found')));

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof ApiError) {
      res.status(error.status).json(errorBody(error.code, error.message));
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
    res.status(Number.isFinite(status) ? status : 500).json(errorBody('INTERNAL_ERROR', error instanceof Error ? error.message : 'Internal error'));
  });

  return app;
}

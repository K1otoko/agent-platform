import { randomUUID, timingSafeEqual } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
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
  verifyMainToolsToken,
} from '@agent-platform/shared';
import { MemoryClient } from '@agent-platform/memory-client';
import type { LlmProvider } from '@agent-platform/llm';
import { MainAgent } from './agent.js';
import { DshMainAgent } from './dsh-main.js';
import { createMainToolsMcpServer } from './main-tools-mcp.js';
import type { MainToolOptions, ToolContext } from './tools.js';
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
  const toolOptions: MainToolOptions = {
    memory,
    orchestratorUrl: deps.config.orchestratorUrl,
    internalToken: deps.config.internalToken,
    workerWaitMs: deps.config.workerWaitMs,
  };
  const agent = new MainAgent({
    provider: deps.provider,
    maxToolRounds: deps.config.maxToolRounds,
    ...toolOptions,
  });
  const dshAgent = new DshMainAgent(deps.config);
  const activeTurns = new Map<string, ToolContext>();

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'main-agent',
      runtime: deps.config.mainRuntime ?? 'api',
      provider: deps.provider.id,
    });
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
    const requestedTraceId = input.traceId ?? req.header('x-trace-id');
    const traceId = requestedTraceId !== undefined && requestedTraceId.trim() !== '' ? requestedTraceId : randomUUID();
    if (activeTurns.has(traceId)) {
      next(new ApiError('CONFLICT', 'An active Main turn already uses this traceId'));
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
    const toolContext: ToolContext = {
      userId: input.userId,
      conversationId: input.conversationId,
      traceId,
      emit,
      signal: controller.signal,
    };
    activeTurns.set(traceId, toolContext);
    try {
      const runner = (deps.config.mainRuntime ?? 'api') === 'dsh' ? dshAgent : agent;
      await runner.run(
        { ...input, traceId },
        emit,
        controller.signal,
      );
    } catch (error) {
      if (!closed && !res.writableEnded) {
        const apiError = error instanceof ApiError ? error : new ApiError('PROVIDER_ERROR', error instanceof Error ? error.message : 'Main invocation failed');
        emit({ type: 'error', code: apiError.code, message: apiError.message });
      }
    } finally {
      if (activeTurns.get(traceId) === toolContext) activeTurns.delete(traceId);
      if (!res.writableEnded) res.end();
    }
  });

  app.post('/mcp/main', async (req, res) => {
    const secret = deps.config.mcpCapabilitySecret ?? '';
    const header = req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    let capability;
    try {
      if (secret === '' || token === '') throw new ApiError('UNAUTHORIZED', 'Main tools MCP is not configured or token is missing');
      capability = await verifyMainToolsToken(token, secret);
    } catch (error) {
      const apiError = error instanceof ApiError ? error : new ApiError('UNAUTHORIZED', 'Invalid main tools token');
      res.status(apiError.status).json(errorBody(apiError.code, apiError.message));
      return;
    }
    const toolContext = activeTurns.get(capability.traceId);
    if (
      toolContext === undefined ||
      toolContext.userId !== capability.userId ||
      toolContext.conversationId !== capability.conversationId
    ) {
      res.status(409).json({ error: { code: 'TURN_INACTIVE', message: 'No active Main turn matches this capability token' } });
      return;
    }
    const server = createMainToolsMcpServer({ options: toolOptions, ctx: toolContext });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        const apiError = error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR', error instanceof Error ? error.message : 'Main tools MCP failed');
        res.status(apiError.status).json(errorBody(apiError.code, apiError.message));
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  const mcpMethodNotAllowed = (_req: Request, res: Response): void => {
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  };
  app.get('/mcp/main', mcpMethodNotAllowed);
  app.delete('/mcp/main', mcpMethodNotAllowed);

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

import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { pino } from 'pino';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ApiError, errorBody } from '@agent-platform/shared';
import type { McpConfig } from './config.js';
import { authenticateRequest } from './auth.js';
import { FileTools } from './files.js';
import { ShellTools } from './shell.js';
import { PlaywrightBrowserTools, type BrowserTools } from './browser.js';
import { createMcpServer } from './server.js';

export interface McpHttpDeps {
  config: McpConfig;
  browser?: BrowserTools;
  files?: FileTools;
  shell?: ShellTools;
  fetchImpl?: typeof fetch;
}

export interface McpHttpInstance {
  app: Express;
  browser: BrowserTools;
  files: FileTools;
  shell: ShellTools;
  close: () => Promise<void>;
}

export function createMcpHttpApp(deps: McpHttpDeps): McpHttpInstance {
  const { config } = deps;
  const logger = pino({ level: config.logLevel, name: 'mcp-http' });
  const files = deps.files ?? new FileTools(config.workDir);
  const shell = deps.shell ?? new ShellTools(config.workDir, config.shellAllowlist);
  const browser = deps.browser ?? new PlaywrightBrowserTools(
    {
      workDir: config.workDir,
      profileDir: config.browserProfileDir,
      concurrency: config.browserConcurrency,
      headless: config.browserHeadless,
      allowPrivateNetwork: config.allowPrivateNetwork,
    },
    files,
  );
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'mcp-server' });
  });

  app.post('/mcp', async (req, res, next) => {
    let auth;
    try {
      auth = await authenticateRequest(req, config.capabilitySecret);
    } catch (error) {
      const apiError = error instanceof ApiError ? error : new ApiError('UNAUTHORIZED', 'Invalid capability token');
      res.status(apiError.status).json(errorBody(apiError.code, apiError.message));
      return;
    }
    const server = createMcpServer({
      auth,
      config,
      browser,
      files,
      shell,
      ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
    });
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
        next(error);
      } else if (!res.writableEnded) {
        res.end();
      } else {
        logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'MCP transport error');
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response): void => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed' },
      id: null,
    });
  };
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (error instanceof ApiError) {
      res.status(error.status).json(errorBody(error.code, error.message));
      return;
    }
    if (error instanceof SyntaxError) {
      res.status(400).json(errorBody('VALIDATION_FAILED', 'Invalid JSON body'));
      return;
    }
    logger.error({ err: error }, 'Unhandled MCP HTTP error');
    res.status(500).json(errorBody('INTERNAL_ERROR', error instanceof Error ? error.message : 'Internal error'));
  });

  return {
    app,
    browser,
    files,
    shell,
    close: async () => {
      await browser.shutdown();
    },
  };
}

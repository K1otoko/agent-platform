import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  signExecutorToken,
  signWorkerCapability,
} from '@agent-platform/shared';
import { HeuristicMockProvider, ScriptedLlmProvider } from '@agent-platform/llm';
import { McpHttpClient } from '@agent-platform/mcp-client';
import { MemoryClient } from '@agent-platform/memory-client';
import { createOrchestrator, type OrchestratorInstance } from '../apps/orchestrator/dist/app.js';
import type { OrchestratorConfig } from '../apps/orchestrator/dist/config.js';
import { executeMainTool } from '../apps/main-agent/dist/tools.js';
import { createMcpHttpApp, type McpHttpInstance } from '../mcp-server/dist/http.js';
import type { McpConfig } from '../mcp-server/dist/config.js';
import type { BrowserTools } from '../mcp-server/dist/browser.js';
import { ShellTools } from '../mcp-server/dist/shell.js';
import type { Db } from '../packages/db/dist/index.js';
import {
  jsonRequest,
  makeDb,
  resetDb,
  startApp,
  type RunningApp,
} from './helpers/db.js';

const INTERNAL = 'internal-token-m4';
const JWT_SECRET = 'jwt-secret-m4-1234567890';
const PASS = 'admin-pass-m4';
const CAP_SECRET = 'capability-secret-m4-123456';
const VERIFY_TOKEN = 'verify-token-m4';

class FakeBrowser implements BrowserTools {
  calls: { method: string; session: string; args: unknown }[] = [];

  async open(session: string, args: { url: string }): Promise<Record<string, unknown>> {
    this.calls.push({ method: 'open', session, args });
    return { pageId: 'page_fake_1', url: args.url, title: 'Fake Page' };
  }
  async snapshot(session: string, args: { pageId?: string; format: 'png' | 'text' }): Promise<Record<string, unknown>> {
    this.calls.push({ method: 'snapshot', session, args });
    return { pageId: args.pageId ?? 'page_fake_1', format: args.format, text: 'fake text' };
  }
  async click(session: string, args: { pageId?: string; selector?: string; description?: string }): Promise<Record<string, unknown>> {
    this.calls.push({ method: 'click', session, args });
    return { pageId: args.pageId ?? 'page_fake_1', clicked: true };
  }
  async fill(session: string, args: { pageId?: string; selector: string; value: string }): Promise<Record<string, unknown>> {
    this.calls.push({ method: 'fill', session, args });
    return { pageId: args.pageId ?? 'page_fake_1', filled: true };
  }
  async submit(session: string, args: { pageId?: string; selector: string; confirm: true }): Promise<Record<string, unknown>> {
    this.calls.push({ method: 'submit', session, args });
    return { pageId: args.pageId ?? 'page_fake_1', submitted: true, title: 'Fake Page' };
  }
  async scroll(session: string, args: { pageId?: string; direction: 'up' | 'down'; pages?: number }): Promise<Record<string, unknown>> {
    this.calls.push({ method: 'scroll', session, args });
    return { pageId: args.pageId ?? 'page_fake_1', scrolled: true };
  }
  async close(session: string, args: { pageId?: string }): Promise<Record<string, unknown>> {
    this.calls.push({ method: 'close', session, args });
    return { pageId: args.pageId ?? 'page_fake_1', closed: true };
  }
  async shutdown(): Promise<void> {
    this.calls.push({ method: 'shutdown', session: '-', args: {} });
  }
}

describe('M4 approvals and shared MCP execution host', () => {
  let db: Db;
  let fake: FakeBrowser;
  let mcp: McpHttpInstance;
  let mcpApp: RunningApp;
  let mcpConfig: McpConfig;
  let orchestrator: OrchestratorInstance;
  let orchApp: RunningApp;
  let orchConfig: OrchestratorConfig;
  let toolWorkerProvider: ScriptedLlmProvider | undefined;
  const workDir = path.resolve('.tmp', 'm4-work');

  beforeAll(async () => {
    db = await makeDb();
    await fs.rm(workDir, { recursive: true, force: true });
    fake = new FakeBrowser();
    mcpConfig = {
      port: 0,
      workDir,
      browserProfileDir: path.resolve('.tmp', 'm4-profile'),
      browserConcurrency: 2,
      browserHeadless: true,
      allowPrivateNetwork: true,
      capabilitySecret: CAP_SECRET,
      orchestratorUrl: '',
      approvalVerifyToken: VERIFY_TOKEN,
      shellAllowlist: [process.execPath],
      logLevel: 'silent',
    };
    mcp = createMcpHttpApp({ config: mcpConfig, browser: fake });
    mcpApp = await startApp(mcp.app);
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
      mainAgentUrl: 'http://127.0.0.1:1',
      memoryServiceUrl: 'http://127.0.0.1:1',
      mcpUrl: `${mcpApp.url}/mcp`,
      mcpCapabilitySecret: CAP_SECRET,
      approvalVerifyToken: VERIFY_TOKEN,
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
        if (model === 'mock:tool-worker') {
          const provider = new ScriptedLlmProvider(
            [
              { toolCalls: [{ name: 'file_read', args: { path: 'notes/a.txt' } }] },
              { text: '读取完成' },
            ],
            model,
          );
          toolWorkerProvider = provider;
          return provider;
        }
        return new HeuristicMockProvider(model, 'worker');
      },
    });
    orchApp = await startApp(orchestrator.app);
    mcpConfig.orchestratorUrl = orchApp.url;
  });

  beforeEach(async () => {
    await resetDb(db);
    fake.calls = [];
    await fs.rm(workDir, { recursive: true, force: true });
  });

  it('probes the MCP health endpoint at the origin rather than under /mcp', async () => {
    const response = await jsonRequest<{ data: { probes: { mcp: string } } }>(`${orchApp.url}/internal/health`, {
      method: 'GET',
      internalToken: INTERNAL,
    });
    expect(response.status).toBe(200);
    expect(response.body.data.probes.mcp).toBe('ok');
  });

  afterAll(async () => {
    await orchApp.close();
    await orchestrator.close();
    await mcpApp.close();
    await mcp.close();
    await db.$disconnect();
    await fs.rm(workDir, { recursive: true, force: true });
  });

  async function login(): Promise<string> {
    const login = await jsonRequest<{ data: { token: string } }>(`${orchApp.url}/api/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ userId: 'owner', password: PASS }),
    });
    return login.body.data.token;
  }

  async function createApproval(body: Record<string, unknown>) {
    const response = await jsonRequest<{ data: { approvalId: string; status: string; expiresAt: string | null } }>(
      `${orchApp.url}/internal/approvals`,
      {
        method: 'POST',
        internalToken: INTERNAL,
        body: JSON.stringify({ userId: 'owner', conversationId: 'conv_m4', ...body }),
      },
    );
    return response;
  }

  function client(token: string, approvalId?: string): McpHttpClient {
    return new McpHttpClient({
      url: `${mcpApp.url}/mcp`,
      headers: {
        authorization: `Bearer ${token}`,
        ...(approvalId !== undefined ? { 'x-approval-id': approvalId } : {}),
      },
    });
  }

  it('blocks unapproved high-risk calls, executes an approved ticket once, and rejects replay', async () => {
    const token = await login();
    const args = { pageId: 'page_fake_1', selector: '#submit', confirm: true };
    const created = await createApproval({
      actionType: 'web.submit',
      tool: 'browser_submit',
      args,
      summary: '在示例页面提交表单',
    });
    expect(created.status).toBe(201);
    const approvalId = created.body.data.approvalId;
    expect(created.body.data.status).toBe('pending');

    const workerToken = await signWorkerCapability('wr_worker_m4', ['browser_submit'], CAP_SECRET);
    const workerClient = client(workerToken);
    const workerAttempt = await workerClient.callTool('browser_submit', args);
    expect(workerAttempt.ok).toBe(false);
    expect(workerAttempt.error?.code).toBe('APPROVAL_REQUIRED');
    await workerClient.close();

    const bareExecutor = client(await signExecutorToken(CAP_SECRET));
    const noTicket = await bareExecutor.callTool('browser_submit', args);
    expect(noTicket.ok).toBe(false);
    expect(noTicket.error?.code).toBe('APPROVAL_REQUIRED');
    await bareExecutor.close();
    expect(fake.calls.filter((call) => call.method === 'submit')).toHaveLength(0);

    const decided = await jsonRequest<{ data: { status: string; executionResult: { ok: boolean; data?: { submitted: boolean } } } }>(
      `${orchApp.url}/api/approvals/${approvalId}/decide`,
      {
        method: 'POST',
        token,
        body: JSON.stringify({ decision: 'approve' }),
      },
    );
    expect(decided.status).toBe(200);
    expect(decided.body.data.status).toBe('consumed');
    expect(decided.body.data.executionResult.ok).toBe(true);
    expect(decided.body.data.executionResult.data?.submitted).toBe(true);
    expect(fake.calls.filter((call) => call.method === 'submit')).toHaveLength(1);

    const replayClient = client(await signExecutorToken(CAP_SECRET, approvalId), approvalId);
    const replay = await replayClient.callTool('browser_submit', args);
    expect(replay.ok).toBe(false);
    expect(replay.error?.code).toBe('APPROVAL_REQUIRED');
    await replayClient.close();
    expect(fake.calls.filter((call) => call.method === 'submit')).toHaveLength(1);

    const row = await db.approval.findUnique({ where: { id: approvalId } });
    expect(row?.status).toBe('consumed');
    expect(row?.consumedAt).not.toBeNull();
    const audit = await db.auditLog.findMany({ where: { target: approvalId } });
    const actions = audit.map((entry) => entry.action);
    expect(actions).toContain('approval.request');
    expect(actions).toContain('approval.decision');
    expect(actions).toContain('approval.consumed');
    expect(actions).toContain('approval.execute');
  });

  it('binds approval to exact tool arguments', async () => {
    const created = await createApproval({
      actionType: 'web.submit',
      tool: 'browser_submit',
      args: { pageId: 'page_fake_1', selector: '#approved', confirm: true },
      summary: '提交已批准的表单',
    });
    const approvalId = created.body.data.approvalId;
    await db.approval.update({
      where: { id: approvalId },
      data: {
        status: 'approved',
        decidedBy: 'test',
        decidedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const executorToken = await signExecutorToken(CAP_SECRET, approvalId);
    const executor = client(executorToken, approvalId);
    const wrong = await executor.callTool('browser_submit', {
      pageId: 'page_fake_1',
      selector: '#different',
      confirm: true,
    });
    expect(wrong.ok).toBe(false);
    expect(wrong.error?.code).toBe('APPROVAL_REQUIRED');
    const stillApproved = await db.approval.findUnique({ where: { id: approvalId } });
    expect(stillApproved?.status).toBe('approved');
    const right = await executor.callTool('browser_submit', {
      pageId: 'page_fake_1',
      selector: '#approved',
      confirm: true,
    });
    expect(right.ok).toBe(true);
    expect(fake.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    await executor.close();
  });

  it('queues over three pending approvals, promotes on decision, and expires stale tickets', async () => {
    const token = await login();
    const ids: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const created = await createApproval({
        actionType: 'web.submit',
        tool: 'browser_submit',
        args: { pageId: 'page_fake_1', selector: `#form-${index}`, confirm: true },
        summary: `提交表单 ${index}`,
      });
      expect(created.status).toBe(201);
      ids.push(created.body.data.approvalId);
    }
    const before = await db.approval.findMany({ orderBy: { createdAt: 'asc' } });
    expect(before.map((item) => item.status)).toEqual(['pending', 'pending', 'pending', 'queued']);
    expect(before[3]?.expiresAt).toBeNull();

    const rejected = await jsonRequest<{ data: { status: string } }>(`${orchApp.url}/api/approvals/${ids[0]}/decide`, {
      method: 'POST',
      token,
      body: JSON.stringify({ decision: 'reject' }),
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.status).toBe('rejected');
    const promoted = await db.approval.findUnique({ where: { id: ids[3] } });
    expect(promoted?.status).toBe('pending');
    expect(promoted?.expiresAt).not.toBeNull();

    await db.approval.updateMany({
      where: { status: 'pending' },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const listed = await jsonRequest<{ data: { approvalId: string; status: string }[] }>(
      `${orchApp.url}/api/approvals`,
      { token },
    );
    expect(listed.body.data.every((item) => item.status !== 'pending')).toBe(true);
    const expiredAttempt = await jsonRequest<{ error: { code: string } }>(
      `${orchApp.url}/api/approvals/${ids[3]}/decide`,
      {
        method: 'POST',
        token,
        body: JSON.stringify({ decision: 'approve' }),
      },
    );
    expect(expiredAttempt.status).toBe(410);
    expect((expiredAttempt.body as unknown as { error: { code: string } }).error.code).toBe('APPROVAL_EXPIRED');
  });

  it('confines file tools to WORK_DIR and enforces the shell allowlist', async () => {
    const workerToken = await signWorkerCapability('wr_files_m4', ['file_write', 'file_read'], CAP_SECRET);
    const worker = client(workerToken);
    const escaped = await worker.callTool('file_write', { path: '../escape.txt', content: 'bad' });
    expect(escaped.ok).toBe(false);
    expect(escaped.error?.code).toBe('PATH_FORBIDDEN');
    const written = await worker.callTool('file_write', { path: 'notes/a.txt', content: 'hello workdir' });
    expect(written.ok).toBe(true);
    const onDisk = await fs.readFile(path.join(workDir, 'notes', 'a.txt'), 'utf8');
    expect(onDisk).toBe('hello workdir');
    const read = await worker.callTool('file_read', { path: 'notes/a.txt' });
    expect(read.ok).toBe(true);
    expect((read.data as { content: string }).content).toBe('hello workdir');
    const absoluteOutside = await worker.callTool('file_read', { path: path.resolve('package.json') });
    expect(absoluteOutside.ok).toBe(false);
    expect(absoluteOutside.error?.code).toBe('PATH_FORBIDDEN');
    await worker.close();

    const shell = new ShellTools(workDir, [process.execPath]);
    await expect(shell.run({ cmd: 'whoami' })).rejects.toMatchObject({ code: 'PATH_FORBIDDEN' });
    await expect(shell.run({ cmd: process.execPath, args: ['--version'], cwd: '..' })).rejects.toMatchObject({
      code: 'PATH_FORBIDDEN',
    });
  });

  it('lets Main request_approval create a ticket and emit an approval event', async () => {
    const emitted: unknown[] = [];
    const memory = new MemoryClient({ baseUrl: 'http://127.0.0.1:1', internalToken: 'unused' });
    const result = await executeMainTool(
      {
        id: 'call_approval',
        name: 'request_approval',
        args: {
          actionType: 'web.submit',
          tool: 'browser_submit',
          args: { pageId: 'page_fake_1', selector: '#main', confirm: true },
          summary: '主代理请求提交表单',
        },
      },
      {
        memory,
        orchestratorUrl: orchApp.url,
        internalToken: INTERNAL,
        workerWaitMs: 5000,
      },
      {
        userId: 'owner',
        conversationId: 'conv_main_tool',
        traceId: 'tr_main_tool',
        emit: (event) => emitted.push(event),
      },
    );
    expect(result.ok).toBe(true);
    const data = result.data as { approvalId: string; status: string };
    expect(data.status).toBe('pending');
    expect(emitted).toEqual([
      expect.objectContaining({ type: 'approval', approvalId: data.approvalId, actionType: 'web.submit' }),
    ]);
    const row = await db.approval.findUnique({ where: { id: data.approvalId } });
    expect(row?.actor).toBe('main');
    expect(row?.tool).toBe('browser_submit');
  });

  it('runs a Worker tool loop through MCP and logs the tool call in the same trace', async () => {
    await fs.mkdir(path.join(workDir, 'notes'), { recursive: true });
    await fs.writeFile(path.join(workDir, 'notes', 'a.txt'), 'hello workdir', 'utf8');
    toolWorkerProvider = undefined;
    const created = await jsonRequest<{ data: { workerId: string; status: string } }>(
      `${orchApp.url}/internal/workers`,
      {
        method: 'POST',
        internalToken: INTERNAL,
        body: JSON.stringify({
          userId: 'owner',
          conversationId: 'conv_tool_worker',
          task: '读取 notes/a.txt',
          model: 'mock:tool-worker',
          allowedTools: ['file_read'],
          traceId: 'tr_tool_worker',
        }),
      },
    );
    expect(created.status).toBe(201);
    const result = await (async () => {
      const deadline = Date.now() + 5000;
      for (;;) {
        const current = await jsonRequest<{ data: { status: string; output?: { text?: string } } }>(
          `${orchApp.url}/internal/workers/${created.body.data.workerId}`,
          { internalToken: INTERNAL },
        );
        if (current.body.data.status === 'succeeded') return current.body.data;
        if (Date.now() > deadline) throw new Error('Worker tool loop timed out');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();
    expect(result.output?.text).toContain('读取完成');
    expect(toolWorkerProvider?.requests.length).toBe(2);
    const secondRequest = toolWorkerProvider?.requests[1];
    expect(JSON.stringify(secondRequest?.messages)).toContain('hello workdir');
    const audit = await db.auditLog.findMany({ where: { traceId: 'tr_tool_worker' } });
    expect(audit.some((entry) => entry.action === 'mcp.tool' && entry.target === 'file_read' && entry.actor.startsWith('worker:'))).toBe(true);

    const forbiddenGrant = await jsonRequest(`${orchApp.url}/internal/workers`, {
      method: 'POST',
      internalToken: INTERNAL,
      body: JSON.stringify({
        userId: 'owner',
        conversationId: 'conv_tool_worker',
        task: '尝试高危工具',
        model: 'mock:worker',
        allowedTools: ['browser_submit'],
      }),
    });
    expect(forbiddenGrant.status).toBe(400);
  });
});

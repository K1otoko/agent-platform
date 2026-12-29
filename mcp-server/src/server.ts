import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ZodError } from 'zod';
import {
  ApiError,
  TOOL_DEFINITIONS,
  browserClickSchema,
  browserCloseSchema,
  browserFillSchema,
  browserOpenSchema,
  browserScrollSchema,
  browserSnapshotSchema,
  browserSubmitSchema,
  fileDeleteSchema,
  fileReadSchema,
  fileWriteSchema,
  getToolDefinition,
  isHighRiskTool,
  isToolName,
  isWorkerCallableTool,
  shellExecSchema,
  type ToolName,
} from '@agent-platform/shared';
import type { McpConfig } from './config.js';
import type { McpAuthContext } from './auth.js';
import type { FileTools } from './files.js';
import type { ShellTools } from './shell.js';
import type { BrowserTools } from './browser.js';

export interface ToolOutcome {
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

export interface McpToolDeps {
  auth: McpAuthContext;
  config: Pick<McpConfig, 'capabilitySecret' | 'orchestratorUrl' | 'approvalVerifyToken'>;
  browser: BrowserTools;
  files: FileTools;
  shell: ShellTools;
  fetchImpl?: typeof fetch;
}

function failure(code: string, message: string): ToolOutcome {
  return { ok: false, error: { code, message } };
}

function outcomeFromError(error: unknown): ToolOutcome {
  if (error instanceof ApiError) return failure(error.code, error.message);
  if (error instanceof ZodError) return failure('VALIDATION_FAILED', error.issues.map((issue) => issue.message).join('; '));
  return failure('TOOL_ERROR', error instanceof Error ? error.message : 'Tool execution failed');
}

async function verifyApproval(name: ToolName, args: Record<string, unknown>, deps: McpToolDeps): Promise<ToolOutcome | undefined> {
  if (!isHighRiskTool(name)) return undefined;
  if (deps.auth.kind !== 'executor') return failure('APPROVAL_REQUIRED', 'High-risk tools require an approved execution context');
  const approvalId = deps.auth.approvalId;
  if (approvalId === undefined) return failure('APPROVAL_REQUIRED', 'Missing approvalId');
  const baseUrl = deps.config.orchestratorUrl.replace(/\/+$/u, '');
  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/internal/approvals/${encodeURIComponent(approvalId)}/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-approval-verify-token': deps.config.approvalVerifyToken,
      },
      body: JSON.stringify({ tool: name, args }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    return failure('APPROVAL_REQUIRED', `Approval verification unavailable: ${error instanceof Error ? error.message : 'unknown'}`);
  }
  let body: unknown = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  if (!response.ok) {
    const error = typeof body === 'object' && body !== null && 'error' in body
      ? (body as { error?: { code?: unknown; message?: unknown } }).error
      : undefined;
    const code = typeof error?.code === 'string' ? error.code : 'APPROVAL_REQUIRED';
    const message = typeof error?.message === 'string' ? error.message : `Approval verification HTTP ${response.status}`;
    return failure(code, message);
  }
  if (typeof body !== 'object' || body === null || (body as { ok?: unknown }).ok !== true) {
    return failure('APPROVAL_REQUIRED', 'Approval verification was not successful');
  }
  return undefined;
}

function sessionKey(auth: McpAuthContext): string {
  return auth.kind === 'worker' ? `worker:${auth.runId}` : `approval:${auth.approvalId ?? 'none'}`;
}

export async function executeMcpTool(name: ToolName, rawArgs: unknown, deps: McpToolDeps): Promise<ToolOutcome> {
  try {
    const definition = getToolDefinition(name);
    const parsed = definition.inputSchema.parse(rawArgs);
    if (isHighRiskTool(name)) {
      const invalid = await verifyApproval(name, parsed as Record<string, unknown>, deps);
      if (invalid !== undefined) return invalid;
    } else if (deps.auth.kind === 'executor') {
      // An executor token is allowed to read; approval is still checked for all high-risk tools above.
    } else if (!deps.auth.allowedTools.includes(name) || !isWorkerCallableTool(name)) {
      return failure('FORBIDDEN_ACTOR', `Tool not allowed for this Worker: ${name}`);
    }

    const key = sessionKey(deps.auth);
    switch (name) {
      case 'browser_open':
        return { ok: true, data: await deps.browser.open(key, browserOpenSchema.parse(parsed)) };
      case 'browser_snapshot':
        return { ok: true, data: await deps.browser.snapshot(key, browserSnapshotSchema.parse(parsed)) };
      case 'browser_click':
        return { ok: true, data: await deps.browser.click(key, browserClickSchema.parse(parsed)) };
      case 'browser_fill':
        return { ok: true, data: await deps.browser.fill(key, browserFillSchema.parse(parsed)) };
      case 'browser_submit':
        return { ok: true, data: await deps.browser.submit(key, browserSubmitSchema.parse(parsed)) };
      case 'browser_scroll':
        return { ok: true, data: await deps.browser.scroll(key, browserScrollSchema.parse(parsed) as { pageId?: string; direction: 'up' | 'down'; pages?: number }) };
      case 'browser_close':
        return { ok: true, data: await deps.browser.close(key, browserCloseSchema.parse(parsed)) };
      case 'file_read': {
        const input = fileReadSchema.parse(parsed);
        return { ok: true, data: await deps.files.read(input.path) };
      }
      case 'file_write': {
        const input = fileWriteSchema.parse(parsed);
        return { ok: true, data: await deps.files.write(input.path, input.content) };
      }
      case 'file_delete': {
        const input = fileDeleteSchema.parse(parsed);
        return { ok: true, data: await deps.files.delete(input.path) };
      }
      case 'shell_exec': {
        const input = shellExecSchema.parse(parsed);
        return { ok: true, data: await deps.shell.run(input) };
      }
      default:
        return failure('VALIDATION_FAILED', `Unknown tool: ${String(name)}`);
    }
  } catch (error) {
    return outcomeFromError(error);
  }
}

export function createMcpServer(deps: McpToolDeps): McpServer {
  const server = new McpServer({ name: 'agent-platform-mcp', version: '0.1.0' });
  // A worker capability is a least-privilege grant: do not even advertise tools
  // outside its allowedTools list. Keep granted high-risk names visible so an
  // attempted call still gets the explicit APPROVAL_REQUIRED/FORBIDDEN_ACTOR
  // rejection from executeMcpTool. Executor contexts (approval execution) still
  // see every tool; executeMcpTool verifies approval before high-risk execution.
  const workerAllowed =
    deps.auth.kind === 'worker'
      ? new Set(deps.auth.allowedTools.filter((tool) => isToolName(tool)))
      : undefined;
  for (const name of Object.keys(TOOL_DEFINITIONS) as ToolName[]) {
    if (workerAllowed !== undefined && !workerAllowed.has(name)) continue;
    const definition = TOOL_DEFINITIONS[name];
    server.registerTool(
      name,
      {
        description: definition.description,
        inputSchema: definition.inputSchema,
      },
      async (args: Record<string, unknown>) => {
        const result = await executeMcpTool(name, args, deps);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          isError: result.ok === false,
        };
      },
    );
  }
  return server;
}

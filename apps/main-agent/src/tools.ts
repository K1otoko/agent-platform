import { z } from 'zod';
import {
  ApiError,
  createWorkerToolSchema,
  isActionAllowedForTool,
  isHighRiskTool,
  isToolName,
  isWorkerCallableTool,
  memoryWriteSchema,
  requestApprovalToolSchema,
  waitWorkersToolSchema,
  type StreamEvent,
  type ToolName,
} from '@agent-platform/shared';
import type { MemoryClient } from '@agent-platform/memory-client';
import type { ToolCall, ToolSpec } from '@agent-platform/llm';
import { getToolDefinition } from '@agent-platform/shared';
import { sleep } from '@agent-platform/shared';

export interface ToolContext {
  userId: string;
  conversationId: string;
  traceId: string;
  signal?: AbortSignal | undefined;
  emit: (event: StreamEvent) => void;
}

export interface MainToolOptions {
  memory: MemoryClient;
  orchestratorUrl: string;
  internalToken: string;
  workerWaitMs: number;
}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'timeout']);

function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema) as Record<string, unknown>;
}

export const MAIN_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'memory_write',
    description:
      'Create, correct (with id), or delete Main-owned long-term facts and create/update a project. Never output MEMORY_WRITE text blocks.',
    inputSchema: jsonSchemaOf(memoryWriteSchema),
  },
  {
    name: 'create_worker',
    description:
      'Create one ephemeral Worker for a focused sub-task. Workers have no long-term memory; pass minimal context and only non-high-risk allowedTools. Returns workerId with status pending.',
    inputSchema: jsonSchemaOf(createWorkerToolSchema),
  },
  {
    name: 'wait_workers',
    description: 'Wait until the given Worker runs finish or timeout, then return their statuses and outputs.',
    inputSchema: jsonSchemaOf(waitWorkersToolSchema),
  },
  {
    name: 'request_approval',
    description:
      'Create an approval ticket bound to one high-risk tool call. This does not execute the action; the Orchestrator executes only after the user approves.',
    inputSchema: jsonSchemaOf(requestApprovalToolSchema),
  },
];

async function orchestratorRequest<T>(
  options: MainToolOptions,
  path: string,
  method: 'GET' | 'POST',
  traceId: string,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${options.orchestratorUrl.replace(/\/+$/u, '')}${path}`, {
      method,
      headers: {
        'x-internal-token': options.internalToken,
        'x-trace-id': traceId,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new ApiError('INTERNAL_ERROR', `Orchestrator unreachable: ${error instanceof Error ? error.message : 'unknown'}`);
  }
  const text = await response.text();
  let parsed: unknown = {};
  try {
    parsed = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }
  if (!response.ok) {
    const error = typeof parsed === 'object' && parsed !== null && 'error' in parsed
      ? (parsed as { error?: { code?: string; message?: string } }).error
      : undefined;
    throw new ApiError((error?.code ?? 'INTERNAL_ERROR') as ApiError['code'], error?.message ?? `Orchestrator HTTP ${response.status}`);
  }
  return (parsed as { data: T }).data;
}

function errorPayload(error: unknown): { ok: false; error: { code: string; message: string } } {
  if (error instanceof ApiError) return { ok: false, error: { code: error.code, message: error.message } };
  if (error instanceof Error) return { ok: false, error: { code: 'TOOL_ERROR', message: error.message } };
  return { ok: false, error: { code: 'TOOL_ERROR', message: 'Unknown tool error' } };
}

function workerSummary(run: Record<string, unknown>): Record<string, unknown> {
  return {
    workerId: run.workerId ?? run.id,
    status: run.status,
    output: run.output ?? null,
    errorCode: run.errorCode ?? null,
    errorMessage: run.errorMessage ?? null,
    timeoutMs: run.timeoutMs,
  };
}

async function memoryWrite(
  args: unknown,
  options: MainToolOptions,
  ctx: ToolContext,
): Promise<Record<string, unknown>> {
  const input = memoryWriteSchema.parse(args);
  const writtenFacts: unknown[] = [];
  const deleted: string[] = [];
  for (const id of input.deleteFactIds ?? []) {
    await options.memory.deleteFact(id, ctx.traceId);
    deleted.push(id);
  }
  for (const fact of input.facts ?? []) {
    if (fact.delete === true) {
      if (fact.id === undefined) throw new ApiError('VALIDATION_FAILED', 'fact.delete requires id');
      await options.memory.deleteFact(fact.id, ctx.traceId);
      deleted.push(fact.id);
      continue;
    }
    if (fact.id !== undefined) {
      const patch: Record<string, unknown> = {
        topic: fact.topic,
        content: fact.content,
        source: fact.source,
        priority: fact.priority,
      };
      if (fact.validUntil !== undefined) patch.validUntil = fact.validUntil;
      writtenFacts.push(await options.memory.updateFact(fact.id, patch, ctx.traceId));
    } else {
      writtenFacts.push(
        await options.memory.createFact(
          {
            userId: ctx.userId,
            topic: fact.topic,
            content: fact.content,
            source: fact.source,
            priority: fact.priority,
            ...(fact.validUntil !== undefined ? { validUntil: fact.validUntil } : {}),
          },
          ctx.traceId,
        ),
      );
    }
  }
  let project: unknown = null;
  if (input.project !== undefined) {
    if (input.project.id !== undefined) {
      project = await options.memory.updateProject(
        input.project.id,
        {
          title: input.project.title,
          goal: input.project.goal,
          status: input.project.status,
          payload: input.project.payload,
          ...(input.project.reason !== undefined ? { reason: input.project.reason } : {}),
        },
        ctx.traceId,
      );
    } else {
      project = await options.memory.createProject(
        {
          userId: ctx.userId,
          title: input.project.title,
          goal: input.project.goal,
          status: input.project.status,
          payload: input.project.payload,
        },
        ctx.traceId,
      );
    }
  }
  return { writtenFacts, deletedFactIds: deleted, project };
}

async function createWorker(
  args: unknown,
  options: MainToolOptions,
  ctx: ToolContext,
): Promise<Record<string, unknown>> {
  const input = createWorkerToolSchema.parse(args);
  for (const tool of input.allowedTools) {
    if (!isToolName(tool)) throw new ApiError('VALIDATION_FAILED', `Unknown tool in allowedTools: ${tool}`);
    if (!isWorkerCallableTool(tool)) {
      throw new ApiError('VALIDATION_FAILED', `High-risk tool cannot be granted to a Worker: ${tool}`);
    }
  }
  const data = await orchestratorRequest<Record<string, unknown>>(
    options,
    '/internal/workers',
    'POST',
    ctx.traceId,
    {
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      task: input.task,
      ...(input.context !== undefined ? { context: input.context } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      allowedTools: input.allowedTools,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.parentRunId !== undefined ? { parentRunId: input.parentRunId } : {}),
      traceId: ctx.traceId,
    },
  );
  ctx.emit({ type: 'status', stage: 'worker' });
  return data;
}

async function waitWorkers(
  args: unknown,
  options: MainToolOptions,
  ctx: ToolContext,
): Promise<Record<string, unknown>> {
  const input = waitWorkersToolSchema.parse(args);
  const deadline = Date.now() + (input.timeoutMs ?? options.workerWaitMs);
  const latest = new Map<string, Record<string, unknown>>();
  for (;;) {
    if (ctx.signal?.aborted === true) throw new ApiError('INTERNAL_ERROR', 'Wait was aborted');
    await Promise.all(
      input.workerIds.map(async (workerId) => {
        const run = await orchestratorRequest<Record<string, unknown>>(
          options,
          `/internal/workers/${encodeURIComponent(workerId)}`,
          'GET',
          ctx.traceId,
        );
        if (run.userId !== undefined && run.userId !== ctx.userId) {
          throw new ApiError('FORBIDDEN_ACTOR', 'Worker belongs to another user');
        }
        latest.set(workerId, run);
      }),
    );
    const workers = input.workerIds.map((id) => latest.get(id)).filter((value): value is Record<string, unknown> => value !== undefined);
    if (workers.length === input.workerIds.length && workers.every((run) => TERMINAL.has(String(run.status)))) {
      return { workers: workers.map(workerSummary), timedOut: false };
    }
    if (Date.now() >= deadline) {
      return { workers: workers.map(workerSummary), timedOut: true };
    }
    await sleep(150);
  }
}

async function requestApproval(
  args: unknown,
  options: MainToolOptions,
  ctx: ToolContext,
): Promise<Record<string, unknown>> {
  const input = requestApprovalToolSchema.parse(args);
  if (!isToolName(input.tool)) throw new ApiError('VALIDATION_FAILED', `Unknown tool: ${input.tool}`);
  if (!isHighRiskTool(input.tool)) throw new ApiError('VALIDATION_FAILED', `Tool is not high-risk: ${input.tool}`);
  if (!isActionAllowedForTool(input.actionType, input.tool)) {
    throw new ApiError('VALIDATION_FAILED', `Action ${input.actionType} is not valid for tool ${input.tool}`);
  }
  const definition = getToolDefinition(input.tool);
  const parsedArgs = definition.inputSchema.parse(input.args) as Record<string, unknown>;
  const data = await orchestratorRequest<Record<string, unknown>>(
    options,
    '/internal/approvals',
    'POST',
    ctx.traceId,
    {
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      actionType: input.actionType,
      tool: input.tool,
      args: parsedArgs,
      summary: input.summary,
      ...(input.targetUrl !== undefined ? { targetUrl: input.targetUrl } : {}),
      ...(input.screenshotUrl !== undefined ? { screenshotUrl: input.screenshotUrl } : {}),
      traceId: ctx.traceId,
    },
  );
  const approvalId = String(data.approvalId ?? data.id ?? '');
  if (approvalId === '') throw new ApiError('INTERNAL_ERROR', 'Orchestrator returned no approvalId');
  ctx.emit({
    type: 'approval',
    approvalId,
    summary: input.summary,
    actionType: input.actionType,
    status: String(data.status ?? 'pending'),
  });
  return data;
}

export async function executeMainTool(
  call: ToolCall,
  options: MainToolOptions,
  ctx: ToolContext,
): Promise<Record<string, unknown>> {
  try {
    let data: Record<string, unknown>;
    switch (call.name) {
      case 'memory_write':
        data = await memoryWrite(call.args, options, ctx);
        break;
      case 'create_worker':
        data = await createWorker(call.args, options, ctx);
        break;
      case 'wait_workers':
        data = await waitWorkers(call.args, options, ctx);
        break;
      case 'request_approval':
        data = await requestApproval(call.args, options, ctx);
        break;
      default:
        return { ok: false, error: { code: 'VALIDATION_FAILED', message: `Unknown tool: ${call.name}` } };
    }
    return { ok: true, data };
  } catch (error) {
    return errorPayload(error);
  }
}

export type { ToolName };

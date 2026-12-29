import {
  ApiError,
  actionTypeSchema,
  getToolDefinition,
  hashToolArgs,
  isActionAllowedForTool,
  isHighRiskTool,
  isToolName,
  newId,
  newTraceId,
  redactSensitive,
  signExecutorToken,
} from '@agent-platform/shared';
import type { ActionType } from '@agent-platform/shared';
import { appendAudit, Prisma, type Db } from '@agent-platform/db';
import { McpHttpClient, type McpToolResult } from '@agent-platform/mcp-client';
import type { OrchestratorConfig } from './config.js';

type ApprovalRow = NonNullable<Awaited<ReturnType<Db['approval']['findUnique']>>>;

export interface ApprovalDto {
  approvalId: string;
  id: string;
  userId: string;
  conversationId: string | null;
  actor: string;
  actionType: string;
  tool: string;
  args: unknown;
  summary: string;
  targetUrl: string | null;
  screenshotUrl: string | null;
  riskLevel: string;
  status: string;
  traceId: string;
  executionResult: unknown;
  lastError: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
  consumedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toDto(row: ApprovalRow): ApprovalDto {
  return {
    approvalId: row.id,
    id: row.id,
    userId: row.userId,
    conversationId: row.conversationId,
    actor: row.actor,
    actionType: row.actionType,
    tool: row.tool,
    args: redactSensitive(row.args),
    summary: row.summary,
    targetUrl: row.targetUrl,
    screenshotUrl: row.screenshotUrl,
    riskLevel: row.riskLevel,
    status: row.status,
    traceId: row.traceId,
    executionResult: row.executionResult,
    lastError: row.lastError,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    consumedAt: row.consumedAt ? row.consumedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface ApprovalExecutor {
  execute(approval: { id: string; tool: string; args: unknown }): Promise<McpToolResult>;
}

export class McpApprovalExecutor implements ApprovalExecutor {
  constructor(
    private readonly options: {
      mcpUrl: string | undefined;
      capabilitySecret: string;
      clientFactory?: (options: { url: string; headers: Record<string, string> }) => {
        callTool: (name: string, args: unknown) => Promise<McpToolResult>;
        close: () => Promise<void>;
      };
    },
  ) {}

  async execute(approval: { id: string; tool: string; args: unknown }): Promise<McpToolResult> {
    const token = await signExecutorToken(this.options.capabilitySecret, approval.id, 120);
    const headers = { authorization: `Bearer ${token}`, 'x-approval-id': approval.id };
    if (this.options.mcpUrl === undefined) {
      return { ok: false, error: { code: 'MCP_UNAVAILABLE', message: 'MCP_URL is not configured' } };
    }
    const client = this.options.clientFactory !== undefined
      ? this.options.clientFactory({ url: this.options.mcpUrl, headers })
      : new McpHttpClient({ url: this.options.mcpUrl, headers });
    try {
      return await client.callTool(approval.tool, approval.args);
    } catch (error) {
      if (error instanceof ApiError) return { ok: false, error: { code: error.code, message: error.message } };
      return { ok: false, error: { code: 'MCP_UNAVAILABLE', message: error instanceof Error ? error.message : 'MCP error' } };
    } finally {
      await client.close();
    }
  }
}

export interface ApprovalServiceOptions {
  db: Db;
  config: Pick<
    OrchestratorConfig,
    'approvalTtlMs' | 'approvalMaxPending' | 'mcpUrl' | 'mcpCapabilitySecret' | 'approvalVerifyToken'
  >;
  executor?: ApprovalExecutor;
}

export class ApprovalService {
  readonly executor: ApprovalExecutor;

  constructor(private readonly options: ApprovalServiceOptions) {
    this.executor = options.executor ?? new McpApprovalExecutor({
      mcpUrl: options.config.mcpUrl,
      capabilitySecret: options.config.mcpCapabilitySecret,
    });
  }

  private get db(): Db {
    return this.options.db;
  }

  private async audit(input: Parameters<typeof appendAudit>[1]): Promise<void> {
    await appendAudit(this.db, input);
  }

  private async promoteQueued(userId: string): Promise<void> {
    for (let i = 0; i < 50; i += 1) {
      const pending = await this.db.approval.count({ where: { userId, status: 'pending' } });
      if (pending >= this.options.config.approvalMaxPending) return;
      const next = await this.db.approval.findFirst({
        where: { userId, status: 'queued' },
        orderBy: { createdAt: 'asc' },
      });
      if (next === null) return;
      const expiresAt = new Date(Date.now() + this.options.config.approvalTtlMs);
      const updated = await this.db.approval.updateMany({
        where: { id: next.id, status: 'queued' },
        data: { status: 'pending', expiresAt },
      });
      if (updated.count === 0) continue;
      await this.audit({
        actor: 'system',
        action: 'approval.activated',
        target: next.id,
        payload: { userId: next.userId, expiresAt: expiresAt.toISOString() },
        traceId: next.traceId,
      });
    }
  }

  async expireStale(userId?: string): Promise<void> {
    const expired = await this.db.approval.findMany({
      where: {
        status: 'pending',
        expiresAt: { lte: new Date() },
        ...(userId !== undefined ? { userId } : {}),
      },
      select: { id: true, userId: true, traceId: true },
    });
    const affected = new Set<string>();
    for (const item of expired) {
      const result = await this.db.approval.updateMany({
        where: { id: item.id, status: 'pending' },
        data: { status: 'expired', decidedBy: 'system', decidedAt: new Date() },
      });
      if (result.count > 0) {
        affected.add(item.userId);
        await this.audit({
          actor: 'system',
          action: 'approval.expired',
          target: item.id,
          payload: { userId: item.userId },
          traceId: item.traceId,
        });
      }
    }
    for (const id of affected) await this.promoteQueued(id);
  }

  async create(input: {
    userId: string;
    conversationId?: string | undefined;
    actionType: string;
    tool: string;
    args: Record<string, unknown>;
    summary: string;
    targetUrl?: string | undefined;
    screenshotUrl?: string | undefined;
    traceId?: string | undefined;
  }): Promise<ApprovalDto> {
    const actionType = actionTypeSchema.parse(input.actionType) as ActionType;
    if (!isToolName(input.tool)) throw new ApiError('VALIDATION_FAILED', `Unknown tool: ${input.tool}`);
    if (!isHighRiskTool(input.tool)) throw new ApiError('VALIDATION_FAILED', `Tool is not high-risk: ${input.tool}`);
    if (!isActionAllowedForTool(actionType, input.tool)) {
      throw new ApiError('VALIDATION_FAILED', `Action ${actionType} is not valid for tool ${input.tool}`);
    }
    const parsedArgs = getToolDefinition(input.tool).inputSchema.parse(input.args) as Record<string, unknown>;
    await this.expireStale(input.userId);
    const id = newId('ap');
    const traceId = input.traceId ?? newTraceId();
    const argsHash = hashToolArgs(parsedArgs);
    const pending = await this.db.approval.count({ where: { userId: input.userId, status: 'pending' } });
    const active = pending < this.options.config.approvalMaxPending;
    const expiresAt = active ? new Date(Date.now() + this.options.config.approvalTtlMs) : null;
    const row = await this.db.approval.create({
      data: {
        id,
        userId: input.userId,
        conversationId: input.conversationId ?? null,
        actor: 'main',
        actionType,
        tool: input.tool,
        args: parsedArgs as Prisma.InputJsonValue,
        argsHash,
        summary: input.summary,
        targetUrl: input.targetUrl ?? null,
        screenshotUrl: input.screenshotUrl ?? null,
        riskLevel: 'high',
        status: active ? 'pending' : 'queued',
        traceId,
        expiresAt,
      },
    });
    await this.audit({
      actor: 'main',
      action: 'approval.request',
      target: id,
      payload: { userId: input.userId, actionType, tool: input.tool, summary: input.summary, traceId },
      traceId,
    });
    return toDto(row);
  }

  async list(userId: string, status?: string | undefined): Promise<ApprovalDto[]> {
    await this.expireStale(userId);
    const rows = await this.db.approval.findMany({
      where: { userId, ...(status !== undefined ? { status: status as ApprovalRow['status'] } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(toDto);
  }

  async get(id: string, userId?: string): Promise<ApprovalDto> {
    await this.expireStale(userId);
    const row = await this.db.approval.findUnique({ where: { id } });
    if (row === null || (userId !== undefined && row.userId !== userId)) {
      throw new ApiError('NOT_FOUND', `Approval ${id} not found`);
    }
    return toDto(row);
  }

  async decide(id: string, decision: 'approve' | 'reject', by: string): Promise<ApprovalDto> {
    const existing = await this.db.approval.findUnique({ where: { id } });
    if (existing === null) throw new ApiError('NOT_FOUND', `Approval ${id} not found`);
    if (existing.status === 'expired') throw new ApiError('APPROVAL_EXPIRED', 'Approval has expired');
    if (existing.status !== 'pending') {
      throw new ApiError('APPROVAL_NOT_PENDING', `Approval is ${existing.status}, not pending`);
    }
    if (existing.expiresAt !== null && existing.expiresAt <= new Date()) {
      await this.expireStale(existing.userId);
      throw new ApiError('APPROVAL_EXPIRED', 'Approval has expired');
    }
    const result = await this.db.approval.updateMany({
      where: { id, status: 'pending' },
      data: {
        status: decision === 'approve' ? 'approved' : 'rejected',
        decidedBy: by,
        decidedAt: new Date(),
      },
    });
    if (result.count === 0) throw new ApiError('APPROVAL_NOT_PENDING', 'Approval was already decided');
    await this.audit({
      actor: by,
      action: 'approval.decision',
      target: id,
      payload: { decision, userId: existing.userId, actionType: existing.actionType, tool: existing.tool },
      traceId: existing.traceId,
    });
    await this.promoteQueued(existing.userId);
    if (decision === 'reject') return this.get(id);
    return this.execute(id);
  }

  async verifyAndConsume(id: string, tool: string, args: Record<string, unknown>): Promise<ApprovalDto> {
    const response = await this.db.approval.findUnique({ where: { id } });
    if (response === null) throw new ApiError('APPROVAL_REQUIRED', 'Approval not found');
    await this.expireStale(response.userId);
    const row = await this.db.approval.findUnique({ where: { id } });
    if (row === null) throw new ApiError('APPROVAL_REQUIRED', 'Approval not found');
    if (row.status === 'expired' || (row.expiresAt !== null && row.expiresAt <= new Date())) {
      throw new ApiError('APPROVAL_EXPIRED', 'Approval has expired');
    }
    if (row.status !== 'approved') {
      throw new ApiError('APPROVAL_REQUIRED', `Approval is ${row.status}, not approved`);
    }
    if (row.tool !== tool || row.argsHash !== hashToolArgs(args)) {
      throw new ApiError('APPROVAL_REQUIRED', 'Approved action does not match the requested tool or arguments');
    }
    const result = await this.db.approval.updateMany({
      where: { id, status: 'approved', tool, argsHash: row.argsHash, expiresAt: { gt: new Date() } },
      data: { status: 'consumed', consumedAt: new Date() },
    });
    if (result.count === 0) {
      const latest = await this.db.approval.findUnique({ where: { id } });
      if (latest?.status === 'expired' || (latest?.expiresAt !== null && latest?.expiresAt !== undefined && latest.expiresAt <= new Date())) {
        throw new ApiError('APPROVAL_EXPIRED', 'Approval has expired');
      }
      throw new ApiError('APPROVAL_REQUIRED', 'Approval was already consumed or no longer valid');
    }
    await this.audit({
      actor: 'mcp',
      action: 'approval.consumed',
      target: id,
      payload: { actionType: row.actionType, tool },
      traceId: row.traceId,
    });
    const consumed = await this.db.approval.findUnique({ where: { id } });
    if (consumed === null) throw new ApiError('NOT_FOUND', `Approval ${id} not found`);
    return toDto(consumed);
  }

  async execute(id: string): Promise<ApprovalDto> {
    const row = await this.db.approval.findUnique({ where: { id } });
    if (row === null) throw new ApiError('NOT_FOUND', `Approval ${id} not found`);
    if (row.status !== 'approved') return toDto(row);
    if (row.expiresAt !== null && row.expiresAt <= new Date()) {
      await this.expireStale(row.userId);
      return this.get(id);
    }
    const startedAt = Date.now();
    let result: McpToolResult;
    try {
      result = await this.executor.execute({ id: row.id, tool: row.tool, args: row.args });
    } catch (error) {
      result = {
        ok: false,
        error: error instanceof ApiError
          ? { code: error.code, message: error.message }
          : { code: 'TOOL_ERROR', message: error instanceof Error ? error.message : 'Execution failed' },
      };
    }
    await this.db.approval.update({
      where: { id },
      data: {
        executionResult: result as unknown as Prisma.InputJsonValue,
        lastError: result.ok ? null : (result.error?.message ?? 'Execution failed'),
      },
    });
    await this.audit({
      actor: 'orchestrator',
      action: 'approval.execute',
      target: id,
      payload: { userId: row.userId, actionType: row.actionType, tool: row.tool },
      result: { ok: result.ok, ...(result.error !== undefined ? { error: result.error } : {}) },
      durationMs: Date.now() - startedAt,
      traceId: row.traceId,
    });
    return this.get(id);
  }
}

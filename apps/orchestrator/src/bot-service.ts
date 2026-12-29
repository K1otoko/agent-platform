import {
  ApiError,
  botDefinitionInputSchema,
  botDefinitionUpdateSchema,
  botDispatchSchema,
  isWorkerCallableTool,
  newTraceId,
  type BotDefinitionInput,
  type BotDefinitionUpdateInput,
  type BotDispatchInput,
} from '@agent-platform/shared';
import { appendAudit, Prisma, type Db } from '@agent-platform/db';
import type { OrchestratorConfig } from './config.js';
import { KeyedMutex } from './keyed-mutex.js';
import type { WorkerDto, WorkerService } from './worker-service.js';

export interface BotDto {
  id: string;
  name: string;
  role: string;
  description: string;
  capabilities: string[];
  runtime: string;
  provider: string | null;
  model: string | null;
  allowedTools: string[];
  environmentProfile: string | null;
  memoryPolicy: string;
  approvalPolicy: string;
  limits: { timeoutMs?: number; maxConcurrent?: number };
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

type BotRow = {
  id: string;
  name: string;
  role: string;
  description: string;
  capabilities: unknown;
  runtime: string;
  runtimeConfig: unknown;
  systemPrompt: string | null;
  skillRefs: unknown;
  allowedTools: unknown;
  environmentProfile: string | null;
  memoryPolicy: string;
  approvalPolicy: string;
  limits: unknown;
  outputSchema: unknown;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function parseLimits(value: unknown): { timeoutMs?: number; maxConcurrent?: number } {
  if (!isRecord(value)) return {};
  const limits: { timeoutMs?: number; maxConcurrent?: number } = {};
  if (typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs)) limits.timeoutMs = value.timeoutMs;
  if (typeof value.maxConcurrent === 'number' && Number.isFinite(value.maxConcurrent)) limits.maxConcurrent = value.maxConcurrent;
  return limits;
}

function safeRuntimeConfig(value: unknown): { provider: string | null; model: string | null } {
  if (!isRecord(value)) return { provider: null, model: null };
  return {
    provider: typeof value.provider === 'string' && value.provider.length > 0 ? value.provider : null,
    model: typeof value.model === 'string' && value.model.length > 0 ? value.model : null,
  };
}

function toBotDto(row: BotRow): BotDto {
  const runtime = safeRuntimeConfig(row.runtimeConfig);
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    description: row.description,
    capabilities: toStringArray(row.capabilities),
    runtime: row.runtime,
    provider: runtime.provider,
    model: runtime.model,
    allowedTools: toStringArray(row.allowedTools),
    environmentProfile: row.environmentProfile,
    memoryPolicy: row.memoryPolicy,
    approvalPolicy: row.approvalPolicy,
    limits: parseLimits(row.limits),
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Platform-managed specialist agents. Bot definitions are persistent; every
 * dispatch creates a fresh, one-shot worker_run.
 */
export class BotService {
  private readonly dispatchLocks = new KeyedMutex();

  constructor(
    private readonly db: Db,
    private readonly config: OrchestratorConfig,
    private readonly workers: WorkerService,
  ) {}

  async listEnabled(): Promise<BotDto[]> {
    const rows = await this.db.botDefinition.findMany({
      where: { enabled: true },
      orderBy: { name: 'asc' },
    });
    return rows.map(toBotDto);
  }

  /**
   * Full registry for the Admin Console, including disabled definitions.
   * `listEnabled()` (and therefore `/api/bots` and `/internal/bots`) stays
   * enabled-only for Main and the chat UI.
   */
  async listAll(): Promise<BotDto[]> {
    const rows = await this.db.botDefinition.findMany({
      orderBy: [{ enabled: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toBotDto);
  }

  async get(id: string): Promise<BotDto> {
    const row = await this.db.botDefinition.findUnique({ where: { id } });
    if (row === null) throw new ApiError('NOT_FOUND', `Bot ${id} not found`);
    return toBotDto(row);
  }

  private validateRuntimeAndTools(runtime: string, allowedTools: string[]): void {
    if (runtime !== 'dsh' && runtime !== 'api') {
      throw new ApiError('VALIDATION_FAILED', `Bot runtime ${runtime} is not enabled in V1`);
    }
    for (const tool of allowedTools) {
      if (!isWorkerCallableTool(tool)) {
        throw new ApiError('VALIDATION_FAILED', `High-risk or unknown tool cannot be granted to a Bot: ${tool}`);
      }
    }
  }

  async create(raw: BotDefinitionInput, actor = 'user'): Promise<BotDto> {
    const input = botDefinitionInputSchema.parse(raw);
    this.validateRuntimeAndTools(input.runtime, input.allowedTools);
    const existing = await this.db.botDefinition.findUnique({ where: { id: input.id } });
    if (existing !== null) throw new ApiError('CONFLICT', `Bot ${input.id} already exists`);
    let row: Awaited<ReturnType<Db['botDefinition']['create']>>;
    try {
      row = await this.db.botDefinition.create({
        data: {
          id: input.id,
          name: input.name,
          role: input.role,
          description: input.description,
          capabilities: input.capabilities as Prisma.InputJsonValue,
          runtime: input.runtime,
          runtimeConfig: input.runtimeConfig as Prisma.InputJsonValue,
          systemPrompt: input.systemPrompt ?? null,
          skillRefs: input.skillRefs as Prisma.InputJsonValue,
          allowedTools: input.allowedTools as Prisma.InputJsonValue,
          environmentProfile: input.environmentProfile ?? null,
          limits: input.limits as Prisma.InputJsonValue,
          ...(input.outputSchema !== undefined ? { outputSchema: input.outputSchema as Prisma.InputJsonValue } : {}),
          enabled: input.enabled,
        },
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'P2002') {
        throw new ApiError('CONFLICT', `Bot ${input.id} already exists`);
      }
      throw error;
    }
    await appendAudit(this.db, {
      actor,
      action: 'bot.create',
      target: input.id,
      payload: {
        fields: Object.keys(input),
        runtime: input.runtime,
        allowedTools: input.allowedTools,
        enabled: input.enabled,
        limits: input.limits,
      },
    });
    return toBotDto(row);
  }

  async update(id: string, raw: BotDefinitionUpdateInput, actor = 'user'): Promise<BotDto> {
    const input = botDefinitionUpdateSchema.parse(raw);
    const existing = await this.db.botDefinition.findUnique({ where: { id } });
    if (existing === null) throw new ApiError('NOT_FOUND', `Bot ${id} not found`);
    const runtime = input.runtime ?? existing.runtime;
    const allowedTools = input.allowedTools ?? toStringArray(existing.allowedTools);
    this.validateRuntimeAndTools(runtime, allowedTools);
    const data: Prisma.BotDefinitionUpdateInput = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.capabilities !== undefined ? { capabilities: input.capabilities as Prisma.InputJsonValue } : {}),
      ...(input.runtime !== undefined ? { runtime: input.runtime } : {}),
      ...(input.runtimeConfig !== undefined ? { runtimeConfig: input.runtimeConfig as Prisma.InputJsonValue } : {}),
      ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
      ...(input.skillRefs !== undefined ? { skillRefs: input.skillRefs as Prisma.InputJsonValue } : {}),
      ...(input.allowedTools !== undefined ? { allowedTools: input.allowedTools as Prisma.InputJsonValue } : {}),
      ...(input.environmentProfile !== undefined ? { environmentProfile: input.environmentProfile } : {}),
      ...(input.limits !== undefined ? { limits: input.limits as Prisma.InputJsonValue } : {}),
      ...(input.outputSchema !== undefined ? { outputSchema: input.outputSchema as Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    };
    const row = await this.db.botDefinition.update({ where: { id }, data });
    await appendAudit(this.db, {
      actor,
      action: 'bot.update',
      target: id,
      payload: {
        fields: Object.keys(input),
        ...(input.runtime !== undefined ? { runtime: input.runtime } : {}),
        ...(input.allowedTools !== undefined ? { allowedTools: input.allowedTools } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.limits !== undefined ? { limits: input.limits } : {}),
      },
    });
    return toBotDto(row);
  }

  async dispatch(raw: BotDispatchInput): Promise<WorkerDto> {
    const input = botDispatchSchema.parse(raw);
    return this.dispatchLocks.run(input.botId, () => this.dispatchLocked(input));
  }

  private async dispatchLocked(input: BotDispatchInput): Promise<WorkerDto> {
    const bot = await this.db.botDefinition.findUnique({ where: { id: input.botId } });
    if (bot === null || !bot.enabled) throw new ApiError('NOT_FOUND', `Bot ${input.botId} not found or disabled`);
    if (bot.memoryPolicy !== 'none' || bot.approvalPolicy !== 'platform-gated') {
      throw new ApiError('VALIDATION_FAILED', 'Bot memory/approval policy cannot be elevated');
    }
    this.validateRuntimeAndTools(bot.runtime, toStringArray(bot.allowedTools));
    // DSH Bots are only executed by the BullMQ worker process; the inline queue
    // runs the API WorkerRuntime, which cannot execute DSH runs.
    if (bot.runtime === 'dsh' && this.config.queueDriver !== 'bullmq') {
      throw new ApiError('VALIDATION_FAILED', 'DSH Bots require QUEUE_DRIVER=bullmq');
    }
    const allowedTools = toStringArray(bot.allowedTools);
    const limits = parseLimits(bot.limits);
    if (limits.maxConcurrent !== undefined) {
      const active = await this.db.workerRun.count({
        where: { botId: bot.id, status: { in: ['pending', 'running'] } },
      });
      if (active >= limits.maxConcurrent) {
        throw new ApiError('WORKER_LIMIT', `Bot ${bot.id} reached its concurrency limit of ${limits.maxConcurrent}`);
      }
    }
    const botRuntime = isRecord(bot.runtimeConfig) ? bot.runtimeConfig : {};
    const configuredModel = typeof botRuntime.model === 'string' && botRuntime.model.length > 0 ? botRuntime.model : undefined;
    const model = bot.runtime === 'dsh'
      ? `dsh:${configuredModel ?? 'default'}`
      : configuredModel ?? this.config.workerDefaultModel;
    const runtimeTimeout = limits.timeoutMs ?? this.config.workerDefaultTimeoutMs;
    const timeoutMs = Math.max(100, Math.min(input.timeoutMs ?? runtimeTimeout, runtimeTimeout));
    const traceId = input.traceId ?? newTraceId();
    return this.workers.create(
      {
        userId: input.userId,
        conversationId: input.conversationId,
        task: input.task,
        ...(input.context !== undefined ? { context: input.context } : {}),
        model,
        allowedTools,
        timeoutMs,
        traceId,
      },
      {
        botId: bot.id,
        runtime: bot.runtime,
        ...(input.expectedOutput !== undefined ? { expectedOutput: input.expectedOutput } : {}),
      },
    );
  }
}

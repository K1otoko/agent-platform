import { Queue as BullQueue } from 'bullmq';
import { Redis } from 'ioredis';
import { pino, type Logger } from 'pino';
import {
  ApiError,
  WORKER_QUEUE_NAME,
  WORKER_TERMINAL_STATUSES,
  isToolName,
  isWorkerCallableTool,
  newId,
  newTraceId,
  type WorkerCreateInput,
} from '@agent-platform/shared';
import { appendAudit, type Db } from '@agent-platform/db';
import type { LlmProvider } from '@agent-platform/llm';
import { WorkerRuntime } from '@agent-platform/worker-runtime';
import type { OrchestratorConfig } from './config.js';
import { KeyedMutex } from './keyed-mutex.js';

export interface WorkerQueue {
  enqueue(runId: string): Promise<void>;
  cancel?: (runId: string) => Promise<void>;
  close: () => Promise<void>;
}

export class InlineWorkerQueue implements WorkerQueue {
  private readonly active = new Set<Promise<void>>();

  constructor(
    private readonly runtime: WorkerRuntime,
    private readonly logger: Logger = pino({ level: 'silent' }),
  ) {}

  async enqueue(runId: string): Promise<void> {
    const task = this.runtime.run(runId).catch((error: unknown) => {
      this.logger.error({ err: error instanceof Error ? error.message : String(error), runId }, 'Inline worker crashed');
    });
    this.active.add(task);
    void task.finally(() => this.active.delete(task));
  }

  async cancel(runId: string): Promise<void> {
    this.runtime.cancel(runId);
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.active]);
  }
}

export class BullMqWorkerQueue implements WorkerQueue {
  private readonly queue: BullQueue;
  private readonly redis: Redis;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.queue = new BullQueue(WORKER_QUEUE_NAME, { connection: this.redis });
  }

  async enqueue(runId: string): Promise<void> {
    await this.queue.add('run', { runId }, {
      jobId: runId,
      removeOnComplete: 1000,
      removeOnFail: 1000,
    });
  }

  async cancel(runId: string): Promise<void> {
    try {
      const job = await this.queue.getJob(runId);
      if (job !== undefined) await job.remove();
    } catch {
      // A running job may already be locked; WorkerRuntime re-checks the DB status.
    }
  }

  async close(): Promise<void> {
    await this.queue.close();
    await this.redis.quit();
  }
}

export function createWorkerRuntime(
  db: Db,
  config: OrchestratorConfig,
  env: NodeJS.ProcessEnv,
  options: { resolveProvider?: (model: string) => LlmProvider; logger?: Logger } = {},
): WorkerRuntime {
  const logger = options.logger ?? pino({ level: config.logLevel, name: 'worker-runtime' });
  return new WorkerRuntime({
    db,
    env,
    ...(options.resolveProvider !== undefined ? { resolveProvider: options.resolveProvider } : {}),
    ...(config.mcpUrl !== undefined
      ? { mcp: { url: config.mcpUrl, capabilitySecret: config.mcpCapabilitySecret } }
      : {}),
    logger,
  });
}

export function createWorkerQueue(
  runtime: WorkerRuntime,
  config: Pick<OrchestratorConfig, 'queueDriver' | 'redisUrl'>,
  logger?: Logger,
): WorkerQueue {
  if (config.queueDriver === 'bullmq') {
    if (config.redisUrl === undefined) throw new Error('REDIS_URL is required when QUEUE_DRIVER=bullmq');
    return new BullMqWorkerQueue(config.redisUrl);
  }
  return new InlineWorkerQueue(runtime, logger);
}

export interface WorkerDto {
  workerId: string;
  id: string;
  userId: string;
  conversationId: string;
  botId: string | null;
  runtime: string;
  parentRunId: string | null;
  depth: number;
  task: string;
  model: string;
  allowedTools: string[];
  status: string;
  output: unknown;
  artifacts: unknown;
  errorCode: string | null;
  errorMessage: string | null;
  timeoutMs: number;
  traceId: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

function toDto(row: {
  id: string;
  userId: string;
  conversationId: string;
  botId: string | null;
  runtime: string;
  parentRunId: string | null;
  depth: number;
  task: string;
  model: string;
  allowedTools: unknown;
  status: string;
  output: unknown;
  artifacts: unknown;
  errorCode: string | null;
  errorMessage: string | null;
  timeoutMs: number;
  traceId: string;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}): WorkerDto {
  return {
    workerId: row.id,
    id: row.id,
    userId: row.userId,
    conversationId: row.conversationId,
    botId: row.botId,
    runtime: row.runtime,
    parentRunId: row.parentRunId,
    depth: row.depth,
    task: row.task,
    model: row.model,
    allowedTools: Array.isArray(row.allowedTools)
      ? row.allowedTools.filter((tool): tool is string => typeof tool === 'string')
      : [],
    status: row.status,
    output: row.output,
    artifacts: row.artifacts,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    timeoutMs: row.timeoutMs,
    traceId: row.traceId,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export class WorkerService {
  private readonly admissionLocks = new KeyedMutex();

  constructor(
    private readonly db: Db,
    private readonly config: OrchestratorConfig,
    private readonly queue: WorkerQueue,
  ) {}

  async create(
    input: WorkerCreateInput,
    meta?: { botId: string; runtime: string; expectedOutput?: string },
  ): Promise<WorkerDto> {
    return this.admissionLocks.run(input.userId, () => this.createLocked(input, meta));
  }

  private async createLocked(
    input: WorkerCreateInput,
    meta?: { botId: string; runtime: string; expectedOutput?: string },
  ): Promise<WorkerDto> {
    for (const tool of input.allowedTools) {
      if (!isToolName(tool)) throw new ApiError('VALIDATION_FAILED', `Unknown tool: ${tool}`);
      if (!isWorkerCallableTool(tool)) throw new ApiError('VALIDATION_FAILED', `High-risk tool cannot be granted to Worker: ${tool}`);
    }
    let depth = 1;
    if (input.parentRunId !== undefined) {
      const parent = await this.db.workerRun.findUnique({ where: { id: input.parentRunId } });
      if (parent === null) throw new ApiError('NOT_FOUND', `Parent Worker ${input.parentRunId} not found`);
      if (parent.userId !== input.userId) throw new ApiError('FORBIDDEN_ACTOR', 'Parent Worker belongs to another user');
      depth = parent.depth + 1;
      if (depth > this.config.workerMaxDepth) {
        throw new ApiError('VALIDATION_FAILED', `Worker nesting depth ${depth} exceeds maximum ${this.config.workerMaxDepth}`);
      }
    }
    const active = await this.db.workerRun.count({
      where: { userId: input.userId, status: { in: ['pending', 'running'] } },
    });
    if (active >= this.config.workerMaxConcurrent) {
      throw new ApiError('WORKER_LIMIT', `Maximum ${this.config.workerMaxConcurrent} concurrent Workers reached`);
    }
    const id = newId('wr');
    const traceId = input.traceId ?? newTraceId();
    const run = await this.db.workerRun.create({
      data: {
        id,
        userId: input.userId,
        conversationId: input.conversationId,
        ...(meta !== undefined ? { botId: meta.botId, runtime: meta.runtime } : {}),
        parentRunId: input.parentRunId ?? null,
        depth,
        task: input.task,
        context: input.context ?? null,
        model: input.model ?? this.config.workerDefaultModel,
        allowedTools: input.allowedTools,
        status: 'pending',
        input: {
          allowedTools: input.allowedTools,
          ...(input.context !== undefined ? { context: input.context } : {}),
          ...(meta?.expectedOutput !== undefined ? { expectedOutput: meta.expectedOutput } : {}),
        },
        timeoutMs: input.timeoutMs ?? this.config.workerDefaultTimeoutMs,
        traceId,
      },
    });
    await appendAudit(this.db, {
      actor: 'main',
      action: 'worker.create',
      target: id,
      payload: {
        userId: input.userId,
        conversationId: input.conversationId,
        depth,
        model: run.model,
        allowedTools: input.allowedTools,
        ...(meta !== undefined ? { botId: meta.botId, runtime: meta.runtime } : {}),
      },
      traceId,
    });
    try {
      await this.queue.enqueue(id);
    } catch (error) {
      await this.db.workerRun.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: 'failed',
          errorCode: 'INTERNAL_ERROR',
          errorMessage: error instanceof Error ? error.message : 'Queue enqueue failed',
          finishedAt: new Date(),
        },
      });
      throw new ApiError('INTERNAL_ERROR', `Worker enqueue failed: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    return toDto(run);
  }

  async get(id: string): Promise<WorkerDto> {
    const row = await this.db.workerRun.findUnique({ where: { id } });
    if (row === null) throw new ApiError('NOT_FOUND', `Worker ${id} not found`);
    return toDto(row);
  }

  async cancel(id: string): Promise<WorkerDto> {
    const row = await this.db.workerRun.findUnique({ where: { id } });
    if (row === null) throw new ApiError('NOT_FOUND', `Worker ${id} not found`);
    if ((WORKER_TERMINAL_STATUSES as readonly string[]).includes(row.status)) return toDto(row);
    await this.db.workerRun.updateMany({
      where: { id, status: { in: ['pending', 'running'] } },
      data: { status: 'cancelled', finishedAt: new Date() },
    });
    await this.queue.cancel?.(id);
    await appendAudit(this.db, {
      actor: 'main',
      action: 'worker.transition',
      target: id,
      payload: { from: row.status, to: 'cancelled' },
      traceId: row.traceId,
    });
    return this.get(id);
  }
}

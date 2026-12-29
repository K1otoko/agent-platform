import { Redis } from 'ioredis';
import { Worker } from 'bullmq';
import { pino } from 'pino';
import { createDb } from '@agent-platform/db';
import { intEnv, optionalEnv, requireEnv, WORKER_QUEUE_NAME } from '@agent-platform/shared';
import { WorkerRuntime } from '@agent-platform/worker-runtime';
import { DshBotRuntime } from './dsh-bot.js';

const logger = pino({ level: optionalEnv(process.env, 'LOG_LEVEL', 'info'), name: 'worker' });
const db = createDb(requireEnv(process.env, 'DATABASE_URL'));
const redis = new Redis(requireEnv(process.env, 'REDIS_URL'), { maxRetriesPerRequest: null });
const mcpUrl = process.env.MCP_URL;
const mcpSecret = process.env.MCP_CAPABILITY_SECRET;
const runtime = new WorkerRuntime({
  db,
  env: process.env,
  ...(mcpUrl && mcpSecret ? { mcp: { url: mcpUrl, capabilitySecret: mcpSecret } } : {}),
  maxToolRounds: intEnv(process.env, 'WORKER_MAX_TOOL_ROUNDS', 4, 1, 16),
  maxOutputTokens: intEnv(process.env, 'WORKER_MAX_OUTPUT_TOKENS', 8000, 100, 64000),
  logger,
});
const dshBots = new DshBotRuntime({
  db,
  env: process.env,
  ...(mcpUrl && mcpSecret ? { mcp: { url: mcpUrl, capabilitySecret: mcpSecret } } : {}),
  maxOutputTokens: intEnv(process.env, 'WORKER_MAX_OUTPUT_TOKENS', 8000, 100, 64000),
  logger,
});

const worker = new Worker(
  WORKER_QUEUE_NAME,
  async (job) => {
    const runId = job.data?.runId;
    if (typeof runId !== 'string') throw new Error('Worker job is missing runId');
    // Route by the persisted runtime; each runtime owns its own run transitions.
    const run = await db.workerRun.findUnique({ where: { id: runId }, select: { runtime: true } });
    if (run?.runtime === 'dsh') {
      await dshBots.run(runId);
      return;
    }
    await runtime.run(runId);
  },
  {
    connection: redis,
    concurrency: intEnv(process.env, 'WORKER_PROCESS_CONCURRENCY', 1, 1, 16),
  },
);

worker.on('ready', () => logger.info({ queue: WORKER_QUEUE_NAME }, 'Worker process ready'));
worker.on('failed', (job, error) => logger.error({ jobId: job?.id, err: error.message }, 'Worker job failed'));

async function shutdown(): Promise<void> {
  await worker.close();
  await redis.quit();
  await db.$disconnect();
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

import { intEnv, optionalEnv, requireEnv } from '@agent-platform/shared';
import { currentSummarizerModelId } from '@agent-platform/llm';

export interface OrchestratorConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string | undefined;
  queueDriver: 'inline' | 'bullmq';
  internalToken: string;
  jwtSecret: string;
  adminUserId: string;
  adminPassword: string | undefined;
  adminPasswordHash: string | undefined;
  mainAgentUrl: string;
  memoryServiceUrl: string;
  mcpUrl: string | undefined;
  mcpCapabilitySecret: string;
  approvalVerifyToken: string;
  workerDefaultModel: string;
  workerMaxConcurrent: number;
  workerDefaultTimeoutMs: number;
  workerMaxDepth: number;
  approvalTtlMs: number;
  approvalMaxPending: number;
  summarizeMessageThreshold: number;
  summarizeTokenThreshold: number;
  summarizeBatch: number;
  summarizerModelId: string;
  eventTtlMs: number;
  logLevel: string;
}

export function loadOrchestratorConfig(env: NodeJS.ProcessEnv = process.env): OrchestratorConfig {
  const queueDriver = optionalEnv(env, 'QUEUE_DRIVER', 'inline');
  if (queueDriver !== 'inline' && queueDriver !== 'bullmq') {
    throw new Error('QUEUE_DRIVER must be inline or bullmq');
  }
  const adminPasswordHash = env.ADMIN_PASSWORD_HASH?.trim();
  const adminPassword = env.ADMIN_PASSWORD;
  if ((adminPasswordHash ?? '') === '' && (adminPassword ?? '') === '') {
    throw new Error('ADMIN_PASSWORD_HASH or ADMIN_PASSWORD is required');
  }
  return {
    port: intEnv(env, 'PORT', 3000, 1, 65535),
    databaseUrl: requireEnv(env, 'DATABASE_URL'),
    redisUrl: env.REDIS_URL?.trim() || undefined,
    queueDriver,
    internalToken: requireEnv(env, 'INTERNAL_TOKEN'),
    jwtSecret: requireEnv(env, 'JWT_SECRET'),
    adminUserId: optionalEnv(env, 'ADMIN_USER_ID', 'owner'),
    adminPassword,
    adminPasswordHash: adminPasswordHash === '' ? undefined : adminPasswordHash,
    mainAgentUrl: optionalEnv(env, 'MAIN_AGENT_URL', 'http://127.0.0.1:3002'),
    memoryServiceUrl: optionalEnv(env, 'MEMORY_SERVICE_URL', 'http://127.0.0.1:3001'),
    mcpUrl: env.MCP_URL?.trim() || undefined,
    mcpCapabilitySecret: requireEnv(env, 'MCP_CAPABILITY_SECRET'),
    approvalVerifyToken: requireEnv(env, 'APPROVAL_VERIFY_TOKEN'),
    workerDefaultModel: optionalEnv(env, 'WORKER_MODEL', 'mock:worker'),
    workerMaxConcurrent: intEnv(env, 'WORKER_MAX_CONCURRENT', 6, 1, 32),
    workerDefaultTimeoutMs: intEnv(env, 'WORKER_DEFAULT_TIMEOUT_MS', 180000, 1000, 1_800_000),
    workerMaxDepth: intEnv(env, 'WORKER_MAX_DEPTH', 2, 1, 8),
    approvalTtlMs: intEnv(env, 'APPROVAL_TTL_MIN', 30, 1, 1440) * 60_000,
    approvalMaxPending: intEnv(env, 'APPROVAL_MAX_PENDING', 3, 1, 20),
    summarizeMessageThreshold: intEnv(env, 'SUMMARY_MESSAGE_THRESHOLD', 40, 4, 1000),
    summarizeTokenThreshold: intEnv(env, 'SUMMARY_TOKEN_THRESHOLD', 12000, 100, 500000),
    summarizeBatch: intEnv(env, 'SUMMARY_BATCH_SIZE', 20, 2, 100),
    summarizerModelId: currentSummarizerModelId(env),
    eventTtlMs: intEnv(env, 'EVENT_TTL_MS', 10 * 60_000, 10_000, 24 * 3600_000),
    logLevel: optionalEnv(env, 'LOG_LEVEL', 'info'),
  };
}

import { Redis } from 'ioredis';
import type { Db, Prisma } from '@agent-platform/db';
import type { OrchestratorConfig } from './config.js';

export type HealthStatus = 'ok' | 'error' | 'not_configured';
export type MainRuntime = 'api' | 'dsh' | 'unknown';

export interface AdminOverviewCounts {
  approvalsPending: number;
  approvalsQueued: number;
  conversations: number;
  conversationsToday: number;
  messagesToday: number;
  facts: number;
  projects: number;
  projectsActive: number;
  bots: number;
  botsEnabled: number;
  runsToday: number;
  runsRunning: number;
  runsSucceededToday: number;
  runsFailedToday: number;
}

export interface AdminOverviewRuntime {
  mainRuntime: MainRuntime;
  queueDriver: 'inline' | 'bullmq';
  workerMaxConcurrent: number;
  workerMaxDepth: number;
  approvalTtlMin: number;
  approvalMaxPending: number;
}

export interface AdminOverviewHealth {
  db: HealthStatus;
  mainAgent: HealthStatus;
  memoryService: HealthStatus;
  redis: HealthStatus;
  mcp: HealthStatus;
}

export interface AdminOverview {
  generatedAt: string;
  counts: AdminOverviewCounts;
  runtime: AdminOverviewRuntime;
  health: AdminOverviewHealth;
}

/** Public audit entry shape shared by `GET /api/audit` and `GET /api/audit/:traceId`. */
export interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  target: string | null;
  payload: unknown;
  result: unknown;
  durationMs: number | null;
  traceId: string | null;
  createdAt: string;
}

export interface AuditLogRow {
  id: bigint;
  actor: string;
  action: string;
  target: string | null;
  payload: unknown;
  result: unknown;
  durationMs: number | null;
  traceId: string | null;
  createdAt: Date;
}

export interface AuditListQuery {
  limit: number;
  traceId?: string;
  actor?: string;
  action?: string;
}

const HEALTH_PROBE_TIMEOUT_MS = 1500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/u, '');
}

/** Server-local midnight for the day containing `now`. */
function startOfLocalDay(now: Date): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}

export function toAuditEntry(log: AuditLogRow): AuditEntry {
  return {
    id: log.id.toString(),
    actor: log.actor,
    action: log.action,
    target: log.target,
    payload: log.payload,
    result: log.result,
    durationMs: log.durationMs,
    traceId: log.traceId,
    createdAt: log.createdAt.toISOString(),
  };
}

interface MainHealth {
  status: 'ok' | 'error';
  runtime: MainRuntime;
}

interface HealthProbeResult {
  db: HealthStatus;
  main: MainHealth;
  memory: HealthStatus;
  redis: HealthStatus;
  mcp: HealthStatus;
}

/**
 * Read-only data for the separate Admin Console. All user-owned counters are
 * scoped to the authenticated user; Bot definitions and audit_log are
 * system-level (audit_log has no user column).
 */
export class AdminService {
  constructor(
    private readonly db: Db,
    private readonly config: OrchestratorConfig,
  ) {}

  async overview(userId: string, now: Date = new Date()): Promise<AdminOverview> {
    const startOfToday = startOfLocalDay(now);
    // Counters and health probes are independent and both fan out in parallel.
    const [counts, health] = await Promise.all([this.counts(userId, startOfToday), this.probeHealth()]);
    return {
      generatedAt: now.toISOString(),
      counts,
      runtime: {
        mainRuntime: health.main.runtime,
        queueDriver: this.config.queueDriver,
        workerMaxConcurrent: this.config.workerMaxConcurrent,
        workerMaxDepth: this.config.workerMaxDepth,
        approvalTtlMin: Math.round(this.config.approvalTtlMs / 60_000),
        approvalMaxPending: this.config.approvalMaxPending,
      },
      health: {
        db: health.db,
        mainAgent: health.main.status,
        memoryService: health.memory,
        redis: health.redis,
        mcp: health.mcp,
      },
    };
  }

  async listAudit(query: AuditListQuery): Promise<AuditEntry[]> {
    const where: Prisma.AuditLogWhereInput = {};
    if (query.traceId !== undefined) where.traceId = query.traceId;
    if (query.actor !== undefined) where.actor = query.actor;
    if (query.action !== undefined) where.action = query.action;
    const logs = await this.db.auditLog.findMany({
      where,
      orderBy: { id: 'desc' },
      take: query.limit,
    });
    return logs.map(toAuditEntry);
  }

  private async counts(userId: string, startOfToday: Date): Promise<AdminOverviewCounts> {
    const today = { gte: startOfToday };
    // A Worker run's date window and status window are independent filters.
    const [
      approvalsPending,
      approvalsQueued,
      conversations,
      conversationsToday,
      messagesToday,
      facts,
      projects,
      projectsActive,
      bots,
      botsEnabled,
      runsToday,
      runsRunning,
      runsSucceededToday,
      runsFailedToday,
    ] = await Promise.all([
      this.db.approval.count({ where: { userId, status: 'pending' } }),
      this.db.approval.count({ where: { userId, status: 'queued' } }),
      this.db.conversation.count({ where: { userId } }),
      this.db.conversation.count({ where: { userId, createdAt: today } }),
      this.db.message.count({ where: { conversation: { userId }, createdAt: today } }),
      this.db.userFact.count({ where: { userId } }),
      this.db.userProject.count({ where: { userId } }),
      this.db.userProject.count({ where: { userId, status: 'active' } }),
      this.db.botDefinition.count(),
      this.db.botDefinition.count({ where: { enabled: true } }),
      this.db.workerRun.count({ where: { userId, createdAt: today } }),
      this.db.workerRun.count({ where: { userId, status: { in: ['pending', 'running'] } } }),
      this.db.workerRun.count({ where: { userId, createdAt: today, status: 'succeeded' } }),
      this.db.workerRun.count({
        where: { userId, createdAt: today, status: { in: ['failed', 'cancelled', 'timeout'] } },
      }),
    ]);
    return {
      approvalsPending,
      approvalsQueued,
      conversations,
      conversationsToday,
      messagesToday,
      facts,
      projects,
      projectsActive,
      bots,
      botsEnabled,
      runsToday,
      runsRunning,
      runsSucceededToday,
      runsFailedToday,
    };
  }

  /** Every probe resolves to a status; none of them throws or returns URLs/secrets. */
  private async probeHealth(): Promise<HealthProbeResult> {
    const [db, main, memory, redis, mcp] = await Promise.all([
      this.probeDb(),
      this.probeMain(),
      this.probeHttp(`${trimTrailingSlashes(this.config.memoryServiceUrl)}/health`).then((result) => result.status),
      this.probeRedis(),
      this.probeMcp(),
    ]);
    return { db, main, memory, redis, mcp };
  }

  private async probeDb(): Promise<HealthStatus> {
    try {
      await this.db.$queryRaw`SELECT 1`;
      return 'ok';
    } catch {
      return 'error';
    }
  }

  private async probeMain(): Promise<MainHealth> {
    const result = await this.probeHttp(`${trimTrailingSlashes(this.config.mainAgentUrl)}/health`);
    if (result.status !== 'ok') return { status: 'error', runtime: 'unknown' };
    const body = result.body;
    const runtime: MainRuntime =
      isRecord(body) && (body.runtime === 'api' || body.runtime === 'dsh') ? body.runtime : 'unknown';
    return { status: 'ok', runtime };
  }

  private async probeMcp(): Promise<HealthStatus> {
    const { mcpUrl } = this.config;
    if (mcpUrl === undefined) return 'not_configured';
    let url: string;
    try {
      // MCP_URL points at `.../mcp`; the health endpoint is same-origin `/health`.
      url = new URL('/health', mcpUrl).toString();
    } catch {
      // A malformed MCP_URL is a configuration error, not an absent dependency.
      return 'error';
    }
    return (await this.probeHttp(url)).status;
  }

  private async probeHttp(url: string): Promise<{ status: 'ok' | 'error'; body: unknown }> {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) });
      if (!response.ok) return { status: 'error', body: undefined };
      let body: unknown;
      try {
        const text = await response.text();
        body = text.length > 0 ? (JSON.parse(text) as unknown) : undefined;
      } catch {
        // A 200 with a non-JSON/hanging body is still a reachable service; the
        // main runtime simply stays 'unknown' when its JSON cannot be read.
        body = undefined;
      }
      return { status: 'ok', body };
    } catch {
      return { status: 'error', body: undefined };
    }
  }

  private async probeRedis(): Promise<HealthStatus> {
    const { redisUrl } = this.config;
    if (redisUrl === undefined) return 'not_configured';
    const redis = new Redis(redisUrl, {
      lazyConnect: true,
      connectTimeout: HEALTH_PROBE_TIMEOUT_MS,
      commandTimeout: HEALTH_PROBE_TIMEOUT_MS,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    // ioredis emits 'error' only when a listener exists; keep a failed probe silent.
    redis.on('error', () => undefined);
    try {
      await redis.connect();
      return (await redis.ping()) === 'PONG' ? 'ok' : 'error';
    } catch {
      return 'error';
    } finally {
      redis.disconnect();
    }
  }
}

import { appendAudit, type Db } from '@agent-platform/db';

export interface WorkerReaperOptions {
  now?: Date;
  /** Extra time after a run's own timeout before the reaper declares it dead. */
  runningGraceMs?: number;
  /** Minimum time a pending run may wait in the queue before it is declared stale. */
  pendingStaleMs?: number;
  logger?: { warn: (object: Record<string, unknown>, message?: string) => void };
}

export interface WorkerReaperResult {
  reaped: { runId: string; from: 'pending' | 'running' }[];
}

/**
 * Recover worker runs orphaned by a crashed/OOM-killed worker or orchestrator.
 * Without this, a run stuck in `running`/`pending` would count forever against
 * the per-user and per-Bot concurrency limits. Only transitions from a still
 * pending/running row are performed, so a late runtime write wins if it
 * finalized first. The reaper runs inside the single orchestrator process and
 * is intentionally conservative (run timeout + grace; 30 min pending minimum).
 */
export async function reapStaleWorkerRuns(
  db: Db,
  options: WorkerReaperOptions = {},
): Promise<WorkerReaperResult> {
  const now = options.now ?? new Date();
  const runningGraceMs = options.runningGraceMs ?? 60_000;
  const pendingStaleMs = options.pendingStaleMs ?? 30 * 60_000;
  const logger = options.logger;
  const candidates = await db.workerRun.findMany({
    where: { status: { in: ['pending', 'running'] } },
    select: { id: true, status: true, startedAt: true, createdAt: true, timeoutMs: true, traceId: true },
  });
  const result: WorkerReaperResult = { reaped: [] };
  for (const run of candidates) {
    const from = run.status === 'running' ? 'running' : 'pending';
    if (from === 'running') {
      const started = run.startedAt ?? run.createdAt;
      if (now.getTime() - started.getTime() <= run.timeoutMs + runningGraceMs) continue;
    } else if (now.getTime() - run.createdAt.getTime() <= Math.max(run.timeoutMs, pendingStaleMs)) {
      continue;
    }
    const errorMessage =
      from === 'running'
        ? `Worker run ${run.id} exceeded its ${run.timeoutMs}ms timeout without a terminal update`
        : `Worker run ${run.id} was not started before the queue deadline`;
    const updated = await db.workerRun.updateMany({
      where: { id: run.id, status: from },
      data: {
        status: 'timeout',
        finishedAt: now,
        errorCode: 'WORKER_TIMEOUT',
        errorMessage,
      },
    });
    if (updated.count === 0) continue;
    result.reaped.push({ runId: run.id, from });
    try {
      await appendAudit(db, {
        actor: 'system:worker-reaper',
        action: 'worker.transition',
        target: run.id,
        payload: { from, to: 'timeout', reason: 'stale-reaper' },
        result: { errorCode: 'WORKER_TIMEOUT', errorMessage },
        traceId: run.traceId,
      });
    } catch (error) {
      logger?.warn(
        { runId: run.id, err: error instanceof Error ? error.message : String(error) },
        'Worker reaper audit write failed',
      );
    }
  }
  return result;
}

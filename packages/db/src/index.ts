import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/prisma/client.js';

export { Prisma, PrismaClient } from './generated/prisma/client.js';
export * from './generated/prisma/enums.js';
export type Db = PrismaClient;

export function createDb(databaseUrl: string): PrismaClient {
  const adapter = new PrismaPg({ connectionString: databaseUrl });
  return new PrismaClient({ adapter });
}

function toJson(value: unknown): Prisma.InputJsonValue {
  const serialized = JSON.stringify(value ?? null);
  return JSON.parse(serialized) as Prisma.InputJsonValue;
}

export interface AuditInput {
  actor: string;
  action: string;
  target?: string | undefined;
  payload?: unknown;
  result?: unknown;
  durationMs?: number | undefined;
  traceId?: string | undefined;
}

export async function appendAudit(db: PrismaClient, input: AuditInput): Promise<void> {
  await db.auditLog.create({
    data: {
      actor: input.actor,
      action: input.action,
      target: input.target ?? null,
      payload: input.payload === undefined ? undefined : toJson(input.payload),
      result: input.result === undefined ? undefined : toJson(input.result),
      durationMs: input.durationMs ?? null,
      traceId: input.traceId ?? null,
    },
  });
}

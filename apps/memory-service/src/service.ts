import { ApiError, extractKeywords } from '@agent-platform/shared';
import { appendAudit, type Db, Prisma } from '@agent-platform/db';
import type { FactDto, ProjectDto } from './dto.js';
import { factToDto, projectInclude, projectToDto, historyToDto, type ProjectHistoryDto } from './dto.js';

export interface AuditContext {
  actor: string;
  traceId?: string | undefined;
}

type FactInput = {
  userId: string;
  topic: string;
  content: string;
  source: string;
  priority: number;
  validUntil?: string | null | undefined;
};

type FactPatch = {
  topic?: string | undefined;
  content?: string | undefined;
  source?: string | undefined;
  priority?: number | undefined;
  validUntil?: string | null | undefined;
};

type ProjectInput = {
  userId: string;
  title: string;
  goal: string;
  status: string;
  payload: Record<string, unknown>;
};

type ProjectPatch = {
  title?: string | undefined;
  goal?: string | undefined;
  status?: string | undefined;
  payload?: Record<string, unknown> | undefined;
  reason?: string | undefined;
};

interface RawFactRow {
  id: bigint;
  user_id: string;
  topic: string;
  content: string;
  source: string;
  priority: number;
  valid_until: Date | null;
  created_at: Date;
  updated_at: Date;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function toDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return new Date(value);
}

export class MemoryService {
  constructor(private readonly db: Db) {}

  async createFact(input: FactInput, audit: AuditContext): Promise<FactDto> {
    const row = await this.db.userFact.create({
      data: {
        userId: input.userId,
        topic: input.topic,
        content: input.content,
        source: input.source as 'manual' | 'auto' | 'import',
        priority: input.priority,
        validUntil: toDate(input.validUntil) ?? null,
      },
    });
    await appendAudit(this.db, {
      actor: audit.actor,
      action: 'memory.fact.create',
      target: row.id.toString(),
      payload: { userId: row.userId, topic: row.topic },
      traceId: audit.traceId,
    });
    return factToDto(row);
  }

  async listFacts(input: {
    userId: string;
    topic?: string | undefined;
    q?: string | undefined;
    limit?: number | undefined;
  }): Promise<FactDto[]> {
    const { userId, topic, q } = input;
    if (q === undefined || q.trim() === '') {
      const limit = input.limit ?? 50;
      const rows = await this.db.userFact.findMany({
        where: {
          userId,
          ...(topic !== undefined ? { topic } : {}),
          OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
        },
        orderBy: [{ priority: 'desc' }, { updatedAt: 'desc' }],
        take: limit,
      });
      return rows.map(factToDto);
    }

    const limit = input.limit ?? 8;
    const keywords = extractKeywords(q);
    const patterns = keywords.map((keyword) => `%${escapeLike(keyword)}%`);
    const topicParam = topic ?? null;
    const keywordFilter =
      patterns.length > 0
        ? Prisma.sql`content ILIKE ANY(${patterns}::text[])`
        : Prisma.sql`TRUE`;
    const rows = await this.db.$queryRaw<RawFactRow[]>(Prisma.sql`
      SELECT id, user_id, topic, content, source, priority, valid_until, created_at, updated_at
      FROM user_fact
      WHERE user_id = ${userId}
        AND (valid_until IS NULL OR valid_until > now())
        AND (${topicParam}::text IS NULL OR topic = ${topicParam}::text)
        AND (${keywordFilter} OR similarity(content, ${q}) > 0.05 OR ${keywords.length} = 0)
      ORDER BY
        (${topicParam}::text IS NOT NULL AND topic = ${topicParam}::text) DESC,
        (similarity(content, ${q}) * 0.7 + priority::float / 10 * 0.3) DESC,
        priority DESC,
        id DESC
      LIMIT ${limit}
    `);
    return rows.map((row) =>
      factToDto({
        id: row.id,
        userId: row.user_id,
        topic: row.topic,
        content: row.content,
        source: row.source,
        priority: row.priority,
        validUntil: row.valid_until,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }),
    );
  }

  async updateFact(id: string, patch: FactPatch, audit: AuditContext): Promise<FactDto> {
    const factId = BigInt(id);
    const existing = await this.db.userFact.findUnique({ where: { id: factId } });
    if (existing === null) throw new ApiError('NOT_FOUND', `Fact ${id} not found`);
    const data: Prisma.UserFactUpdateInput = {};
    if (patch.topic !== undefined) data.topic = patch.topic;
    if (patch.content !== undefined) data.content = patch.content;
    if (patch.source !== undefined) data.source = patch.source as 'manual' | 'auto' | 'import';
    if (patch.priority !== undefined) data.priority = patch.priority;
    if (patch.validUntil !== undefined) data.validUntil = toDate(patch.validUntil);
    const row = await this.db.userFact.update({ where: { id: factId }, data });
    await appendAudit(this.db, {
      actor: audit.actor,
      action: 'memory.fact.update',
      target: id,
      payload: { userId: existing.userId, fields: Object.keys(patch) },
      traceId: audit.traceId,
    });
    return factToDto(row);
  }

  async deleteFact(id: string, audit: AuditContext): Promise<void> {
    const factId = BigInt(id);
    const existing = await this.db.userFact.findUnique({ where: { id: factId } });
    if (existing === null) throw new ApiError('NOT_FOUND', `Fact ${id} not found`);
    await this.db.userFact.delete({ where: { id: factId } });
    await appendAudit(this.db, {
      actor: audit.actor,
      action: 'memory.fact.delete',
      target: id,
      payload: { userId: existing.userId },
      traceId: audit.traceId,
    });
  }

  private async projectById(id: bigint): Promise<ProjectDto> {
    const row = await this.db.userProject.findUnique({
      where: { id },
      include: projectInclude(),
    });
    if (row === null) throw new ApiError('NOT_FOUND', `Project ${id.toString()} not found`);
    return projectToDto(row);
  }

  async listProjects(input: { userId: string; status?: string | undefined }): Promise<ProjectDto[]> {
    const rows = await this.db.userProject.findMany({
      where: {
        userId: input.userId,
        ...(input.status !== undefined ? { status: input.status as 'active' | 'paused' | 'archived' | 'finished' } : {}),
      },
      orderBy: [{ updatedAt: 'desc' }],
      include: projectInclude(),
    });
    return rows.map(projectToDto);
  }

  async createProject(input: ProjectInput, audit: AuditContext): Promise<ProjectDto> {
    const created = await this.db.userProject.create({
      data: {
        userId: input.userId,
        title: input.title,
        goal: input.goal,
        status: input.status as 'active' | 'paused' | 'archived' | 'finished',
        payload: input.payload as Prisma.InputJsonValue,
        history: {
          create: {
            changed: { created: { title: input.title, goal: input.goal } } as Prisma.InputJsonValue,
            reason: 'created',
          },
        },
      },
      include: projectInclude(),
    });
    await appendAudit(this.db, {
      actor: audit.actor,
      action: 'memory.project.create',
      target: created.id.toString(),
      payload: { userId: created.userId, title: created.title },
      traceId: audit.traceId,
    });
    return projectToDto(created);
  }

  async updateProject(id: string, patch: ProjectPatch, audit: AuditContext): Promise<ProjectDto> {
    const projectId = BigInt(id);
    const existing = await this.db.userProject.findUnique({ where: { id: projectId } });
    if (existing === null) throw new ApiError('NOT_FOUND', `Project ${id} not found`);
    const changed: Record<string, unknown> = {};
    const data: Prisma.UserProjectUpdateInput = {};
    if (patch.title !== undefined) {
      data.title = patch.title;
      changed.title = { from: existing.title, to: patch.title };
    }
    if (patch.goal !== undefined) {
      data.goal = patch.goal;
      changed.goal = { from: existing.goal, to: patch.goal };
    }
    if (patch.status !== undefined) {
      data.status = patch.status as 'active' | 'paused' | 'archived' | 'finished';
      changed.status = { from: existing.status, to: patch.status };
    }
    if (patch.payload !== undefined) {
      data.payload = patch.payload as Prisma.InputJsonValue;
      changed.payload = { from: existing.payload, to: patch.payload };
    }
    if (Object.keys(changed).length > 0) {
      data.history = {
        create: {
          changed: changed as Prisma.InputJsonValue,
          reason: patch.reason ?? 'updated',
        },
      };
    }
    const row = await this.db.userProject.update({
      where: { id: projectId },
      data,
      include: projectInclude(),
    });
    await appendAudit(this.db, {
      actor: audit.actor,
      action: 'memory.project.update',
      target: id,
      payload: { userId: existing.userId, fields: Object.keys(changed) },
      traceId: audit.traceId,
    });
    return projectToDto(row);
  }

  async appendProjectHistory(
    id: string,
    input: { changed: Record<string, unknown>; reason?: string | undefined },
    audit: AuditContext,
  ): Promise<ProjectHistoryDto> {
    const projectId = BigInt(id);
    const existing = await this.db.userProject.findUnique({ where: { id: projectId } });
    if (existing === null) throw new ApiError('NOT_FOUND', `Project ${id} not found`);
    const row = await this.db.projectHistory.create({
      data: {
        projectId,
        changed: input.changed as Prisma.InputJsonValue,
        reason: input.reason ?? null,
      },
    });
    await appendAudit(this.db, {
      actor: audit.actor,
      action: 'memory.project.history',
      target: id,
      payload: { userId: existing.userId },
      traceId: audit.traceId,
    });
    return historyToDto(row);
  }
}

import type { Prisma } from '@agent-platform/db';

export interface FactDto {
  id: string;
  userId: string;
  topic: string;
  content: string;
  source: string;
  priority: number;
  validUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectHistoryDto {
  id: string;
  projectId: string;
  at: string;
  changed: unknown;
  reason: string | null;
}

export interface ProjectDto {
  id: string;
  userId: string;
  title: string;
  goal: string;
  status: string;
  payload: unknown;
  createdAt: string;
  updatedAt: string;
  history: ProjectHistoryDto[];
}

export function projectInclude() {
  return { history: { orderBy: { at: 'desc' as const }, take: 20 } };
}

export function factToDto(row: {
  id: bigint;
  userId: string;
  topic: string;
  content: string;
  source: string;
  priority: number;
  validUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): FactDto {
  return {
    id: row.id.toString(),
    userId: row.userId,
    topic: row.topic,
    content: row.content,
    source: row.source,
    priority: row.priority,
    validUntil: row.validUntil ? row.validUntil.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function historyToDto(row: {
  id: bigint;
  projectId: bigint;
  at: Date;
  changed: Prisma.JsonValue;
  reason: string | null;
}): ProjectHistoryDto {
  return {
    id: row.id.toString(),
    projectId: row.projectId.toString(),
    at: row.at.toISOString(),
    changed: row.changed,
    reason: row.reason,
  };
}

export function projectToDto(row: {
  id: bigint;
  userId: string;
  title: string;
  goal: string;
  status: string;
  payload: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
  history?: {
    id: bigint;
    projectId: bigint;
    at: Date;
    changed: Prisma.JsonValue;
    reason: string | null;
  }[];
}): ProjectDto {
  return {
    id: row.id.toString(),
    userId: row.userId,
    title: row.title,
    goal: row.goal,
    status: row.status,
    payload: row.payload,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    history: (row.history ?? []).map(historyToDto),
  };
}

import { ApiError, type ErrorCode } from '@agent-platform/shared';

export interface FactRecord {
  id: string;
  userId: string;
  topic: string;
  content: string;
  source: 'manual' | 'auto' | 'import';
  priority: number;
  validUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRecord {
  id: string;
  userId: string;
  title: string;
  goal: string;
  status: 'active' | 'paused' | 'archived' | 'finished';
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  history: {
    id: string;
    projectId: string;
    at: string;
    changed: unknown;
    reason: string | null;
  }[];
}

export interface MemoryClientOptions {
  baseUrl: string;
  internalToken: string;
  mainToken?: string | undefined;
  timeoutMs?: number;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  traceId?: string | undefined;
  write?: boolean;
}

export class MemoryClient {
  private readonly baseUrl: string;

  constructor(private readonly options: MemoryClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/u, '');
  }

  private async request<T>(path: string, request: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    headers['x-internal-token'] = this.options.internalToken;
    if (request.write === true) {
      if (this.options.mainToken === undefined) throw new Error('MemoryClient mainToken is required for writes');
      headers['x-main-token'] = this.options.mainToken;
      headers['content-type'] = 'application/json';
    } else if (request.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    if (request.traceId !== undefined) headers['x-trace-id'] = request.traceId;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: request.method ?? 'GET',
        headers,
        ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15000),
      });
    } catch (error) {
      throw new ApiError('MEMORY_UNAVAILABLE', `Memory service unreachable: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    let body: unknown;
    try {
      body = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      body = {};
    }
    if (!response.ok) {
      const errorBody = typeof body === 'object' && body !== null && 'error' in body ? (body as { error?: { code?: string; message?: string } }).error : undefined;
      const code = (errorBody?.code ?? 'INTERNAL_ERROR') as ErrorCode;
      throw new ApiError(code, errorBody?.message ?? `Memory service HTTP ${response.status}`);
    }
    return body as T;
  }

  async listFacts(params: {
    userId: string;
    topic?: string | undefined;
    q?: string | undefined;
    limit?: number | undefined;
    traceId?: string | undefined;
  }): Promise<FactRecord[]> {
    const query = new URLSearchParams({ userId: params.userId });
    if (params.topic !== undefined) query.set('topic', params.topic);
    if (params.q !== undefined && params.q.trim() !== '') query.set('q', params.q);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    const result = await this.request<{ data: FactRecord[] }>(`/facts?${query.toString()}`, {
      traceId: params.traceId,
    });
    return result.data;
  }

  async createFact(
    input: {
      userId: string;
      topic: string;
      content: string;
      source?: string;
      priority?: number;
      validUntil?: string | null;
    },
    traceId?: string,
  ): Promise<FactRecord> {
    const result = await this.request<{ data: FactRecord }>('/facts', {
      method: 'POST',
      body: input,
      traceId,
      write: true,
    });
    return result.data;
  }

  async updateFact(
    id: string,
    patch: Record<string, unknown>,
    traceId?: string,
  ): Promise<FactRecord> {
    const result = await this.request<{ data: FactRecord }>(`/facts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: patch,
      traceId,
      write: true,
    });
    return result.data;
  }

  async deleteFact(id: string, traceId?: string): Promise<void> {
    await this.request<void>(`/facts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      traceId,
      write: true,
    });
  }

  async listProjects(params: {
    userId: string;
    status?: string | undefined;
    traceId?: string | undefined;
  }): Promise<ProjectRecord[]> {
    const query = new URLSearchParams({ userId: params.userId });
    if (params.status !== undefined) query.set('status', params.status);
    const result = await this.request<{ data: ProjectRecord[] }>(`/projects?${query.toString()}`, {
      traceId: params.traceId,
    });
    return result.data;
  }

  async createProject(
    input: {
      userId: string;
      title: string;
      goal: string;
      status?: string;
      payload?: Record<string, unknown>;
    },
    traceId?: string,
  ): Promise<ProjectRecord> {
    const result = await this.request<{ data: ProjectRecord }>('/projects', {
      method: 'POST',
      body: input,
      traceId,
      write: true,
    });
    return result.data;
  }

  async updateProject(
    id: string,
    patch: Record<string, unknown>,
    traceId?: string,
  ): Promise<ProjectRecord> {
    const result = await this.request<{ data: ProjectRecord }>(`/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: patch,
      traceId,
      write: true,
    });
    return result.data;
  }

  async appendProjectHistory(
    id: string,
    input: { changed: Record<string, unknown>; reason?: string },
    traceId?: string,
  ): Promise<Record<string, unknown>> {
    const result = await this.request<{ data: Record<string, unknown> }>(
      `/projects/${encodeURIComponent(id)}/history`,
      {
        method: 'POST',
        body: input,
        traceId,
        write: true,
      },
    );
    return result.data;
  }
}

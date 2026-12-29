export const API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';
const TOKEN_KEY = 'agent-platform-token';
const USER_KEY = 'agent-platform-user';

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? '';
}

export function getSavedUser(): string {
  return localStorage.getItem(USER_KEY) ?? '';
}

export function saveSession(token: string, userId: string): void {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, userId);
}

export function clearSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export class ApiClientError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
  }
}

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('accept', 'application/json');
  if (options.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const token = getToken();
  if (token !== '') headers.set('authorization', `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { ...options, headers });
  } catch (error) {
    throw new ApiClientError('NETWORK', error instanceof Error ? error.message : '网络错误', 0);
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let parsed: unknown = {};
  try {
    parsed = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }
  if (!response.ok) {
    const error = typeof parsed === 'object' && parsed !== null && 'error' in parsed
      ? (parsed as { error?: { code?: string; message?: string } }).error
      : undefined;
    if (response.status === 401 && !path.startsWith('/api/auth/login')) {
      window.dispatchEvent(new Event('agent-platform:unauthorized'));
    }
    throw new ApiClientError(error?.code ?? 'INTERNAL_ERROR', error?.message ?? `HTTP ${response.status}`, response.status);
  }
  return (parsed as { data: T }).data;
}

export interface Conversation {
  id: string;
  userId: string;
  channel: string;
  title: string | null;
  mainProvider: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: string;
  content: string;
  meta: unknown;
  createdAt: string;
}

export interface Approval {
  approvalId: string;
  id: string;
  userId: string;
  conversationId: string | null;
  actor: string;
  actionType: string;
  tool: string;
  args: unknown;
  summary: string;
  targetUrl: string | null;
  screenshotUrl: string | null;
  riskLevel: string;
  status: string;
  traceId: string;
  executionResult: unknown;
  lastError: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
  consumedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Fact {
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

export interface Project {
  id: string;
  userId: string;
  title: string;
  goal: string;
  status: string;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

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

export interface BotDefinition {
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

export interface BotInput {
  id: string;
  name: string;
  role: string;
  description: string;
  capabilities?: string[];
  runtime: string;
  runtimeConfig?: Record<string, unknown>;
  allowedTools?: string[];
  environmentProfile?: string;
  limits?: { timeoutMs?: number; maxConcurrent?: number };
  enabled?: boolean;
}

export interface AdminOverview {
  generatedAt: string;
  counts: {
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
  };
  runtime: {
    mainRuntime: 'api' | 'dsh' | 'unknown';
    queueDriver: 'inline' | 'bullmq';
    workerMaxConcurrent: number;
    workerMaxDepth: number;
    approvalTtlMin: number;
    approvalMaxPending: number;
  };
  health: {
    db: 'ok' | 'error';
    mainAgent: 'ok' | 'error';
    memoryService: 'ok' | 'error';
    redis: 'ok' | 'error' | 'not_configured';
    mcp: 'ok' | 'error' | 'not_configured';
  };
}

export type StreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'status'; stage: string }
  | { type: 'approval'; approvalId: string; summary: string; actionType: string; status: string }
  | { type: 'error'; code: string; message: string }
  | { type: 'done'; messageId?: string; usage: { input: number; output: number } };

export async function login(userId: string, password: string): Promise<{ token: string; userId: string }> {
  return api('/api/auth/login', { method: 'POST', body: JSON.stringify({ userId, password }) });
}

export async function listConversations(): Promise<Conversation[]> {
  return api('/api/conversations');
}

export async function createConversation(title?: string): Promise<Conversation> {
  return api('/api/conversations', { method: 'POST', body: JSON.stringify(title ? { title } : {}) });
}

export async function listMessages(conversationId: string): Promise<ChatMessage[]> {
  return api(`/api/conversations/${encodeURIComponent(conversationId)}/messages`);
}

export async function postMessage(conversationId: string, content: string): Promise<{ traceId: string; streamUrl: string }> {
  return api('/api/messages', { method: 'POST', body: JSON.stringify({ conversationId, content }) });
}

export async function listApprovals(): Promise<Approval[]> {
  return api('/api/approvals');
}

export async function getApproval(id: string): Promise<Approval> {
  return api(`/api/approvals/${encodeURIComponent(id)}`);
}

export async function decideApproval(id: string, decision: 'approve' | 'reject'): Promise<Approval> {
  return api(`/api/approvals/${encodeURIComponent(id)}/decide`, { method: 'POST', body: JSON.stringify({ decision }) });
}

export async function listFacts(params: { q?: string; topic?: string; limit?: number } = {}): Promise<Fact[]> {
  const query = new URLSearchParams();
  if (params.q !== undefined && params.q.trim() !== '') query.set('q', params.q.trim());
  if (params.topic !== undefined && params.topic !== '') query.set('topic', params.topic);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  const suffix = query.toString();
  return api(`/api/memory/facts${suffix === '' ? '' : `?${suffix}`}`);
}

export async function createFact(input: { topic: string; content: string; priority: number; source?: string; validUntil?: string | null }): Promise<Fact> {
  return api('/api/memory/facts', { method: 'POST', body: JSON.stringify({ source: 'manual', ...input }) });
}

export async function updateFact(id: string, patch: Record<string, unknown>): Promise<Fact> {
  return api(`/api/memory/facts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function deleteFact(id: string): Promise<void> {
  await api(`/api/memory/facts/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function listProjects(): Promise<Project[]> {
  return api('/api/memory/projects');
}

export async function createProject(input: { title: string; goal: string; status?: string }): Promise<Project> {
  return api('/api/memory/projects', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateProject(id: string, patch: Record<string, unknown>): Promise<Project> {
  return api(`/api/memory/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function listAdminBots(): Promise<BotDefinition[]> {
  return api('/api/admin/bots');
}

export async function createBot(input: BotInput): Promise<BotDefinition> {
  return api('/api/bots', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateBot(id: string, patch: Record<string, unknown>): Promise<BotDefinition> {
  return api(`/api/bots/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function getAdminOverview(): Promise<AdminOverview> {
  return api('/api/admin/overview');
}

export async function listAudit(params: { limit?: number; traceId?: string; actor?: string; action?: string } = {}): Promise<AuditEntry[]> {
  const query = new URLSearchParams();
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.traceId !== undefined && params.traceId.trim() !== '') query.set('traceId', params.traceId.trim());
  if (params.actor !== undefined && params.actor.trim() !== '') query.set('actor', params.actor.trim());
  if (params.action !== undefined && params.action.trim() !== '') query.set('action', params.action.trim());
  const suffix = query.toString();
  return api(`/api/audit${suffix === '' ? '' : `?${suffix}`}`);
}

export async function fetchAudit(traceId: string): Promise<AuditEntry[]> {
  return api(`/api/audit/${encodeURIComponent(traceId)}`);
}

export async function streamTurn(
  streamUrl: string,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = { accept: 'text/event-stream', authorization: `Bearer ${getToken()}` };
  const response = await fetch(`${API_BASE}${streamUrl}`, { headers, signal });
  if (!response.ok || response.body === null) {
    let message = `HTTP ${response.status}`;
    try {
      const body = await response.json() as { error?: { message?: string } };
      if (body.error?.message !== undefined) message = body.error.message;
    } catch {
      // keep status text
    }
    throw new ApiClientError('STREAM_ERROR', message, response.status);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const handleFrame = (raw: string): void => {
    let data = '';
    for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
      if (line.startsWith('data:')) data += line.slice(5).trimStart();
    }
    if (data === '') return;
    try {
      onEvent(JSON.parse(data) as StreamEvent);
    } catch {
      // ignore malformed frame
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.replace(/\r\n/g, '\n').split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) handleFrame(part);
  }
  buffer += decoder.decode();
  if (buffer.trim() !== '') handleFrame(buffer);
}

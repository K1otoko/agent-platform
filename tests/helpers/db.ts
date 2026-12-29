import { once } from 'node:events';
import type { Server } from 'node:http';
import type { Express } from 'express';
import { createDb, type Db } from '../../packages/db/dist/index.js';
import { parseSseBuffer } from '@agent-platform/shared';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:password@127.0.0.1:55432/agent_test';

export async function makeDb(): Promise<Db> {
  return createDb(TEST_DATABASE_URL);
}

export async function resetDb(db: Db): Promise<void> {
  await db.$executeRawUnsafe(
    'TRUNCATE TABLE audit_log, approval, worker_run, bot_definition, conversation_summary, message, conversation, project_history, user_project, user_fact RESTART IDENTITY CASCADE',
  );
}

export interface RunningApp {
  url: string;
  close: () => Promise<void>;
}

export async function startApp(app: Express): Promise<RunningApp> {
  const server: Server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Test server has no port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function jsonRequest<T = unknown>(
  url: string,
  options: RequestInit & { token?: string; internalToken?: string; mainToken?: string; verifyToken?: string } = {},
): Promise<{ status: number; body: T }> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (options.token !== undefined) headers.set('authorization', `Bearer ${options.token}`);
  if (options.internalToken !== undefined) headers.set('x-internal-token', options.internalToken);
  if (options.mainToken !== undefined) headers.set('x-main-token', options.mainToken);
  if (options.verifyToken !== undefined) headers.set('x-approval-verify-token', options.verifyToken);
  const response = await fetch(url, { ...options, headers });
  if (response.status === 204) return { status: 204, body: undefined as T };
  const text = await response.text();
  let body: unknown;
  try {
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  return { status: response.status, body: body as T };
}

export interface CollectedEvent {
  id?: string;
  type: string;
  [key: string]: unknown;
}

export async function collectSse(url: string, headers: Record<string, string>, timeoutMs = 20_000): Promise<CollectedEvent[]> {
  const response = await fetch(url, {
    headers: { accept: 'text/event-stream', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok || response.body === null) {
    throw new Error(`SSE failed: HTTP ${response.status} ${await response.text()}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: CollectedEvent[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSseBuffer(buffer);
    buffer = parsed.rest;
    for (const frame of parsed.frames) {
      try {
        const data = JSON.parse(frame.data) as CollectedEvent;
        if (data.type === 'delta' || data.type === 'status' || data.type === 'approval' || data.type === 'error' || data.type === 'done') {
          events.push(frame.id === undefined ? data : { ...data, id: frame.id });
        }
      } catch {
        // skip malformed frames
      }
    }
  }
  return events;
}

export async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

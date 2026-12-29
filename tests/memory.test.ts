import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryApp } from '../apps/memory-service/dist/app.js';
import type { Db } from '../packages/db/dist/index.js';
import { jsonRequest, makeDb, resetDb, startApp, type RunningApp } from './helpers/db.js';

const INTERNAL = 'internal-token-123456';
const MAIN = 'main-write-token-123456';

describe('M1 memory service', () => {
  let db: Db;
  let app: RunningApp;

  beforeAll(async () => {
    db = await makeDb();
    const expressApp = createMemoryApp({
      db,
      config: { internalToken: INTERNAL, memoryWriteToken: MAIN, logLevel: 'silent' },
    });
    app = await startApp(expressApp);
  });

  beforeEach(async () => {
    await resetDb(db);
  });

  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  it('writes facts only with the Main token and recalls across sessions by userId', async () => {
    const denied = await jsonRequest(`${app.url}/facts`, {
      method: 'POST',
      internalToken: INTERNAL,
      body: JSON.stringify({ userId: 'u1', topic: 'preference', content: '我不爱早起' }),
    });
    expect(denied.status).toBe(403);

    const unauthorizedRead = await jsonRequest(`${app.url}/facts?userId=u1`);
    expect(unauthorizedRead.status).toBe(401);

    const created = await jsonRequest<{ data: { id: string; content: string } }>(`${app.url}/facts`, {
      method: 'POST',
      internalToken: INTERNAL,
      mainToken: MAIN,
      body: JSON.stringify({ userId: 'u1', topic: 'preference', content: '我不爱早起', priority: 8 }),
    });
    expect(created.status).toBe(201);
    expect(created.body.data.content).toBe('我不爱早起');

    const recalled = await jsonRequest<{ data: { content: string }[] }>(
      `${app.url}/facts?userId=u1&q=${encodeURIComponent('我早起吗')}`,
      { internalToken: INTERNAL },
    );
    expect(recalled.status).toBe(200);
    expect(recalled.body.data.map((fact) => fact.content)).toContain('我不爱早起');

    const otherUser = await jsonRequest<{ data: unknown[] }>(
      `${app.url}/facts?userId=u2&q=${encodeURIComponent('早起')}`,
      { internalToken: INTERNAL },
    );
    expect(otherUser.body.data).toEqual([]);
  });

  it('filters expired facts, updates, deletes, and ranks valid recall results', async () => {
    const expired = await jsonRequest(`${app.url}/facts`, {
      method: 'POST',
      internalToken: INTERNAL,
      mainToken: MAIN,
      body: JSON.stringify({
        userId: 'u1',
        topic: 'travel',
        content: '过期的旅行计划',
        validUntil: new Date(Date.now() - 60_000).toISOString(),
      }),
    });
    expect(expired.status).toBe(201);
    const expiredId = (expired.body as { data: { id: string } }).data.id;

    const activeLow = await jsonRequest<{ data: { id: string } }>(`${app.url}/facts`, {
      method: 'POST',
      internalToken: INTERNAL,
      mainToken: MAIN,
      body: JSON.stringify({ userId: 'u1', topic: 'preference', content: '我不爱早起', priority: 1 }),
    });
    const activeHigh = await jsonRequest<{ data: { id: string } }>(`${app.url}/facts`, {
      method: 'POST',
      internalToken: INTERNAL,
      mainToken: MAIN,
      body: JSON.stringify({ userId: 'u1', topic: 'preference', content: '我不爱早起，喜欢睡懒觉', priority: 10 }),
    });
    const recalled = await jsonRequest<{ data: { id: string; content: string }[] }>(
      `${app.url}/facts?userId=u1&q=${encodeURIComponent('早起')}`,
      { internalToken: INTERNAL },
    );
    const ids = recalled.body.data.map((fact) => fact.id);
    expect(ids).not.toContain(expiredId);
    expect(ids).toContain(activeLow.body.data.id);
    expect(ids).toContain(activeHigh.body.data.id);
    expect(ids[0]).toBe(activeHigh.body.data.id);

    const updated = await jsonRequest<{ data: { content: string; priority: number } }>(
      `${app.url}/facts/${activeLow.body.data.id}`,
      {
        method: 'PATCH',
        internalToken: INTERNAL,
        mainToken: MAIN,
        body: JSON.stringify({ content: '我不爱早起，但会设闹钟', priority: 9 }),
      },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.data.content).toContain('闹钟');
    expect(updated.body.data.priority).toBe(9);

    const deleted = await jsonRequest(`${app.url}/facts/${activeLow.body.data.id}`, {
      method: 'DELETE',
      internalToken: INTERNAL,
      mainToken: MAIN,
    });
    expect(deleted.status).toBe(204);
    const afterDelete = await jsonRequest<{ data: { id: string }[] }>(`${app.url}/facts?userId=u1`, {
      internalToken: INTERNAL,
    });
    expect(afterDelete.body.data.map((fact) => fact.id)).not.toContain(activeLow.body.data.id);
  });

  it('manages projects and append-only history separately from payload', async () => {
    const created = await jsonRequest<{ data: { id: string; history: unknown[] } }>(`${app.url}/projects`, {
      method: 'POST',
      internalToken: INTERNAL,
      mainToken: MAIN,
      body: JSON.stringify({
        userId: 'u1',
        title: '云南行',
        goal: '完成 5 天行程',
        payload: { constraints: ['预算 5000'] },
      }),
    });
    expect(created.status).toBe(201);
    const projectId = created.body.data.id;
    expect(created.body.data.history.length).toBe(1);

    const updated = await jsonRequest<{ data: { status: string; history: { reason: string | null }[] } }>(
      `${app.url}/projects/${projectId}`,
      {
        method: 'PATCH',
        internalToken: INTERNAL,
        mainToken: MAIN,
        body: JSON.stringify({ status: 'paused', reason: '等假期确认' }),
      },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.data.status).toBe('paused');
    expect(updated.body.data.history.some((item) => item.reason === '等假期确认')).toBe(true);

    const appended = await jsonRequest(`${app.url}/projects/${projectId}/history`, {
      method: 'POST',
      internalToken: INTERNAL,
      mainToken: MAIN,
      body: JSON.stringify({ changed: { note: '联系民宿' }, reason: '补充' }),
    });
    expect(appended.status).toBe(201);
    const listed = await jsonRequest<{ data: { id: string; status: string; history: unknown[] }[] }>(
      `${app.url}/projects?userId=u1&status=paused`,
      { internalToken: INTERNAL },
    );
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0]?.history.length).toBeGreaterThanOrEqual(3);
  });
});

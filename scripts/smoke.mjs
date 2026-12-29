const base = (process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/u, '');
const userId = process.env.ADMIN_USER_ID ?? 'owner';
const password = process.env.ADMIN_PASSWORD ?? 'change-me-now';

async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(`${path} -> HTTP ${response.status}: ${JSON.stringify(body)}`);
  return body.data;
}

async function readSse(url, token) {
  const response = await fetch(`${base}${url}`, {
    headers: { accept: 'text/event-stream', authorization: `Bearer ${token}` },
  });
  if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}: ${await response.text()}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const dataLines = frame.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart());
      if (dataLines.length === 0) continue;
      events.push(JSON.parse(dataLines.join('\n')));
    }
  }
  return events;
}

const login = await request('/api/auth/login', {
  method: 'POST',
  body: JSON.stringify({ userId, password }),
});
const auth = { authorization: `Bearer ${login.token}` };
const conversation = await request('/api/conversations', {
  method: 'POST',
  headers: auth,
  body: JSON.stringify({ title: 'smoke test' }),
});

async function turn(content) {
  const created = await request('/api/messages', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ conversationId: conversation.id, content }),
  });
  const events = await readSse(created.streamUrl, login.token);
  const text = events.filter((event) => event.type === 'delta').map((event) => event.text).join('');
  const terminal = events.at(-1);
  console.log(JSON.stringify({ content, traceId: created.traceId, terminal: terminal?.type, text }, null, 2));
  if (terminal?.type !== 'done') process.exitCode = 1;
  return { events, text };
}

await turn('记住我不爱早起');
const second = await turn('我有什么偏好？');
if (!second.text.includes('我不爱早起')) {
  console.error('Smoke assertion failed: Main did not recall the saved fact.');
  process.exitCode = 1;
}

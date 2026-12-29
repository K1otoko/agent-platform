import { parseSseBuffer, type ParsedSseFrame } from '@agent-platform/shared';

export async function* readSse(response: Response): AsyncGenerator<ParsedSseFrame> {
  if (response.body === null) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseBuffer(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.frames) yield frame;
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const parsed = parseSseBuffer(`${buffer}\n\n`);
      for (const frame of parsed.frames) yield frame;
    }
  } finally {
    reader.releaseLock();
  }
}

import { z } from 'zod';
import { errorBody } from './errors.js';

export const statusStageSchema = z.enum(['thinking', 'worker', 'approval']);
export const statusStage = statusStageSchema;

export const statusEventSchema = z.object({
  type: z.literal('status'),
  stage: statusStageSchema,
});

export const deltaEventSchema = z.object({
  type: z.literal('delta'),
  text: z.string(),
});

export const approvalEventSchema = z.object({
  type: z.literal('approval'),
  approvalId: z.string().min(1),
  summary: z.string(),
  actionType: z.string(),
  status: z.string(),
});

export const errorEventSchema = z.object({
  type: z.literal('error'),
  code: z.string(),
  message: z.string(),
});

export const doneEventSchema = z.object({
  type: z.literal('done'),
  messageId: z.string().optional(),
  usage: z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() }),
});

export const streamEventSchema = z.discriminatedUnion('type', [
  statusEventSchema,
  deltaEventSchema,
  approvalEventSchema,
  errorEventSchema,
  doneEventSchema,
]);

export type StreamEvent = z.infer<typeof streamEventSchema>;
export type StatusEvent = z.infer<typeof statusEventSchema>;
export type DeltaEvent = z.infer<typeof deltaEventSchema>;
export type ApprovalEvent = z.infer<typeof approvalEventSchema>;
export type ErrorEvent = z.infer<typeof errorEventSchema>;
export type DoneEvent = z.infer<typeof doneEventSchema>;

export function formatSse(event: StreamEvent, id?: number): string {
  const lines: string[] = [];
  if (id !== undefined) lines.push(`id: ${id}`);
  lines.push(`event: ${event.type}`);
  lines.push(`data: ${JSON.stringify(event)}`);
  return `${lines.join('\n')}\n\n`;
}

export function formatSseError(error: unknown): string {
  const body = errorBody('INTERNAL_ERROR', error instanceof Error ? error.message : 'Unknown error');
  return formatSse({ type: 'error', ...body.error });
}

export interface ParsedSseFrame {
  id?: string;
  event?: string;
  data: string;
}

export function parseSseBuffer(buffer: string): { frames: ParsedSseFrame[]; rest: string } {
  const frames: ParsedSseFrame[] = [];
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  for (const raw of parts) {
    let id: string | undefined;
    let event: string | undefined;
    const dataLines: string[] = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('id:')) id = line.slice(3).trim();
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length > 0) {
      frames.push(id === undefined ? (event === undefined ? { data: dataLines.join('\n') } : { event, data: dataLines.join('\n') }) : { id, event, data: dataLines.join('\n') });
    }
  }
  return { frames, rest };
}

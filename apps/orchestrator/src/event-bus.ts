import { formatSse, type StreamEvent } from '@agent-platform/shared';

export interface StoredEvent {
  seq: number;
  event: StreamEvent;
}

interface TraceState {
  userId: string;
  events: StoredEvent[];
  nextSeq: number;
  closed: boolean;
  createdAt: number;
  listeners: Set<(stored: StoredEvent) => void>;
  cleanupTimer?: NodeJS.Timeout;
}

export class TurnEventBus {
  private readonly traces = new Map<string, TraceState>();

  constructor(private readonly ttlMs = 10 * 60_000) {}

  create(traceId: string, userId: string): void {
    if (this.traces.has(traceId)) return;
    this.traces.set(traceId, {
      userId,
      events: [],
      nextSeq: 1,
      closed: false,
      createdAt: Date.now(),
      listeners: new Set(),
    });
  }

  has(traceId: string): boolean {
    return this.traces.has(traceId);
  }

  owner(traceId: string): string | undefined {
    return this.traces.get(traceId)?.userId;
  }

  publish(traceId: string, event: StreamEvent): StoredEvent {
    let state = this.traces.get(traceId);
    if (state === undefined) {
      state = {
        userId: '',
        events: [],
        nextSeq: 1,
        closed: false,
        createdAt: Date.now(),
        listeners: new Set(),
      };
      this.traces.set(traceId, state);
    }
    const stored: StoredEvent = { seq: state.nextSeq, event };
    state.nextSeq += 1;
    state.events.push(stored);
    if (event.type === 'done' || event.type === 'error') {
      state.closed = true;
      this.scheduleCleanup(state);
    }
    for (const listener of state.listeners) listener(stored);
    return stored;
  }

  private scheduleCleanup(state: TraceState): void {
    if (state.cleanupTimer !== undefined) return;
    state.cleanupTimer = setTimeout(() => {
      for (const [traceId, candidate] of this.traces) {
        if (candidate === state) this.traces.delete(traceId);
      }
    }, this.ttlMs);
    state.cleanupTimer.unref?.();
  }

  async *stream(traceId: string, afterSeq: number, signal?: AbortSignal): AsyncGenerator<StoredEvent> {
    const state = this.traces.get(traceId);
    if (state === undefined) return;
    const queue: StoredEvent[] = state.events.filter((stored) => stored.seq > afterSeq);
    let wake: (() => void) | undefined;
    const listener = (stored: StoredEvent): void => {
      queue.push(stored);
      wake?.();
    };
    state.listeners.add(listener);
    const onAbort = (): void => wake?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      for (;;) {
        const next = queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (state.closed || signal?.aborted === true) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    } finally {
      state.listeners.delete(listener);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

export function sseLine(stored: StoredEvent): string {
  return formatSse(stored.event, stored.seq);
}

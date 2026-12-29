import { pino } from 'pino';
import {
  ApiError,
  estimateTokens,
  newTraceId,
  streamEventSchema,
  type StreamEvent,
} from '@agent-platform/shared';
import { appendAudit, type Db } from '@agent-platform/db';
import { MemoryClient } from '@agent-platform/memory-client';
import type { LlmProvider } from '@agent-platform/llm';
import type { OrchestratorConfig } from './config.js';
import type { TurnEventBus } from './event-bus.js';
import type { ConversationService } from './conversations.js';
import { readSse } from './sse-client.js';

export interface CreateTurnInput {
  userId: string;
  conversationId: string;
  channel: 'web' | 'wechat';
  content: string;
  attachments?: { type: 'image' | 'file'; url: string }[];
}

interface MainEvent {
  type: string;
  [key: string]: unknown;
}

export class TurnRunner {
  private readonly memory: MemoryClient;
  private readonly logger: pino.Logger;

  constructor(
    private readonly db: Db,
    private readonly config: OrchestratorConfig,
    private readonly conversations: ConversationService,
    private readonly events: TurnEventBus,
    private readonly summarizer: LlmProvider,
  ) {
    this.memory = new MemoryClient({
      baseUrl: config.memoryServiceUrl,
      internalToken: config.internalToken,
    });
    this.logger = pino({ level: config.logLevel, name: 'turn-runner' });
  }

  async createTurn(input: CreateTurnInput): Promise<{ traceId: string; streamUrl: string }> {
    await this.conversations.findOwned(input.userId, input.conversationId);
    const traceId = newTraceId();
    this.events.create(traceId, input.userId);
    await this.db.message.create({
      data: {
        conversationId: input.conversationId,
        role: 'user',
        content: input.content,
        meta: {
          traceId,
          channel: input.channel,
          ...(input.attachments !== undefined ? { attachments: input.attachments } : {}),
          tokens: estimateTokens(input.content),
        },
      },
    });
    await this.db.conversation.update({
      where: { id: input.conversationId },
      data: { updatedAt: new Date() },
    });
    void this.runTurn({ ...input, traceId }).catch((error: unknown) => {
      this.logger.error({ err: error instanceof Error ? error.message : String(error), traceId }, 'Turn runner crashed');
      const message = error instanceof Error ? error.message : 'Turn failed';
      this.publish(traceId, { type: 'error', code: 'INTERNAL_ERROR', message });
    });
    return { traceId, streamUrl: `/api/stream/${traceId}` };
  }

  private publish(traceId: string, event: StreamEvent): void {
    try {
      this.events.publish(traceId, event);
    } catch (error) {
      this.logger.warn({ err: error instanceof Error ? error.message : String(error), traceId }, 'Event publish failed');
    }
  }

  private async audit(input: Parameters<typeof appendAudit>[1]): Promise<void> {
    try {
      await appendAudit(this.db, input);
    } catch (error) {
      this.logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Audit write failed');
    }
  }

  private async runTurn(input: CreateTurnInput & { traceId: string }): Promise<void> {
    const startedAt = Date.now();
    this.publish(input.traceId, { type: 'status', stage: 'thinking' });
    const context = await this.conversations.context(input.conversationId);
    let facts: unknown[];
    let projects: unknown[];
    try {
      facts = await this.memory.listFacts({
        userId: input.userId,
        q: input.content,
        limit: 8,
        traceId: input.traceId,
      }) as unknown[];
      if (facts.length === 0) {
        // Generic questions such as "我有什么偏好？" may not share keywords with stored facts;
        // fall back to the user's highest-priority live facts so Main still receives memory.
        facts = await this.memory.listFacts({
          userId: input.userId,
          limit: 8,
          traceId: input.traceId,
        }) as unknown[];
      }
      projects = await this.memory.listProjects({
        userId: input.userId,
        status: 'active',
        traceId: input.traceId,
      }) as unknown[];
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('MEMORY_UNAVAILABLE', error instanceof Error ? error.message : 'Memory unavailable');
    }

    let response: Response;
    try {
      response = await fetch(`${this.config.mainAgentUrl.replace(/\/+$/u, '')}/invoke`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-token': this.config.internalToken,
          'x-trace-id': input.traceId,
        },
        body: JSON.stringify({
          userId: input.userId,
          conversationId: input.conversationId,
          messages: context.messages.map((message) => ({ role: message.role, content: message.content })),
          ...(context.summary !== undefined ? { summary: context.summary } : {}),
          memory: { facts, projects },
          traceId: input.traceId,
        }),
      });
    } catch (error) {
      throw new ApiError('PROVIDER_ERROR', `Main Agent unreachable: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    if (!response.ok || response.body === null) {
      const text = await response.text();
      let message = `Main Agent HTTP ${response.status}`;
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } };
        if (typeof parsed.error?.message === 'string') message = parsed.error.message;
      } catch {
        // keep HTTP message
      }
      throw new ApiError('PROVIDER_ERROR', message);
    }

    let assistantText = '';
    let usage = { input: 0, output: 0 };
    let finished = false;
    let mainError: { code: string; message: string } | undefined;
    for await (const frame of readSse(response)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(frame.data);
      } catch {
        continue;
      }
      const event = parsed as MainEvent;
      if (event.type === 'delta' && typeof event.text === 'string') {
        assistantText += event.text;
        this.publish(input.traceId, { type: 'delta', text: event.text });
        continue;
      }
      const checked = streamEventSchema.safeParse(parsed);
      if (!checked.success) continue;
      const streamEvent = checked.data;
      if (streamEvent.type === 'status' || streamEvent.type === 'approval') {
        this.publish(input.traceId, streamEvent);
      } else if (streamEvent.type === 'error') {
        mainError = { code: streamEvent.code, message: streamEvent.message };
        break;
      } else if (streamEvent.type === 'done') {
        usage = streamEvent.usage;
        finished = true;
      }
    }
    let finalError: { code: string; message: string } | undefined = mainError;
    if (finalError === undefined && !finished) {
      finalError = { code: 'PROVIDER_ERROR', message: 'Main Agent stream ended without done' };
    }

    if (finalError !== undefined) {
      if (assistantText.trim() !== '') {
        await this.db.message.create({
          data: {
            conversationId: input.conversationId,
            role: 'assistant',
            content: assistantText,
            meta: { traceId: input.traceId, error: finalError },
          },
        });
      }
      this.publish(input.traceId, { type: 'error', code: finalError.code, message: finalError.message });
      await this.audit({
        actor: 'main',
        action: 'llm.call',
        target: input.conversationId,
        payload: { messageCount: context.messages.length, traceId: input.traceId },
        result: { error: finalError, usage },
        durationMs: Date.now() - startedAt,
        traceId: input.traceId,
      });
      return;
    }

    const assistant = await this.db.message.create({
      data: {
        conversationId: input.conversationId,
        role: 'assistant',
        content: assistantText,
        meta: { traceId: input.traceId, usage, tokens: estimateTokens(assistantText) },
      },
    });
    await this.db.conversation.update({
      where: { id: input.conversationId },
      data: { updatedAt: new Date() },
    });
    this.publish(input.traceId, {
      type: 'done',
      messageId: assistant.id.toString(),
      usage,
    });
    await this.audit({
      actor: 'main',
      action: 'llm.call',
      target: input.conversationId,
      payload: { messageCount: context.messages.length, traceId: input.traceId },
      result: { usage },
      durationMs: Date.now() - startedAt,
      traceId: input.traceId,
    });
    void this.conversations
      .maybeSummarize(input.conversationId, this.summarizer, this.config)
      .catch((error: unknown) => {
        this.logger.warn({ err: error instanceof Error ? error.message : String(error), conversationId: input.conversationId }, 'Summary roll failed');
      });
  }
}

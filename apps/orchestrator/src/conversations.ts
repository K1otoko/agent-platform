import { ApiError, estimateTokens, newId } from '@agent-platform/shared';
import type { Db } from '@agent-platform/db';
import type { LlmProvider } from '@agent-platform/llm';
import type { OrchestratorConfig } from './config.js';

export interface ConversationDto {
  id: string;
  userId: string;
  channel: string;
  title: string | null;
  mainProvider: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageDto {
  id: string;
  conversationId: string;
  role: string;
  content: string;
  meta: unknown;
  createdAt: string;
}

function toConversationDto(row: {
  id: string;
  userId: string;
  channel: string;
  title: string | null;
  mainProvider: string;
  createdAt: Date;
  updatedAt: Date;
}): ConversationDto {
  return {
    id: row.id,
    userId: row.userId,
    channel: row.channel,
    title: row.title,
    mainProvider: row.mainProvider,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMessageDto(row: {
  id: bigint;
  conversationId: string;
  role: string;
  content: string;
  meta: unknown;
  createdAt: Date;
}): MessageDto {
  return {
    id: row.id.toString(),
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    meta: row.meta,
    createdAt: row.createdAt.toISOString(),
  };
}

export class ConversationService {
  constructor(
    private readonly db: Db,
    private readonly providerLabel: string,
  ) {}

  async create(userId: string, input: { title?: string | undefined; channel: 'web' | 'wechat' }): Promise<ConversationDto> {
    const row = await this.db.conversation.create({
      data: {
        id: newId('conv'),
        userId,
        channel: input.channel,
        mainProvider: this.providerLabel,
        title: input.title ?? null,
      },
    });
    return toConversationDto(row);
  }

  async list(userId: string): Promise<ConversationDto[]> {
    const rows = await this.db.conversation.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    return rows.map(toConversationDto);
  }

  async findOwned(userId: string, conversationId: string): Promise<ConversationDto> {
    const row = await this.db.conversation.findUnique({ where: { id: conversationId } });
    if (row === null || row.userId !== userId) throw new ApiError('NOT_FOUND', 'Conversation not found');
    return toConversationDto(row);
  }

  async messages(userId: string, conversationId: string): Promise<MessageDto[]> {
    await this.findOwned(userId, conversationId);
    const rows = await this.db.message.findMany({
      where: { conversationId },
      orderBy: { id: 'asc' },
    });
    return rows.map(toMessageDto);
  }

  async context(conversationId: string): Promise<{
    summary: string | undefined;
    messages: { id: bigint; role: 'user' | 'assistant' | 'system'; content: string }[];
  }> {
    const summaries = await this.db.conversationSummary.findMany({
      where: { conversationId },
      orderBy: { rangeEnd: 'asc' },
    });
    const lastRangeEnd = summaries.at(-1)?.rangeEnd ?? 0n;
    const rows = await this.db.message.findMany({
      where: {
        conversationId,
        id: { gt: lastRangeEnd },
        role: { in: ['user', 'assistant', 'system'] },
      },
      orderBy: { id: 'asc' },
    });
    const summary = summaries.length === 0
      ? undefined
      : summaries.map((item, index) => `摘要 ${index + 1}: ${item.summary}`).join('\n');
    return {
      summary,
      messages: rows.map((row) => ({
        id: row.id,
        role: row.role as 'user' | 'assistant' | 'system',
        content: row.content,
      })),
    };
  }

  async maybeSummarize(
    conversationId: string,
    summarizer: LlmProvider,
    config: Pick<OrchestratorConfig, 'summarizeMessageThreshold' | 'summarizeTokenThreshold' | 'summarizeBatch'>,
  ): Promise<number> {
    let created = 0;
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const summaries = await this.db.conversationSummary.findMany({
        where: { conversationId },
        orderBy: { rangeEnd: 'desc' },
        take: 1,
      });
      const lastRangeEnd = summaries[0]?.rangeEnd ?? 0n;
      const active = await this.db.message.findMany({
        where: { conversationId, id: { gt: lastRangeEnd }, role: { in: ['user', 'assistant', 'system'] } },
        orderBy: { id: 'asc' },
      });
      const totalTokens = active.reduce((sum, message) => sum + estimateTokens(message.content), 0);
      const overLimit = active.length > config.summarizeMessageThreshold || totalTokens > config.summarizeTokenThreshold;
      if (!overLimit || active.length < 2) break;
      const batch = active.slice(0, Math.min(config.summarizeBatch, active.length));
      if (batch.length === 0) break;
      const transcript = batch
        .map((message) => `${message.role}: ${message.content}`)
        .join('\n');
      let summaryText = '';
      try {
        for await (const event of summarizer.chat({
          system: '把下面的对话压缩成简短摘要，保留长期偏好、已做决定、未完成事项和关键事实。只输出摘要正文。',
          messages: [{ role: 'user', content: transcript }],
        })) {
          if (event.type === 'text') summaryText += event.text;
        }
      } catch (error) {
        throw new ApiError('PROVIDER_ERROR', `Summary generation failed: ${error instanceof Error ? error.message : 'unknown'}`);
      }
      summaryText = summaryText.trim();
      if (summaryText === '') throw new ApiError('PROVIDER_ERROR', 'Summary provider returned empty text');
      const first = batch[0];
      const last = batch[batch.length - 1];
      if (first === undefined || last === undefined) break;
      await this.db.conversationSummary.create({
        data: {
          conversationId,
          rangeStart: first.id,
          rangeEnd: last.id,
          summary: summaryText,
        },
      });
      created += 1;
    }
    return created;
  }
}

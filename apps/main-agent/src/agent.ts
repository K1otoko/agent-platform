import { ApiError, type StreamEvent } from '@agent-platform/shared';
import type { ChatMessage, LlmProvider, LlmRequest, ToolCall } from '@agent-platform/llm';
import { buildSystemPrompt } from './prompt.js';
import {
  MAIN_TOOL_SPECS,
  executeMainTool,
  type MainToolOptions,
  type ToolContext,
} from './tools.js';

export interface MainInvokeInput {
  userId: string;
  conversationId: string;
  messages: { role: 'user' | 'assistant' | 'system'; content: string }[];
  summary?: string | undefined;
  memory: { facts: Record<string, unknown>[]; projects: Record<string, unknown>[] };
  traceId?: string | undefined;
}

export interface MainAgentOptions extends MainToolOptions {
  provider: LlmProvider;
  maxToolRounds: number;
}

export class MainAgent {
  constructor(private readonly options: MainAgentOptions) {}

  async run(
    input: MainInvokeInput,
    emit: (event: StreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const traceId = input.traceId ?? 'tr_unknown';
    const system = buildSystemPrompt({ memory: input.memory, summary: input.summary });
    const messages: ChatMessage[] = input.messages.map((message) => ({
      role: message.role,
      content: message.content,
    }));
    const usage = { input: 0, output: 0 };
    const ctx: ToolContext = {
      userId: input.userId,
      conversationId: input.conversationId,
      traceId,
      signal,
      emit,
    };

    for (let round = 0; round < this.options.maxToolRounds; round += 1) {
      if (signal?.aborted === true) throw new ApiError('WORKER_TIMEOUT', 'Main invocation aborted');
      const calls: ToolCall[] = [];
      let assistantText = '';
      let finishReason = 'stop';
      const request: LlmRequest = {
        system,
        messages,
        tools: MAIN_TOOL_SPECS,
        ...(signal !== undefined ? { signal } : {}),
      };
      try {
        for await (const event of this.options.provider.chat(request)) {
          if (event.type === 'text') {
            if (event.text.length > 0) {
              assistantText += event.text;
              emit({ type: 'delta', text: event.text });
            }
          } else if (event.type === 'tool_call') {
            calls.push({ id: event.id, name: event.name, args: event.args });
          } else if (event.type === 'usage') {
            usage.input += event.input;
            usage.output += event.output;
          } else if (event.type === 'done') {
            finishReason = event.finishReason;
          }
        }
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError('PROVIDER_ERROR', `Main provider failed: ${error instanceof Error ? error.message : 'unknown'}`);
      }
      if (calls.length === 0) {
        void finishReason;
        emit({ type: 'done', usage });
        return;
      }
      messages.push({ role: 'assistant', content: assistantText, toolCalls: calls });
      const results = await Promise.all(calls.map((call) => executeMainTool(call, this.options, ctx)));
      for (let index = 0; index < calls.length; index += 1) {
        const call = calls[index];
        const result = results[index];
        if (call === undefined || result === undefined) continue;
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify(result),
        });
      }
    }
    throw new ApiError('PROVIDER_ERROR', `Main exceeded the maximum of ${this.options.maxToolRounds} tool rounds`);
  }
}

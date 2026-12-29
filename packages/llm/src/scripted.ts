import { randomUUID } from 'node:crypto';
import { sleep } from '@agent-platform/shared';
import type { LlmEvent, LlmProvider, LlmRequest, ToolCall } from './types.js';

export interface ScriptedToolCall {
  name: string;
  args: unknown;
  id?: string;
}

export interface ScriptedResponse {
  text?: string;
  toolCalls?: ScriptedToolCall[];
  usage?: { input: number; output: number };
  finishReason?: string;
  error?: string;
  delayMs?: number;
}

export class ScriptedLlmProvider implements LlmProvider {
  readonly requests: LlmRequest[] = [];
  private readonly queue: ScriptedResponse[];

  constructor(responses: ScriptedResponse[], readonly id = 'mock:scripted') {
    this.queue = [...responses];
  }

  async *chat(req: LlmRequest): AsyncGenerator<LlmEvent> {
    this.requests.push(req);
    const response = this.queue.shift();
    if (response === undefined) throw new Error(`ScriptedLlmProvider(${this.id}) has no response left`);
    if (response.delayMs !== undefined && response.delayMs > 0) {
      await sleep(response.delayMs);
    }
    if (response.error !== undefined) throw new Error(response.error);
    if (response.text !== undefined && response.text.length > 0) {
      yield { type: 'text', text: response.text };
    }
    if (response.toolCalls !== undefined) {
      for (const call of response.toolCalls) {
        const id = call.id ?? `call_${randomUUID()}`;
        const toolCall: ToolCall = { id, name: call.name, args: call.args };
        void toolCall;
        yield { type: 'tool_call', id, name: call.name, args: call.args };
      }
    }
    yield {
      type: 'usage',
      input: response.usage?.input ?? 10,
      output: response.usage?.output ?? 5,
    };
    yield { type: 'done', finishReason: response.finishReason ?? (response.toolCalls?.length ? 'tool-calls' : 'stop') };
  }
}

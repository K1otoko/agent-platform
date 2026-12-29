import {
  jsonSchema,
  streamText,
  tool,
  type JSONSchema7,
  type ModelMessage,
  type ToolSet,
  type ToolResultPart,
} from 'ai';
import type { LanguageModel } from 'ai';
import type { ChatMessage, LlmEvent, LlmProvider, LlmRequest, ToolSpec } from './types.js';

function toModelMessages(messages: ChatMessage[]): ModelMessage[] {
  const converted: ModelMessage[] = [];
  let pendingToolResults: ToolResultPart[] = [];
  const flushTools = (): void => {
    if (pendingToolResults.length === 0) return;
    converted.push({ role: 'tool', content: pendingToolResults });
    pendingToolResults = [];
  };
  for (const message of messages) {
    if (message.role === 'tool') {
      pendingToolResults.push({
        type: 'tool-result',
        toolCallId: message.toolCallId,
        toolName: message.name ?? 'unknown',
        output: { type: 'text', value: message.content },
      });
      continue;
    }
    flushTools();
    if (message.role !== 'assistant') {
      converted.push({ role: message.role, content: message.content });
      continue;
    }
    const toolCalls = message.toolCalls ?? [];
    if (toolCalls.length === 0) {
      converted.push({ role: 'assistant', content: message.content });
    } else {
      converted.push({
        role: 'assistant',
        content: [
          ...(message.content.length > 0 ? [{ type: 'text' as const, text: message.content }] : []),
          ...toolCalls.map((call) => ({
            type: 'tool-call' as const,
            toolCallId: call.id,
            toolName: call.name,
            input: call.args,
          })),
        ],
      });
    }
  }
  flushTools();
  return converted;
}

function toTools(specs: ToolSpec[] | undefined): ToolSet | undefined {
  if (specs === undefined || specs.length === 0) return undefined;
  const tools: ToolSet = {};
  for (const spec of specs) {
    tools[spec.name] = tool({
      description: spec.description,
      inputSchema: jsonSchema(spec.inputSchema as JSONSchema7),
    });
  }
  return tools;
}

export class AiSdkProvider implements LlmProvider {
  constructor(
    readonly id: string,
    private readonly model: LanguageModel,
  ) {}

  async *chat(req: LlmRequest): AsyncGenerator<LlmEvent> {
    const tools = toTools(req.tools);
    const result = streamText({
      model: this.model,
      system: req.system,
      messages: toModelMessages(req.messages),
      ...(tools !== undefined ? { tools, toolChoice: 'auto' as const } : {}),
      ...(req.signal !== undefined ? { abortSignal: req.signal } : {}),
      maxRetries: 1,
    });
    let finished = false;
    for await (const part of result.fullStream) {
      switch (part.type) {
        case 'text-delta':
          yield { type: 'text', text: part.text };
          break;
        case 'tool-call':
          yield { type: 'tool_call', id: part.toolCallId, name: part.toolName, args: part.input };
          break;
        case 'tool-error':
          throw part.error instanceof Error ? part.error : new Error('Tool execution error');
        case 'finish': {
          yield {
            type: 'usage',
            input: part.totalUsage.inputTokens ?? 0,
            output: part.totalUsage.outputTokens ?? 0,
          };
          yield { type: 'done', finishReason: part.finishReason };
          finished = true;
          break;
        }
        case 'error':
          throw part.error instanceof Error ? part.error : new Error('Provider stream error');
        case 'abort':
          throw new Error(part.reason ?? 'Provider stream aborted');
        default:
          break;
      }
    }
    if (!finished) {
      const usage = await result.usage;
      yield {
        type: 'usage',
        input: usage.inputTokens ?? 0,
        output: usage.outputTokens ?? 0,
      };
      yield { type: 'done', finishReason: await result.finishReason };
    }
  }
}

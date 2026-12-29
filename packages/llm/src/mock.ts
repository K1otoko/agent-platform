import { randomUUID } from 'node:crypto';
import { estimateTokens } from '@agent-platform/shared';
import type { ChatMessage, LlmEvent, LlmProvider, LlmRequest } from './types.js';

interface SystemMemory {
  facts: { content: string }[];
}

function lastUserIndex(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return i;
  }
  return -1;
}

function parseToolJson(messages: ChatMessage[]): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    try {
      const parsed: unknown = JSON.parse(message.content);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        results.push(parsed as Record<string, unknown>);
      }
    } catch {
      // A tool may legitimately return plain text; the mock ignores it.
    }
  }
  return results;
}

function extractFacts(system: string): { content: string }[] {
  const match = /<facts>([\s\S]*?)<\/facts>/u.exec(system);
  if (match?.[1] === undefined) return [];
  try {
    const parsed = JSON.parse(match[1]) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is { content: string } => typeof item === 'object' && item !== null && typeof (item as { content?: unknown }).content === 'string');
  } catch {
    return [];
  }
}

function callId(): string {
  return `call_${randomUUID()}`;
}

function userText(req: LlmRequest): { lastIndex: number; text: string } {
  const lastIndex = lastUserIndex(req.messages);
  const message = lastIndex >= 0 ? req.messages[lastIndex] : undefined;
  return { lastIndex, text: message?.role === 'user' ? message.content : '' };
}

function afterLastUser(messages: ChatMessage[], lastIndex: number): ChatMessage[] {
  return lastIndex >= 0 ? messages.slice(lastIndex + 1) : messages;
}

function resultJson(payload: Record<string, unknown>): string {
  return JSON.stringify(payload);
}

function* emitText(req: LlmRequest, text: string): Generator<LlmEvent> {
  const input = estimateTokens(req.system + req.messages.map((message) => message.content).join('\n'));
  const output = estimateTokens(text);
  yield { type: 'text', text };
  yield { type: 'usage', input, output };
  yield { type: 'done', finishReason: 'stop' };
}

function* emitToolCalls(req: LlmRequest, calls: { name: string; args: unknown }[]): Generator<LlmEvent> {
  const input = estimateTokens(req.system + req.messages.map((message) => message.content).join('\n'));
  let output = 0;
  for (const call of calls) {
    const id = callId();
    output += estimateTokens(JSON.stringify(call.args));
    yield { type: 'tool_call', id, name: call.name, args: call.args };
  }
  yield { type: 'usage', input, output };
  yield { type: 'done', finishReason: 'tool-calls' };
}

export class HeuristicMockProvider implements LlmProvider {
  constructor(
    readonly id: string,
    private readonly mode: 'main' | 'worker' | 'summary' = 'main',
  ) {}

  async *chat(req: LlmRequest): AsyncGenerator<LlmEvent> {
    if (this.mode === 'summary') {
      const text = req.messages.map((message) => message.content).join(' ').replace(/\s+/g, ' ').trim();
      yield* emitText(req, `摘要：${text.slice(0, 240)}`);
      return;
    }

    const { lastIndex, text } = userText(req);
    if (this.mode === 'worker') {
      const results = parseToolJson(afterLastUser(req.messages, lastIndex));
      const suffix = results.length > 0 ? ` 工具结果：${JSON.stringify(results).slice(0, 300)}` : '';
      yield* emitText(req, `（mock worker）已完成任务：${text.replace(/\s+/g, ' ').slice(0, 160)}${suffix}`);
      return;
    }

    const after = afterLastUser(req.messages, lastIndex);
    const calledTools = after.flatMap((message) =>
      message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => call.name) : [],
    );
    const toolResults = parseToolJson(after);

    const isMemoryIntent = /记住|记下|以后都|以后别|别忘/u.test(text);
    if (isMemoryIntent) {
      if (!calledTools.includes('memory_write')) {
        const content = text
          .replace(/^[，,。！!\s]*(请|帮我|麻烦)?(记住|记下|以后都|以后别|别忘)[，,：:\s]*/u, '')
          .trim();
        yield* emitToolCalls(req, [
          {
            name: 'memory_write',
            args: { facts: [{ topic: 'preference', content: content.length > 0 ? content : text, source: 'manual', priority: 5 }] },
          },
        ]);
        return;
      }
      yield* emitText(req, `已记住：${text}`);
      return;
    }

    if (/云南/u.test(text) && /攻略/u.test(text)) {
      if (!calledTools.includes('create_worker')) {
        yield* emitToolCalls(req, [
          {
            name: 'create_worker',
            args: { task: '调研云南旅游景点', context: '请给出 3 个云南值得去的景点，每个一句话。', allowedTools: [] },
          },
          {
            name: 'create_worker',
            args: { task: '调研云南美食与交通', context: '请给出 2 条云南美食与交通建议，每条一句话。', allowedTools: [] },
          },
        ]);
        return;
      }
      if (!calledTools.includes('wait_workers')) {
        const workerIds = toolResults
          .map((result) => {
            const data = result.data;
            if (typeof data === 'object' && data !== null && 'workerId' in data) {
              const workerId = (data as { workerId?: unknown }).workerId;
              if (typeof workerId === 'string') return workerId;
            }
            if (typeof result.workerId === 'string') return result.workerId;
            return undefined;
          })
          .filter((value): value is string => value !== undefined);
        if (workerIds.length > 0) {
          yield* emitToolCalls(req, [{ name: 'wait_workers', args: { workerIds } }]);
          return;
        }
      }
      const outputs = toolResults
        .flatMap((result) => {
          const data = result.data;
          if (typeof data === 'object' && data !== null && Array.isArray((data as { workers?: unknown }).workers)) {
            return (data as { workers: unknown[] }).workers;
          }
          return [];
        })
        .map((worker) => {
          if (typeof worker === 'object' && worker !== null && 'output' in worker) {
            const output = (worker as { output?: unknown }).output;
            if (typeof output === 'object' && output !== null && 'text' in output) {
              const value = (output as { text?: unknown }).text;
              if (typeof value === 'string') return value;
            }
          }
          return '';
        })
        .filter((value) => value.length > 0);
      yield* emitText(req, `云南旅游攻略（mock 汇总）：\n${outputs.join('\n') || '暂无 Worker 结果'}`);
      return;
    }

    if (/提交/u.test(text)) {
      if (!calledTools.includes('request_approval')) {
        yield* emitToolCalls(req, [
          {
            name: 'request_approval',
            args: {
              actionType: 'web.submit',
              tool: 'browser_submit',
              args: { selector: 'form', confirm: true },
              summary: '提交当前页面表单（mock 示例）',
            },
          },
        ]);
        return;
      }
      yield* emitText(req, '已创建审批工单，请在本对话的审批卡上确认或拒绝；未批准前不会执行。');
      return;
    }

    if (/偏好|我喜欢什么|记得什么|长期记忆/u.test(text)) {
      const facts = extractFacts(req.system);
      if (facts.length > 0) {
        yield* emitText(req, `根据长期记忆：${facts.map((fact) => fact.content).join('；')}`);
      } else {
        yield* emitText(req, '目前还没有保存的长期偏好。');
      }
      return;
    }

    const workerResults = toolResults.filter((result) => result.ok !== false);
    yield* emitText(
      req,
      workerResults.length > 0
        ? `（mock）已处理，工具结果：${resultJson({ count: workerResults.length }).slice(0, 120)}`
        : `（mock）已收到：${text}`,
    );
  }
}

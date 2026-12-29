import fs from 'node:fs/promises';
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';
import { ApiError, signMainToolsToken, type StreamEvent } from '@agent-platform/shared';
import type { MainInvokeInput } from './agent.js';
import type { MainConfig } from './config.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

const MAIN_PROMPT_TAGS = 'platform_context|facts|projects|conversation_summary|conversation|turn_instruction';
const MAIN_PROMPT_TAG_PATTERN = new RegExp(`</?(?:${MAIN_PROMPT_TAGS})>`, 'gi');

/** Neutralize platform delimiter tags inside user/memory/model text so data cannot close its section. */
function escapePromptTags(value: string): string {
  return value.replace(MAIN_PROMPT_TAG_PATTERN, (tag) => tag.replace('<', '&lt;').replace('>', '&gt;'));
}

function extractAssistantText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is Record<string, unknown> => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => String(block.text))
    .join('');
}

function childEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const keep = [
    'PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP',
    'SystemRoot', 'SystemDrive', 'ComSpec', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE',
    'HOMEDRIVE', 'HOMEPATH', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of keep) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function describeDshFailure(finishReason: string | null, events: readonly unknown[]): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!isRecord(event) || event.type !== 'turn/end' || !isRecord(event.data)) continue;
    const reason = event.data.reason;
    if (!isRecord(reason) || reason.kind !== 'error') continue;
    const failure = reason.error;
    if (isRecord(failure) && typeof failure.message === 'string' && failure.message.length > 0) {
      return `DSH turn failed: ${failure.message}`;
    }
    if (failure !== undefined) {
      try {
        return `DSH turn failed: ${JSON.stringify(failure).slice(0, 1000)}`;
      } catch {
        return 'DSH turn failed';
      }
    }
  }
  return `DSH turn ended with finishReason=${finishReason ?? 'null'}`;
}

export function buildDshMainPrompt(input: MainInvokeInput): string {
  const transcript = input.messages
    .map((message) => `${message.role.toUpperCase()}:\n${escapePromptTags(message.content)}`)
    .join('\n\n');
  const facts = escapePromptTags(JSON.stringify(input.memory.facts));
  const projects = escapePromptTags(JSON.stringify(input.memory.projects));
  const summary = input.summary !== undefined ? escapePromptTags(input.summary) : '';
  const parts = [
    '<platform_context>',
    `<facts>\n${facts}\n</facts>`,
    `<projects>\n${projects}\n</projects>`,
  ];
  if (input.summary !== undefined && input.summary.trim() !== '') {
    parts.push(`<conversation_summary>\n${summary}\n</conversation_summary>`);
  }
  parts.push(
    '</platform_context>',
    '<conversation>',
    transcript,
    '</conversation>',
    '<turn_instruction>请基于以上平台上下文和最近对话，处理最后一条用户消息。按系统角色规则使用平台工具；不要声称执行了未执行的动作。</turn_instruction>',
  );
  return parts.join('\n\n');
}

/**
 * DSH-backed Main Agent for V1.
 *
 * One DSH process handles one platform turn. The process closes at the end of the
 * turn, which is the only reliable cancellation path in the current DSH SDK.
 * The platform prompt carries the recent conversation, memory snapshot and
 * summary; DSH's session store is not used as the source of long-term memory.
 */
export class DshMainAgent {
  constructor(private readonly config: MainConfig) {}

  async run(
    input: MainInvokeInput,
    emit: (event: StreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const traceId = input.traceId ?? 'tr_unknown';
    const secret = this.config.mcpCapabilitySecret;
    if (secret === undefined || secret.trim() === '') {
      throw new ApiError('INTERNAL_ERROR', 'MCP_CAPABILITY_SECRET is required for DSH Main');
    }
    const apiKey = this.config.dshApiKey ?? process.env.DEEPSEEK_API_KEY?.trim();
    if ((this.config.dshProvider ?? 'deepseek-official') === 'deepseek-official' && (apiKey ?? '') === '') {
      throw new ApiError('PROVIDER_ERROR', 'DEEPSEEK_API_KEY is required for the DSH Main runtime');
    }
    if (isAborted(signal)) throw new ApiError('WORKER_TIMEOUT', 'Main invocation aborted');

    const dshHome = this.config.dshHome ?? `${process.cwd()}/.tmp/dsh-main/home`;
    const workspace = this.config.dshWorkspace ?? `${process.cwd()}/.tmp/dsh-main/work`;
    const patchFile = this.config.dshPatchFile;
    const mcpUrl = this.config.mcpToolsUrl;
    if (patchFile === undefined || mcpUrl === undefined) {
      throw new ApiError('INTERNAL_ERROR', 'DSH Main patch or platform MCP URL is not configured');
    }
    await fs.mkdir(dshHome, { recursive: true });
    await fs.mkdir(workspace, { recursive: true });
    try {
      await fs.access(patchFile);
    } catch {
      throw new ApiError('INTERNAL_ERROR', `DSH Main profile patch not found: ${patchFile}`);
    }

    const token = await signMainToolsToken(input.userId, input.conversationId, traceId, secret, 3600);
    const env = childEnv({
      DSH_HOME: dshHome,
      DSH_TELEMETRY_DISABLED: '1',
      DSH_PERMISSION_MODE: 'read-only',
      DSH_PRIMARY_RUNTIME: '',
      PLATFORM_MCP_URL: mcpUrl,
      PLATFORM_MCP_TOKEN: token,
      DEEPSEEK_API_KEY: apiKey,
      DEEPSEEK_BASE_URL: this.config.dshBaseUrl,
    });
    const harness = new DeepSeekHarness({
      profile: 'sdk',
      dshHome,
      patches: [patchFile],
      cwd: workspace,
      processCwd: workspace,
      provider: this.config.dshProvider ?? 'deepseek-official',
      model: this.config.dshModel ?? 'deepseek-flash',
      maxTokens: this.config.dshMaxTokens ?? 8192,
      approvalRequests: false,
      initializeTimeoutMs: this.config.dshInitializeTimeoutMs ?? 30_000,
      env,
    });

    const usage = { input: 0, output: 0 };
    let sawAssistantText = false;

    try {
      await harness.start();
      if (isAborted(signal)) throw new ApiError('WORKER_TIMEOUT', 'Main invocation aborted');
      const session = harness.session();
      const runPromise = session.run(buildDshMainPrompt(input), {
        timeZone: this.config.dshTimeZone,
        onNotification: (notification) => {
          const params = notification.params;
          if (notification.method !== 'session.event' || params.sessionId !== session.id) return;
          const event = isRecord(params.event) ? params.event : undefined;
          if (event === undefined || event.type !== 'assistant/message' || !isRecord(event.data)) return;
          const message = isRecord(event.data.message) ? event.data.message : undefined;
          const text = extractAssistantText(message?.content);
          if (text.length > 0) {
            sawAssistantText = true;
            emit({ type: 'delta', text });
          }
          const stepUsage = event.data.usage;
          if (isRecord(stepUsage)) {
            const inputTokens = typeof stepUsage.inputTokens === 'number' ? stepUsage.inputTokens : 0;
            const cacheRead = typeof stepUsage.cacheReadTokens === 'number' ? stepUsage.cacheReadTokens : 0;
            const cacheWrite = typeof stepUsage.cacheWriteTokens === 'number' ? stepUsage.cacheWriteTokens : 0;
            const outputTokens = typeof stepUsage.outputTokens === 'number' ? stepUsage.outputTokens : 0;
            usage.input += inputTokens + cacheRead + cacheWrite;
            usage.output += outputTokens;
          }
        },
      });
      // The SDK has no cancel RPC. Closing the harness is the only way to stop an
      // in-flight turn; attach a catch so a cancellation cannot leak an unhandled rejection.
      void runPromise.catch(() => undefined);
      const abortPromise = new Promise<never>((_resolve, reject) => {
        if (signal === undefined) return;
        const onAbort = (): void => {
          void harness.close().catch(() => undefined);
          reject(new ApiError('WORKER_TIMEOUT', 'Main invocation aborted'));
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      });
      const result = await Promise.race([runPromise, abortPromise]);
      if (isAborted(signal)) throw new ApiError('WORKER_TIMEOUT', 'Main invocation aborted');
      if (result.finishReason !== 'completed' && result.finishReason !== 'max-tokens') {
        throw new ApiError('PROVIDER_ERROR', describeDshFailure(result.finishReason, result.events));
      }
      // Text is step-committed in DSH, not token-streamed. If a provider only
      // exposed text in finalResponse, still deliver it exactly once.
      if (!sawAssistantText && result.finalResponse.trim() !== '') {
        emit({ type: 'delta', text: result.finalResponse });
      }
      emit({ type: 'done', usage });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('PROVIDER_ERROR', `DSH Main runtime failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      await harness.close().catch(() => undefined);
    }
  }
}

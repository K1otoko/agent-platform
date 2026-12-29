import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import { AiSdkProvider } from './ai-sdk.js';
import { HeuristicMockProvider } from './mock.js';
import type { LlmProvider } from './types.js';

export type MockMode = 'main' | 'worker' | 'summary';

function requireKey(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') throw new Error(`Missing required provider key: ${name}`);
  return value;
}

export function currentMainModelId(env: NodeJS.ProcessEnv = process.env): string {
  const provider = env.MAIN_PROVIDER?.trim() || 'mock';
  const model = env.MAIN_MODEL?.trim() || (provider === 'mock' ? 'main' : '');
  return `${provider}:${model}`;
}

export function currentSummarizerModelId(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SUMMARIZER_MODEL?.trim();
  return configured && configured.length > 0 ? configured : currentMainModelId(env);
}

export function resolveProvider(
  modelId: string,
  env: NodeJS.ProcessEnv = process.env,
  mockMode: MockMode = 'main',
): LlmProvider {
  const separator = modelId.indexOf(':');
  const kind = separator >= 0 ? modelId.slice(0, separator) : modelId;
  const modelName = separator >= 0 ? modelId.slice(separator + 1) : '';
  if (kind === 'mock') return new HeuristicMockProvider(modelId, mockMode);
  if (modelName.trim() === '') throw new Error(`Model id must be "provider:model", got: ${modelId}`);

  let model: LanguageModel;
  switch (kind) {
    case 'openai':
      model = createOpenAI({
        apiKey: requireKey(env, 'OPENAI_API_KEY'),
        ...(env.OPENAI_BASE_URL ? { baseURL: env.OPENAI_BASE_URL } : {}),
      })(modelName);
      break;
    case 'openai-compatible':
      model = createOpenAI({
        apiKey: requireKey(env, 'OPENAI_API_KEY'),
        baseURL: requireKey(env, 'OPENAI_BASE_URL'),
        name: 'openai-compatible',
      })(modelName);
      break;
    case 'anthropic':
      model = createAnthropic({
        apiKey: requireKey(env, 'ANTHROPIC_API_KEY'),
        ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}),
      })(modelName);
      break;
    case 'deepseek':
      model = createDeepSeek({
        apiKey: requireKey(env, 'DEEPSEEK_API_KEY'),
        ...(env.DEEPSEEK_BASE_URL ? { baseURL: env.DEEPSEEK_BASE_URL } : {}),
      })(modelName);
      break;
    default:
      throw new Error(`Unsupported provider: ${kind}`);
  }
  return new AiSdkProvider(modelId, model);
}

import { intEnv, optionalEnv, requireEnv } from '@agent-platform/shared';
import { currentMainModelId as modelIdOf } from '@agent-platform/llm';

export interface MainConfig {
  port: number;
  internalToken: string;
  memoryServiceUrl: string;
  memoryWriteToken: string;
  orchestratorUrl: string;
  modelId: string;
  maxToolRounds: number;
  workerWaitMs: number;
  logLevel: string;
}

export function loadMainConfig(env: NodeJS.ProcessEnv = process.env): MainConfig {
  return {
    port: intEnv(env, 'PORT', 3002, 1, 65535),
    internalToken: requireEnv(env, 'INTERNAL_TOKEN'),
    memoryServiceUrl: optionalEnv(env, 'MEMORY_SERVICE_URL', 'http://127.0.0.1:3001'),
    memoryWriteToken: requireEnv(env, 'MEMORY_WRITE_TOKEN'),
    orchestratorUrl: optionalEnv(env, 'ORCHESTRATOR_URL', 'http://127.0.0.1:3000'),
    modelId: modelIdOf(env),
    maxToolRounds: intEnv(env, 'MAIN_MAX_TOOL_ROUNDS', 8, 1, 32),
    workerWaitMs: intEnv(env, 'MAIN_WORKER_WAIT_MS', 190000, 100, 1_800_000),
    logLevel: optionalEnv(env, 'LOG_LEVEL', 'info'),
  };
}

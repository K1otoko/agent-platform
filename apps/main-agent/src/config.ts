import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { intEnv, optionalEnv, requireEnv } from '@agent-platform/shared';
import { currentMainModelId as modelIdOf } from '@agent-platform/llm';

export interface MainConfig {
  port: number;
  internalToken: string;
  mainRuntime?: 'api' | 'dsh' | undefined;
  memoryServiceUrl: string;
  memoryWriteToken: string;
  orchestratorUrl: string;
  mcpCapabilitySecret?: string | undefined;
  mcpToolsUrl?: string | undefined;
  dshHome?: string | undefined;
  dshWorkspace?: string | undefined;
  dshPatchFile?: string | undefined;
  dshProvider?: string | undefined;
  dshModel?: string | undefined;
  dshMaxTokens?: number | undefined;
  dshApiKey?: string | undefined;
  dshBaseUrl?: string | undefined;
  dshInitializeTimeoutMs?: number | undefined;
  dshTimeZone?: string | undefined;
  modelId: string;
  maxToolRounds: number;
  workerWaitMs: number;
  logLevel: string;
}

export function loadMainConfig(env: NodeJS.ProcessEnv = process.env): MainConfig {
  const mainRuntime = optionalEnv(env, 'MAIN_RUNTIME', 'api');
  if (mainRuntime !== 'api' && mainRuntime !== 'dsh') {
    throw new Error('MAIN_RUNTIME must be api or dsh');
  }
  const port = intEnv(env, 'PORT', 3002, 1, 65535);
  const dshRoot = path.resolve(process.cwd(), '.tmp', 'dsh-main');
  const mcpCapabilitySecret = env.MCP_CAPABILITY_SECRET?.trim() || undefined;
  const dshProvider = optionalEnv(env, 'DSH_MAIN_PROVIDER', 'deepseek-official');
  const dshApiKey = env.DEEPSEEK_API_KEY?.trim() || undefined;
  const dshPatchFile = optionalEnv(
    env,
    'DSH_MAIN_PATCH',
    fileURLToPath(new URL('../dsh/main-restricted.yml', import.meta.url)),
  );
  if (mainRuntime === 'dsh') {
    if (mcpCapabilitySecret === undefined) {
      throw new Error('MCP_CAPABILITY_SECRET is required when MAIN_RUNTIME=dsh');
    }
    if (dshProvider !== 'deepseek-official') {
      throw new Error('DSH_MAIN_PROVIDER must be deepseek-official in V1');
    }
    if (dshApiKey === undefined) {
      throw new Error('DEEPSEEK_API_KEY is required when MAIN_RUNTIME=dsh and DSH_MAIN_PROVIDER=deepseek-official');
    }
    if (!existsSync(dshPatchFile)) {
      throw new Error(`DSH_MAIN_PATCH not found: ${dshPatchFile}`);
    }
  }
  return {
    port,
    internalToken: requireEnv(env, 'INTERNAL_TOKEN'),
    mainRuntime,
    memoryServiceUrl: optionalEnv(env, 'MEMORY_SERVICE_URL', 'http://127.0.0.1:3001'),
    memoryWriteToken: requireEnv(env, 'MEMORY_WRITE_TOKEN'),
    orchestratorUrl: optionalEnv(env, 'ORCHESTRATOR_URL', 'http://127.0.0.1:3000'),
    mcpCapabilitySecret,
    mcpToolsUrl: optionalEnv(env, 'PLATFORM_MCP_URL', `http://127.0.0.1:${port}/mcp/main`),
    dshHome: optionalEnv(env, 'DSH_MAIN_HOME', path.join(dshRoot, 'home')),
    dshWorkspace: optionalEnv(env, 'DSH_MAIN_WORKSPACE', path.join(dshRoot, 'work')),
    dshPatchFile,
    dshProvider,
    dshModel: optionalEnv(env, 'DSH_MAIN_MODEL', 'deepseek-flash'),
    dshMaxTokens: intEnv(env, 'DSH_MAIN_MAX_TOKENS', 8192, 128, 1_000_000),
    dshApiKey,
    dshBaseUrl: env.DEEPSEEK_BASE_URL?.trim() || undefined,
    dshInitializeTimeoutMs: intEnv(env, 'DSH_MAIN_INITIALIZE_TIMEOUT_MS', 30_000, 1000, 120_000),
    dshTimeZone: optionalEnv(env, 'DSH_MAIN_TIME_ZONE', 'Asia/Shanghai'),
    modelId: modelIdOf(env),
    maxToolRounds: intEnv(env, 'MAIN_MAX_TOOL_ROUNDS', 8, 1, 32),
    workerWaitMs: intEnv(env, 'MAIN_WORKER_WAIT_MS', 190000, 100, 1_800_000),
    logLevel: optionalEnv(env, 'LOG_LEVEL', 'info'),
  };
}

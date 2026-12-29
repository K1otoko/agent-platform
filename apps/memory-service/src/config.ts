import { intEnv, optionalEnv, requireEnv } from '@agent-platform/shared';

export interface MemoryServiceConfig {
  port: number;
  databaseUrl: string;
  internalToken: string;
  memoryWriteToken: string;
  logLevel: string;
}

export function loadMemoryConfig(env: NodeJS.ProcessEnv = process.env): MemoryServiceConfig {
  return {
    port: intEnv(env, 'PORT', 3001, 1, 65535),
    databaseUrl: requireEnv(env, 'DATABASE_URL'),
    internalToken: requireEnv(env, 'INTERNAL_TOKEN'),
    memoryWriteToken: requireEnv(env, 'MEMORY_WRITE_TOKEN'),
    logLevel: optionalEnv(env, 'LOG_LEVEL', 'info'),
  };
}

import path from 'node:path';
import { intEnv, optionalEnv, requireEnv } from '@agent-platform/shared';

export interface McpConfig {
  port: number;
  workDir: string;
  browserProfileDir: string;
  browserConcurrency: number;
  browserHeadless: boolean;
  allowPrivateNetwork: boolean;
  capabilitySecret: string;
  orchestratorUrl: string;
  approvalVerifyToken: string;
  shellAllowlist: string[];
  logLevel: string;
}

export function loadMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const allowlist = optionalEnv(env, 'SHELL_ALLOWLIST', '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return {
    port: intEnv(env, 'PORT', 8080, 1, 65535),
    workDir: path.resolve(optionalEnv(env, 'WORK_DIR', './data/work')),
    browserProfileDir: path.resolve(optionalEnv(env, 'BROWSER_PROFILE_DIR', './data/chrome-profile')),
    browserConcurrency: intEnv(env, 'BROWSER_CONCURRENCY', 2, 1, 16),
    browserHeadless: optionalEnv(env, 'BROWSER_HEADLESS', 'true') !== 'false',
    allowPrivateNetwork: optionalEnv(env, 'BROWSER_ALLOW_PRIVATE_NETWORK', 'false') === 'true',
    capabilitySecret: requireEnv(env, 'MCP_CAPABILITY_SECRET'),
    orchestratorUrl: optionalEnv(env, 'ORCHESTRATOR_URL', 'http://127.0.0.1:3000'),
    approvalVerifyToken: requireEnv(env, 'APPROVAL_VERIFY_TOKEN'),
    shellAllowlist: allowlist,
    logLevel: optionalEnv(env, 'LOG_LEVEL', 'info'),
  };
}

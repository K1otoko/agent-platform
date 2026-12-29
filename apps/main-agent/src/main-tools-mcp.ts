import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  cancelBotToolSchema,
  dispatchBotToolSchema,
  memorySearchToolSchema,
  memoryWriteSchema,
  requestApprovalToolSchema,
  waitBotsToolSchema,
  type ToolName,
} from '@agent-platform/shared';
import { executeMainTool, type MainToolOptions, type ToolContext } from './tools.js';

export interface MainToolsMcpDeps {
  options: MainToolOptions;
  ctx: ToolContext;
}

const TOOL_DESCRIPTIONS: Record<'memory_search' | 'memory_write' | 'list_bots' | 'dispatch_bot' | 'wait_bots' | 'cancel_bot' | 'request_approval', string> = {
  memory_search:
    "Search the user's long-term facts and active projects. The turn context already contains prefetched memory; use this only for a deeper lookup.",
  memory_write:
    'Create, correct (with id), or delete the user\'s long-term facts and projects. This is the only way to persist long-term memory. Use source="manual" when the user explicitly says to remember something.',
  list_bots:
    'List enabled specialist Bots with their role, capabilities, runtime and limits. Call this before dispatch_bot when the right specialist is not obvious.',
  dispatch_bot:
    'Dispatch one specialist Bot for a focused task and return a runId. Provide the minimal task context and a concrete expectedOutput. Bots are ephemeral, have no long-term memory, cannot request approvals, and cannot talk to each other. You may dispatch several bots in parallel and then aggregate their results yourself. Always use wait_bots to collect results.',
  wait_bots:
    'Wait for Bot runs created by dispatch_bot to reach a terminal state and return their outputs and errors. Use a sensible timeout; do not poll in a tight loop.',
  cancel_bot:
    'Cancel a pending or running Bot run when it is no longer needed.',
  request_approval:
    'Create a high-risk action approval ticket. This does NOT execute the action. Only Main may request approval, and only the Orchestrator executes after the user approves. Use exact tool/args and a human-readable summary.',
};

const TOOL_SCHEMAS = {
  memory_search: memorySearchToolSchema,
  memory_write: memoryWriteSchema,
  list_bots: z.object({}).strict(),
  dispatch_bot: dispatchBotToolSchema,
  wait_bots: waitBotsToolSchema,
  cancel_bot: cancelBotToolSchema,
  request_approval: requestApprovalToolSchema,
} as const;

export function createMainToolsMcpServer(deps: MainToolsMcpDeps): McpServer {
  const server = new McpServer({ name: 'agent-platform-main-tools', version: '0.1.0' });
  let callSeq = 0;
  for (const name of Object.keys(TOOL_SCHEMAS) as (keyof typeof TOOL_SCHEMAS)[]) {
    server.registerTool(
      name,
      {
        description: TOOL_DESCRIPTIONS[name],
        inputSchema: TOOL_SCHEMAS[name],
      },
      async (args: Record<string, unknown>) => {
        callSeq += 1;
        const result = await executeMainTool(
          { id: `dsh_${callSeq}`, name: name as ToolName, args },
          deps.options,
          deps.ctx,
        );
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          isError: result.ok === false,
        };
      },
    );
  }
  return server;
}

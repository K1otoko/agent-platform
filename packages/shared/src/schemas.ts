import { z } from 'zod';
import { actionTypeSchema, riskLevelSchema, isToolName } from './tools.js';

export const factSourceSchema = z.enum(['manual', 'auto', 'import']);
export const projectStatusSchema = z.enum(['active', 'paused', 'archived', 'finished']);
export const channelSchema = z.enum(['web', 'wechat']);
export const messageRoleSchema = z.enum(['user', 'assistant', 'system', 'tool']);
export const workerStatusSchema = z.enum([
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'timeout',
]);
export const approvalStatusSchema = z.enum([
  'queued',
  'pending',
  'approved',
  'rejected',
  'expired',
  'consumed',
]);

export const factTopics = ['preference', 'travel', 'shopping', 'rule', 'risk_policy', 'profile'] as const;
export const factTopicSchema = z.enum(factTopics);

const isoDateString = z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
  message: 'must be an ISO date string',
});

export const createFactSchema = z
  .object({
    userId: z.string().min(1),
    topic: factTopicSchema,
    content: z.string().min(1).max(4000),
    source: factSourceSchema.default('manual'),
    priority: z.number().int().min(1).max(10).default(5),
    validUntil: isoDateString.nullable().optional(),
  })
  .strict();

export const updateFactSchema = z
  .object({
    topic: factTopicSchema.optional(),
    content: z.string().min(1).max(4000).optional(),
    source: factSourceSchema.optional(),
    priority: z.number().int().min(1).max(10).optional(),
    validUntil: isoDateString.nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'empty update' });

export const listFactsQuerySchema = z.object({
  userId: z.string().min(1),
  topic: z.string().optional(),
  q: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const projectPayloadSchema = z
  .object({ constraints: z.array(z.string()).default([]) })
  .catchall(z.unknown());

export const createProjectSchema = z
  .object({
    userId: z.string().min(1),
    title: z.string().min(1).max(200),
    goal: z.string().min(1).max(4000),
    status: projectStatusSchema.default('active'),
    payload: projectPayloadSchema.default({ constraints: [] }),
  })
  .strict();

export const updateProjectSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    goal: z.string().min(1).max(4000).optional(),
    status: projectStatusSchema.optional(),
    payload: projectPayloadSchema.optional(),
    reason: z.string().max(1000).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'empty update' });

export const appendProjectHistorySchema = z
  .object({
    changed: z.record(z.string(), z.unknown()),
    reason: z.string().max(1000).optional(),
  })
  .strict();

export const createConversationSchema = z
  .object({ title: z.string().min(1).max(200).optional(), channel: channelSchema.default('web') })
  .strict();

export const attachmentSchema = z
  .object({ type: z.enum(['image', 'file']), url: z.string().url() })
  .strict();

export const postMessageSchema = z
  .object({
    userId: z.string().min(1).optional(),
    conversationId: z.string().min(1),
    channel: channelSchema.default('web'),
    content: z.string().min(1).max(20000),
    attachments: z.array(attachmentSchema).max(5).optional(),
    target: z.literal('main').optional(),
  })
  .strict();

export const loginSchema = z.object({ userId: z.string().min(1), password: z.string().min(1) }).strict();

export const workerCreateSchema = z
  .object({
    userId: z.string().min(1),
    conversationId: z.string().min(1),
    task: z.string().min(1).max(8000),
    context: z.string().max(20000).optional(),
    model: z.string().min(1).optional(),
    allowedTools: z.array(z.string()).max(20).default([]),
    timeoutMs: z.number().int().min(100).max(1_800_000).optional(),
    parentRunId: z.string().min(1).optional(),
    traceId: z.string().min(1).optional(),
  })
  .strict();
export type WorkerCreateInput = z.infer<typeof workerCreateSchema>;

export const approvalCreateSchema = z
  .object({
    userId: z.string().min(1),
    conversationId: z.string().min(1).optional(),
    actionType: actionTypeSchema,
    tool: z.string().min(1).refine(isToolName, { message: 'unknown tool' }),
    args: z.record(z.string(), z.unknown()),
    summary: z.string().min(1).max(4000),
    targetUrl: z.string().url().optional(),
    screenshotUrl: z.string().url().optional(),
    traceId: z.string().min(1).optional(),
  })
  .strict();

export const approvalDecisionSchema = z
  .object({ decision: z.enum(['approve', 'reject']), by: z.string().min(1).optional() })
  .strict();

export const approvalVerifySchema = z
  .object({ tool: z.string().min(1), args: z.record(z.string(), z.unknown()) })
  .strict();

export const auditQuerySchema = z.object({
  traceId: z.string().min(1),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const mainInvokeSchema = z
  .object({
    userId: z.string().min(1),
    conversationId: z.string().min(1),
    messages: z.array(z.object({ role: z.enum(['user', 'assistant', 'system']), content: z.string() })),
    summary: z.string().optional(),
    memory: z.object({
      facts: z.array(z.record(z.string(), z.unknown())),
      projects: z.array(z.record(z.string(), z.unknown())),
    }),
    traceId: z.string().min(1).optional(),
  })
  .strict();

export const memoryWriteFactSchema = z.object({
  id: z.string().regex(/^\d+$/).optional(),
  topic: factTopicSchema,
  content: z.string().min(1).max(4000),
  source: factSourceSchema.default('auto'),
  priority: z.number().int().min(1).max(10).default(5),
  validUntil: isoDateString.nullable().optional(),
  delete: z.boolean().optional(),
});

export const memoryWriteProjectSchema = z.object({
  id: z.string().regex(/^\d+$/).optional(),
  title: z.string().min(1).max(200),
  goal: z.string().min(1).max(4000),
  status: projectStatusSchema.default('active'),
  payload: projectPayloadSchema.default({ constraints: [] }),
  reason: z.string().max(1000).optional(),
});

export const memoryWriteSchema = z
  .object({
    facts: z.array(memoryWriteFactSchema).max(20).optional(),
    deleteFactIds: z.array(z.string().regex(/^\d+$/)).max(20).optional(),
    project: memoryWriteProjectSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.facts?.length ?? 0) > 0 ||
      (value.deleteFactIds?.length ?? 0) > 0 ||
      value.project !== undefined,
    { message: 'no memory change requested' },
  );

export const createWorkerToolSchema = z
  .object({
    task: z.string().min(1).max(8000),
    context: z.string().max(20000).optional(),
    model: z.string().min(1).optional(),
    allowedTools: z.array(z.string()).max(20).default([]),
    timeoutMs: z.number().int().min(100).max(1_800_000).optional(),
    parentRunId: z.string().optional(),
  })
  .strict();

export const waitWorkersToolSchema = z
  .object({
    workerIds: z.array(z.string().min(1)).min(1).max(6),
    timeoutMs: z.number().int().min(100).max(1_800_000).optional(),
  })
  .strict();

export const requestApprovalToolSchema = z
  .object({
    actionType: actionTypeSchema,
    tool: z.string().min(1),
    args: z.record(z.string(), z.unknown()),
    summary: z.string().min(1).max(4000),
    targetUrl: z.string().url().optional(),
    screenshotUrl: z.string().url().optional(),
  })
  .strict();

// ===== Bot registry / dispatch (V1: DSH + API runtimes) =====
export const botRuntimeSchema = z.enum(['dsh', 'api', 'codex', 'claude-code']);
export type BotRuntime = z.infer<typeof botRuntimeSchema>;

export const botLimitsSchema = z
  .object({
    timeoutMs: z.number().int().min(100).max(1_800_000).optional(),
    maxConcurrent: z.number().int().min(1).max(32).optional(),
  })
  .strict();

export const botDefinitionInputSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/, 'Bot id must be a lowercase slug'),
    name: z.string().min(1).max(80),
    role: z.string().min(1).max(120),
    description: z.string().min(1).max(2000),
    capabilities: z.array(z.string().min(1).max(64)).max(20).default([]),
    runtime: botRuntimeSchema,
    runtimeConfig: z.record(z.string(), z.unknown()).default({}),
    systemPrompt: z.string().max(12000).optional(),
    skillRefs: z.array(z.string().min(1).max(200)).max(20).default([]),
    allowedTools: z.array(z.string().min(1)).max(20).default([]),
    environmentProfile: z.string().max(64).optional(),
    limits: botLimitsSchema.default({}),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().default(true),
  })
  .strict();
export type BotDefinitionInput = z.infer<typeof botDefinitionInputSchema>;

export const botDefinitionUpdateSchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    role: z.string().min(1).max(120).optional(),
    description: z.string().min(1).max(2000).optional(),
    capabilities: z.array(z.string().min(1).max(64)).max(20).optional(),
    runtime: botRuntimeSchema.optional(),
    runtimeConfig: z.record(z.string(), z.unknown()).optional(),
    systemPrompt: z.string().max(12000).nullable().optional(),
    skillRefs: z.array(z.string().min(1).max(200)).max(20).optional(),
    allowedTools: z.array(z.string().min(1)).max(20).optional(),
    environmentProfile: z.string().max(64).nullable().optional(),
    limits: botLimitsSchema.optional(),
    outputSchema: z.record(z.string(), z.unknown()).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'empty bot update' });
export type BotDefinitionUpdateInput = z.infer<typeof botDefinitionUpdateSchema>;

export const dispatchBotToolSchema = z
  .object({
    botId: z.string().min(1),
    task: z.string().min(1).max(8000),
    context: z.string().max(20000).optional(),
    expectedOutput: z.string().max(4000).optional(),
    timeoutMs: z.number().int().min(100).max(1_800_000).optional(),
  })
  .strict();

export const waitBotsToolSchema = z
  .object({
    runIds: z.array(z.string().min(1)).min(1).max(6),
    timeoutMs: z.number().int().min(100).max(1_800_000).optional(),
  })
  .strict();

export const cancelBotToolSchema = z.object({ runId: z.string().min(1) }).strict();

export const memorySearchToolSchema = z
  .object({
    q: z.string().max(1000).optional(),
    topic: z.string().max(64).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const botDispatchSchema = z
  .object({
    userId: z.string().min(1),
    conversationId: z.string().min(1),
    botId: z.string().min(1),
    task: z.string().min(1).max(8000),
    context: z.string().max(20000).optional(),
    expectedOutput: z.string().max(4000).optional(),
    timeoutMs: z.number().int().min(100).max(1_800_000).optional(),
    traceId: z.string().min(1).optional(),
  })
  .strict();
export type BotDispatchInput = z.infer<typeof botDispatchSchema>;

export const providerConfigSchema = z.object({
  provider: z.enum(['mock', 'openai', 'anthropic', 'deepseek', 'openai-compatible']),
  model: z.string().min(1),
  apiKey: z.string().optional(),
  baseUrl: z.string().optional(),
});

export const usageSchema = z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() });
export const riskLevelExport = riskLevelSchema;

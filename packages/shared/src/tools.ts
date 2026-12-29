import { z } from 'zod';

export const riskLevelSchema = z.enum(['low', 'medium', 'high']);
export type RiskLevel = z.infer<typeof riskLevelSchema>;

const pageIdSchema = z.string().min(1).optional();

export const browserOpenSchema = z.object({ url: z.string().url() }).strict();
export const browserSnapshotSchema = z
  .object({ format: z.enum(['png', 'text']), pageId: pageIdSchema })
  .strict();
export const browserClickSchema = z
  .object({
    pageId: pageIdSchema,
    selector: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
  })
  .strict()
  .refine((value) => value.selector !== undefined || value.description !== undefined, {
    message: 'selector or description is required',
  });
export const browserFillSchema = z
  .object({ pageId: pageIdSchema, selector: z.string().min(1), value: z.string() })
  .strict();
export const browserSubmitSchema = z
  .object({ pageId: pageIdSchema, selector: z.string().min(1), confirm: z.literal(true) })
  .strict();
export const browserScrollSchema = z
  .object({
    pageId: pageIdSchema,
    direction: z.enum(['up', 'down']),
    pages: z.number().min(0.1).max(10).optional(),
  })
  .strict();
export const browserCloseSchema = z.object({ pageId: pageIdSchema }).strict();

export const fileReadSchema = z.object({ path: z.string().min(1) }).strict();
export const fileWriteSchema = z
  .object({ path: z.string().min(1), content: z.string().max(2_000_000) })
  .strict();
export const fileDeleteSchema = z.object({ path: z.string().min(1) }).strict();
export const shellExecSchema = z
  .object({
    cmd: z.string().min(1),
    args: z.array(z.string()).optional(),
    cwd: z.string().min(1).optional(),
  })
  .strict();

function defineTool<TSchema extends z.ZodType>(
  name: string,
  riskLevel: RiskLevel,
  description: string,
  inputSchema: TSchema,
) {
  return { name, riskLevel, description, inputSchema };
}

export const TOOL_DEFINITIONS = {
  browser_open: defineTool(
    'browser_open',
    'low',
    'Open an http(s) URL in the shared browser and return a pageId.',
    browserOpenSchema,
  ),
  browser_snapshot: defineTool(
    'browser_snapshot',
    'low',
    'Read the current page as text or save a PNG screenshot.',
    browserSnapshotSchema,
  ),
  browser_click: defineTool(
    'browser_click',
    'high',
    'Click an element by CSS selector or visible text. High risk because a click can publish/submit/delete.',
    browserClickSchema,
  ),
  browser_fill: defineTool(
    'browser_fill',
    'high',
    'Fill an input by CSS selector. High risk because front-end handlers may submit or trigger side effects.',
    browserFillSchema,
  ),
  browser_submit: defineTool(
    'browser_submit',
    'high',
    'Submit a form or activate a submit control. Requires explicit approval token.',
    browserSubmitSchema,
  ),
  browser_scroll: defineTool(
    'browser_scroll',
    'low',
    'Scroll the active page up or down by a number of viewport pages.',
    browserScrollSchema,
  ),
  browser_close: defineTool('browser_close', 'low', 'Close a page opened by this task.', browserCloseSchema),
  file_read: defineTool('file_read', 'low', 'Read a UTF-8 text file inside WORK_DIR.', fileReadSchema),
  file_write: defineTool(
    'file_write',
    'medium',
    'Write a UTF-8 text file inside WORK_DIR (sandbox mutation).',
    fileWriteSchema,
  ),
  file_delete: defineTool(
    'file_delete',
    'high',
    'Delete a file or directory inside WORK_DIR. Requires explicit approval token.',
    fileDeleteSchema,
  ),
  shell_exec: defineTool(
    'shell_exec',
    'high',
    'Run an allow-listed executable inside WORK_DIR without a shell. Requires explicit approval token.',
    shellExecSchema,
  ),
} as const;

export type ToolName = keyof typeof TOOL_DEFINITIONS;

export function isToolName(value: string): value is ToolName {
  return Object.hasOwn(TOOL_DEFINITIONS, value);
}

export function getToolDefinition(name: string) {
  if (!isToolName(name)) throw new Error(`Unknown tool: ${name}`);
  return TOOL_DEFINITIONS[name];
}

export function toolRisk(name: string): RiskLevel {
  return isToolName(name) ? TOOL_DEFINITIONS[name].riskLevel : 'high';
}

export function isWorkerCallableTool(name: string): boolean {
  return isToolName(name) && TOOL_DEFINITIONS[name].riskLevel !== 'high';
}

export function isHighRiskTool(name: string): boolean {
  return toolRisk(name) === 'high';
}

export const ACTION_TYPES = [
  'web.submit',
  'web.publish',
  'web.comment',
  'web.purchase',
  'web.delete',
  'web.click',
  'web.fill',
  'file.delete',
  'shell.exec',
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];
export const actionTypeSchema = z.enum(ACTION_TYPES);

export const ACTION_TOOL_MAP: Record<ActionType, ToolName[]> = {
  'web.submit': ['browser_submit'],
  'web.publish': ['browser_click'],
  'web.comment': ['browser_click'],
  'web.purchase': ['browser_click'],
  'web.delete': ['browser_click'],
  'web.click': ['browser_click'],
  'web.fill': ['browser_fill'],
  'file.delete': ['file_delete'],
  'shell.exec': ['shell_exec'],
};

export function isActionAllowedForTool(actionType: ActionType, tool: ToolName): boolean {
  return ACTION_TOOL_MAP[actionType].includes(tool);
}

export function toolCatalogForPrompt(): { name: string; riskLevel: RiskLevel; description: string }[] {
  return Object.values(TOOL_DEFINITIONS).map((tool) => ({
    name: tool.name,
    riskLevel: tool.riskLevel,
    description: tool.description,
  }));
}

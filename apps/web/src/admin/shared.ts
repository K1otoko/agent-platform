export type AdminView = 'overview' | 'approvals' | 'memory' | 'audit' | 'bots' | 'settings';

export const VIEW_LABEL: Record<AdminView, string> = {
  overview: '概览',
  approvals: '审批',
  memory: '记忆',
  audit: '审计',
  bots: 'Bot 编队',
  settings: '策略与运行时',
};

export const VALID_VIEWS: AdminView[] = ['overview', 'approvals', 'memory', 'audit', 'bots', 'settings'];

export const HEALTH_LABEL: Record<string, string> = {
  ok: '正常',
  error: '异常',
  not_configured: '未配置',
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败';
}

export function isAdminView(value: string): value is AdminView {
  return (VALID_VIEWS as string[]).includes(value);
}

export function compactValue(value: unknown, length = 160): string {
  if (value === null || value === undefined) return '—';
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const BOT_TOOL_OPTIONS = ['browser_open', 'browser_snapshot', 'browser_scroll', 'browser_close', 'file_read', 'file_write'];

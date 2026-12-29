import type { Approval, AuditEntry, Fact, Project } from '../api';

export const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
export const modKey = (key: string): string => (isMac ? `⌘${key}` : `Ctrl ${key}`);

export const topicOptions = [
  { value: 'preference', label: '偏好', en: 'preference' },
  { value: 'travel', label: '旅行', en: 'travel' },
  { value: 'shopping', label: '购物', en: 'shopping' },
  { value: 'rule', label: '规则', en: 'rule' },
  { value: 'risk_policy', label: '风险策略', en: 'risk_policy' },
  { value: 'profile', label: '档案', en: 'profile' },
] as const;

export const topicLabel = (topic: string): string => topicOptions.find((item) => item.value === topic)?.label ?? topic;
export const topicClass = (topic: string): string => `topic-${topic}`;

export const approvalStatusLabel: Record<string, string> = {
  queued: '排队中',
  pending: '待确认',
  approved: '已批准',
  rejected: '已拒绝',
  expired: '已过期',
  consumed: '已执行',
};

export const approvalStatusBadge: Record<string, string> = {
  queued: 'badge-neutral',
  pending: 'badge-amber',
  approved: 'badge-dsh',
  rejected: 'badge-red',
  expired: 'badge-neutral',
  consumed: 'badge-green',
};

export const riskLabel: Record<string, string> = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
};

export const projectStatusLabel: Record<string, string> = {
  active: '进行中',
  paused: '已暂停',
  archived: '已归档',
  finished: '已完成',
};

export const runtimeLabel: Record<string, string> = {
  dsh: 'DSH',
  api: 'API',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

export const workerStatusLabel: Record<string, string> = {
  pending: '排队中',
  running: '运行中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
  timeout: '超时',
};

export function formatDateTime(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatFullDateTime(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function formatTime(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function formatClock(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function dayLabel(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const label = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return sameDay ? `今天 · ${label}` : label;
}

export function relativeTime(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return '—';
  const diff = Date.now() - time;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return formatDateTime(value);
}

export function formatExpiry(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return '—';
  const diff = time - Date.now();
  if (diff <= 0) return '已过期';
  if (diff < 3_600_000) return `剩余 ${Math.max(1, Math.ceil(diff / 60_000))} 分钟`;
  if (diff < 86_400_000) return `剩余 ${Math.ceil(diff / 3_600_000)} 小时`;
  return `至 ${formatDateTime(value)}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

export function shortId(value: string, length = 10): string {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

export function pretty(value: unknown): string {
  try {
    return JSON.stringify(value ?? null, null, 2) ?? 'null';
  } catch {
    return String(value);
  }
}

export function messageTraceId(meta: unknown): string | null {
  if (typeof meta === 'object' && meta !== null && 'traceId' in meta) {
    const value = (meta as { traceId?: unknown }).traceId;
    return typeof value === 'string' && value !== '' ? value : null;
  }
  return null;
}

export function messageUsage(meta: unknown): { input: number; output: number } | null {
  if (typeof meta === 'object' && meta !== null && 'usage' in meta) {
    const usage = (meta as { usage?: unknown }).usage;
    if (typeof usage === 'object' && usage !== null) {
      const input = (usage as { input?: unknown }).input;
      const output = (usage as { output?: unknown }).output;
      return {
        input: typeof input === 'number' ? input : 0,
        output: typeof output === 'number' ? output : 0,
      };
    }
  }
  return null;
}

export const auditCategory = (action: string): 'memory' | 'bot' | 'approval' | 'system' => {
  if (action.startsWith('memory.')) return 'memory';
  if (action.startsWith('approval.')) return 'approval';
  if (action.startsWith('bot.') || action.startsWith('worker.') || action.startsWith('dsh.')) return 'bot';
  return 'system';
};

export const auditCategoryLabel: Record<string, string> = {
  all: '全部',
  memory: '记忆',
  bot: 'Bot',
  approval: '审批',
  system: '系统',
};

export function auditFailed(entry: AuditEntry): boolean {
  const result = entry.result;
  if (typeof result === 'object' && result !== null) {
    if ('error' in result && result.error !== null && result.error !== undefined) return true;
    if ('ok' in result && (result as { ok?: unknown }).ok === false) return true;
    const errorCode = (result as { errorCode?: unknown }).errorCode;
    if (typeof errorCode === 'string' ? errorCode.trim() !== '' : errorCode !== null && errorCode !== undefined) return true;
  }
  const payload = entry.payload;
  if (entry.action === 'worker.transition' && typeof payload === 'object' && payload !== null) {
    const to = (payload as { to?: unknown }).to;
    if (to === 'failed' || to === 'timeout') return true;
  }
  return false;
}

export function auditSummaryLabel(entry: AuditEntry): string {
  const target = entry.target ?? '';
  const resultText = auditFailed(entry)
    ? '执行失败'
    : entry.result === null || entry.result === undefined
      ? ''
      : '已记录';
  return [target, resultText].filter((part) => part !== '').join(' · ') || '—';
}

export function factSourceLabel(source: Fact['source'] | string): string {
  if (source === 'manual') return '手动记住';
  if (source === 'auto') return '自动整理';
  if (source === 'import') return '导入';
  return source;
}

export function projectProgress(project: Project): number | null {
  const payload = project.payload;
  if (typeof payload === 'object' && payload !== null) {
    const progress = (payload as { progress?: unknown }).progress;
    if (typeof progress === 'number' && Number.isFinite(progress)) {
      return Math.max(0, Math.min(100, Math.round(progress)));
    }
  }
  return null;
}

export function approvalMatchesConversation(approval: Approval, conversationId: string): boolean {
  return approval.conversationId === conversationId;
}

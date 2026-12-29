import { useMemo, useState, type ReactElement } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api';
import {
  auditCategory,
  auditCategoryLabel,
  auditFailed,
  auditSummaryLabel,
  formatDateTime,
  formatDuration,
  formatTime,
  pretty,
  relativeTime,
} from '../lib/format';
import { copyToClipboard } from '../lib/clipboard';
import { EmptyHint, InlineError, PageLoading, Segmented } from '../ui/controls';
import { Icon } from '../ui/icons';
import { Overlay } from '../ui/Overlay';
import { useToast } from '../ui/Toast';
import { downloadJson, errorText } from './shared';

type AuditFilter = 'all' | 'memory' | 'bot' | 'approval' | 'system';

const auditFilterOptions: ReadonlyArray<{ value: AuditFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'memory', label: '记忆' },
  { value: 'bot', label: 'Bot' },
  { value: 'approval', label: '审批' },
  { value: 'system', label: '系统' },
];

function actorKind(actor: string): 'main' | 'bot' | 'system' {
  const value = actor.toLowerCase();
  if (value.includes('main')) return 'main';
  if (value.includes('bot') || value.includes('worker') || value.includes('dsh')) return 'bot';
  return 'system';
}

function actorIcon(actor: string): string {
  const kind = actorKind(actor);
  if (kind === 'main') return 'sparkle';
  if (kind === 'bot') return 'globe';
  return 'activity';
}

export function AuditPage(): ReactElement {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [filter, setFilter] = useState<AuditFilter>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const auditQuery = useQuery({ queryKey: ['audit-list', { limit: 200 }], queryFn: () => api.listAudit({ limit: 200 }), refetchInterval: 10000 });
  const entries = useMemo(() => auditQuery.data ?? [], [auditQuery.data]);
  const selected = entries.find((entry) => entry.id === selectedId);
  const traceId = selected?.traceId ?? null;
  const traceQuery = useQuery({
    queryKey: ['audit-trace', traceId],
    queryFn: () => api.fetchAudit(traceId ?? ''),
    enabled: traceId !== null && selectedId !== null,
  });

  const startOfToday = useMemo(() => {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    return now.getTime();
  }, []);

  const stats = useMemo(() => {
    let today = 0;
    let toolCalls = 0;
    let approvals = 0;
    let errors = 0;
    for (const entry of entries) {
      if (new Date(entry.createdAt).getTime() >= startOfToday) today += 1;
      if (entry.action === 'mcp.tool' || entry.action.endsWith('.tool')) toolCalls += 1;
      if (auditCategory(entry.action) === 'approval') approvals += 1;
      if (auditFailed(entry)) errors += 1;
    }
    return { today, toolCalls, approvals, errors };
  }, [entries, startOfToday]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter !== 'all' && auditCategory(entry.action) !== filter) return false;
      if (query === '') return true;
      const haystack = `${entry.action} ${entry.actor} ${entry.target ?? ''} ${entry.traceId ?? ''} ${JSON.stringify(entry.result ?? '')} ${JSON.stringify(entry.payload ?? '')}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [entries, filter, search]);

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['audit-list'] });
    await queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    showToast('审计记录已刷新', 'refresh');
  };

  const copyTrace = async (value: string): Promise<void> => {
    const ok = await copyToClipboard(value);
    showToast(ok ? '已复制 Trace ID' : '复制失败，请手动选择', ok ? 'copy' : 'info');
  };

  const traceLogs = useMemo(() => traceQuery.data ?? [], [traceQuery.data]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Trace</div>
          <h1 className="page-title">审计</h1>
          <p className="page-sub">每一次记忆写入、专家运行、工具调用与审批决定，都有迹可循。记录按时间倒序排列，可展开查看完整载荷与同一 Trace 的关联事件。</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-glass" type="button" onClick={() => void refresh()}>
            <Icon name="refresh" />刷新
          </button>
          <button
            className="btn btn-glass"
            type="button"
            onClick={() => {
              downloadJson(`audit-export-${new Date().toISOString().slice(0, 10)}.json`, filtered);
              showToast(`已导出 ${filtered.length} 条审计记录`, 'download');
            }}
          >
            <Icon name="download" />导出审计
          </button>
        </div>
      </header>

      <div className="audit-summary">
        <span className="summary-chip">当前列表 <strong>{entries.length}</strong></span>
        <span className="summary-chip">今日事件 <strong>{stats.today}</strong></span>
        <span className="summary-chip">工具调用 <strong>{stats.toolCalls}</strong></span>
        <span className="summary-chip">审批 <strong>{stats.approvals}</strong></span>
        <span className="summary-chip">异常 <strong>{stats.errors}</strong></span>
      </div>

      <div className="toolbar">
        <Segmented<AuditFilter> value={filter} options={auditFilterOptions} onChange={setFilter} ariaLabel="按类型筛选" />
        <label className="search-field audit-toolbar-search" style={{ maxWidth: 300 }}>
          <Icon name="search" />
          <input type="search" placeholder="搜索动作、执行者、Trace 或载荷…" aria-label="搜索审计记录" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      </div>

      {auditQuery.isError && <InlineError message={`读取审计记录失败：${errorText(auditQuery.error)}`} />}
      {auditQuery.isLoading && entries.length === 0 ? (
        <PageLoading label="正在读取审计记录…" />
      ) : (
        <div className="audit-card">
          <div className="audit-head">
            <span>时间</span><span>执行者</span><span>动作 / 摘要</span><span>目标</span><span>状态</span><span />
          </div>
          {!auditQuery.isLoading && !auditQuery.isError && filtered.length === 0 && (
            <div className="audit-empty">
              <EmptyHint icon="activity" title={entries.length === 0 ? '还没有审计记录' : '没有符合条件的记录'}>
                {entries.length === 0 ? '对话、记忆、Bot 与审批操作都会在这里留下记录。' : '试试更换筛选类型或搜索关键词。'}
              </EmptyHint>
            </div>
          )}
          {filtered.map((entry) => {
            const failed = auditFailed(entry);
            const kind = actorKind(entry.actor);
            return (
              <button className="audit-row" type="button" key={entry.id} data-audit-id={entry.id} onClick={() => setSelectedId(entry.id)}>
                <span className="audit-time">{formatTime(entry.createdAt)}</span>
                <span className="audit-actor">
                  <span className={`actor-dot ${kind}`}><Icon name={actorIcon(entry.actor)} /></span>
                  <span>{entry.actor}</span>
                </span>
                <span className="audit-main">
                  <span className="audit-action">{entry.action}</span>
                  <span className="audit-summary-text">{auditSummaryLabel(entry)}</span>
                </span>
                <span className="audit-target">{entry.target ?? '—'}</span>
                <span className={`audit-status${failed ? ' rejected' : ''}`}>
                  <span className={`status-dot${failed ? ' red' : ''}`} />{failed ? '失败' : '成功'}
                </span>
                <Icon name="chevron-right" className="icon-sm chev" />
              </button>
            );
          })}
        </div>
      )}

      {selected !== undefined && (
        <Overlay open onClose={() => setSelectedId(null)} variant="sheet" panelClass="sheet" labelledBy="audit-sheet-title">
          <div className="sheet-head">
            <div className="sheet-head-text">
              <div className="sheet-eyebrow">Trace</div>
              <div className="sheet-title" id="audit-sheet-title">{selected.action}</div>
            </div>
            <button className="sheet-close" type="button" onClick={() => setSelectedId(null)} aria-label="关闭"><Icon name="x" /></button>
          </div>
          <div className="sheet-body">
            <div className="sheet-card">
              <div className="approval-head" style={{ marginBottom: 8 }}>
                <span className="approval-shield" style={{ background: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--accent-line)' }}><Icon name="activity" /></span>
                <div className="approval-head-text">
                  <div className="approval-kicker">{selected.action}</div>
                  <div className="approval-meta-top">{formatDateTime(selected.createdAt)} · {selected.actor}</div>
                </div>
                <span className={`badge ${auditFailed(selected) ? 'badge-red' : 'badge-green'}`}>{auditFailed(selected) ? '失败' : '成功'}</span>
              </div>
              <div style={{ fontSize: 11.5, lineHeight: 1.65, color: 'var(--text-2)' }}>{auditSummaryLabel(selected)}</div>
            </div>
            <div>
              <div className="sheet-section-label">事件信息</div>
              <div className="sheet-card">
                <div className="sheet-row"><span className="k">动作</span><span className="v mono">{selected.action}</span></div>
                <div className="sheet-row"><span className="k">执行者</span><span className="v">{selected.actor}</span></div>
                <div className="sheet-row"><span className="k">目标</span><span className="v mono">{selected.target ?? '—'}</span></div>
                <div className="sheet-row"><span className="k">耗时</span><span className="v">{formatDuration(selected.durationMs)}</span></div>
                <div className="sheet-row"><span className="k">记录时间</span><span className="v">{formatDateTime(selected.createdAt)}</span></div>
                <div className="sheet-row"><span className="k">Trace</span><span className="v mono">{selected.traceId ?? '—'}</span></div>
              </div>
            </div>
            {selected.payload !== null && selected.payload !== undefined && (
              <div>
                <div className="sheet-section-label">Payload</div>
                <div className="code-block audit-detail-code">{pretty(selected.payload)}</div>
              </div>
            )}
            {selected.result !== null && selected.result !== undefined && (
              <div>
                <div className="sheet-section-label">Result</div>
                <div className="code-block audit-detail-code">{pretty(selected.result)}</div>
              </div>
            )}
            {selected.traceId !== null && (
              <div>
                <div className="sheet-section-label">同一 Trace · {traceLogs.length} 条</div>
                <div className="sheet-card">
                  {traceQuery.isLoading && <div className="ctx-empty">正在读取关联事件…</div>}
                  {traceQuery.isError && <div className="ctx-empty">读取关联事件失败：{errorText(traceQuery.error)}</div>}
                  {!traceQuery.isLoading && !traceQuery.isError && traceLogs.length === 0 && <div className="ctx-empty">没有其他关联事件。</div>}
                  {traceLogs.map((entry) => (
                    <div className="audit-timeline-entry" key={entry.id}>
                      <span className="actor-dot system"><Icon name="activity" /></span>
                      <div className="activity-main">
                        <div className="activity-title">{entry.action} <span className={`badge ${auditFailed(entry) ? 'badge-red' : 'badge-green'}`}>{auditFailed(entry) ? '失败' : '成功'}</span></div>
                        <div className="activity-sub">{entry.actor}{entry.target ? ` · ${entry.target}` : ''}</div>
                      </div>
                      <span className="ctx-event-time">{formatTime(entry.createdAt)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div>
              <div className="sheet-section-label">Trace</div>
              <div className="sheet-trace">
                <Icon name="activity" /><span>{selected.traceId ?? '无 Trace ID'}</span>
                {selected.traceId !== null && (
                  <button className="copy-btn" type="button" onClick={() => void copyTrace(selected.traceId ?? '')}><Icon name="copy" />复制</button>
                )}
              </div>
            </div>
            <div className="sheet-actions">
              <button className="btn btn-glass btn-sm" type="button" onClick={() => selected.traceId !== null && void copyTrace(selected.traceId)} disabled={selected.traceId === null}>
                <Icon name="copy" />复制 Trace ID
              </button>
            </div>
            <p className="ctx-sheet-note">审计记录只读。Bot 结果、工具调用与审批决定最终都汇总到 Main 与平台审计；审计只保留事实，不提供修改入口。</p>
          </div>
        </Overlay>
      )}
    </div>
  );
}

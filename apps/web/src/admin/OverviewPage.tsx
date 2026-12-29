import type { ReactElement } from 'react';
import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api';
import {
  approvalStatusBadge,
  approvalStatusLabel,
  auditFailed,
  formatDateTime,
  formatExpiry,
  relativeTime,
  riskLabel,
  runtimeLabel,
} from '../lib/format';
import { EmptyHint, InlineError, PageLoading } from '../ui/controls';
import { Icon } from '../ui/icons';
import { useToast } from '../ui/Toast';
import { HEALTH_LABEL, type AdminView } from './shared';

interface OverviewPageProps {
  onOpenApprovals: (approvalId: string) => void;
  onNavigate: (view: AdminView) => void;
}

function healthDot(value: string): string {
  if (value === 'ok') return '';
  if (value === 'not_configured') return 'amber';
  return 'red';
}

export function OverviewPage({ onOpenApprovals, onNavigate }: OverviewPageProps): ReactElement {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const overviewQuery = useQuery({ queryKey: ['admin-overview'], queryFn: api.getAdminOverview, refetchInterval: 15000 });
  const approvalsQuery = useQuery({ queryKey: ['approvals'], queryFn: api.listApprovals, refetchInterval: 8000 });
  const auditQuery = useQuery({ queryKey: ['audit-list', { limit: 5 }], queryFn: () => api.listAudit({ limit: 5 }), refetchInterval: 15000 });
  const botsQuery = useQuery({ queryKey: ['admin-bots'], queryFn: api.listAdminBots, refetchInterval: 20000 });

  const overview = overviewQuery.data;
  const waiting = useMemo(
    () => (approvalsQuery.data ?? []).filter((approval) => approval.status === 'pending' || approval.status === 'queued').sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    [approvalsQuery.data],
  );
  const recentAudit = auditQuery.data ?? [];
  const bots = botsQuery.data ?? [];
  const counts = overview?.counts;
  const runtime = overview?.runtime;
  const health = overview?.health;
  const today = new Date();
  const dateLabel = `Today · ${today.getMonth() + 1} 月 ${today.getDate()} 日`;

  const refresh = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-list'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-bots'] }),
    ]);
    showToast('状态已刷新', 'refresh');
  };

  if (overviewQuery.isLoading && overview === undefined) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <div className="eyebrow">{dateLabel}</div>
            <h1 className="page-title">运营概览</h1>
            <p className="page-sub">今天平台运行正常。</p>
          </div>
        </header>
        <PageLoading label="正在读取平台状态…" />
      </div>
    );
  }

  const mainLabel = runtime?.mainRuntime === 'dsh' ? 'DSH Main' : runtime?.mainRuntime === 'api' ? 'API Main' : 'Main Agent';
  const mainHealthy = health?.mainAgent === 'ok';
  const healthRows = [
    { icon: 'activity', label: mainLabel, code: runtime?.mainRuntime && runtime.mainRuntime !== 'unknown' ? runtime.mainRuntime : undefined, value: health?.mainAgent === 'ok' ? '在线' : (health === undefined ? '检查中' : '异常'), dot: health === undefined ? 'gray' : healthDot(health.mainAgent) },
    { icon: 'book', label: 'Memory Service', value: health?.memoryService === 'ok' ? '正常' : (health === undefined ? '检查中' : '异常'), dot: health === undefined ? 'gray' : healthDot(health.memoryService) },
    { icon: 'layers', label: 'Redis', value: health?.redis === undefined ? '检查中' : (HEALTH_LABEL[health.redis] ?? health.redis), dot: health === undefined ? 'gray' : healthDot(health.redis) },
    { icon: 'terminal', label: '执行机 MCP', value: health?.mcp === undefined ? '检查中' : (HEALTH_LABEL[health.mcp] ?? health.mcp), dot: health === undefined ? 'gray' : healthDot(health.mcp) },
    { icon: 'server', label: 'PostgreSQL', value: health?.db === 'ok' ? '正常' : (health === undefined ? '检查中' : '异常'), dot: health === undefined ? 'gray' : healthDot(health.db) },
  ];

  return (
    <div className="page overview-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">{dateLabel}</div>
          <h1 className="page-title">运营概览</h1>
          <p className="page-sub">这里集中呈现平台运行状态、待处理审批与近期动态，便于核对、治理与追溯。</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-glass" type="button" onClick={() => void refresh()} data-overview-refresh>
            <Icon name="refresh" />刷新状态
          </button>
        </div>
      </header>

      {overviewQuery.isError && <InlineError message={`读取平台概览失败：${overviewQuery.error instanceof Error ? overviewQuery.error.message : '未知错误'}`} />}

      <div className="ov-stats">
        <div className="ov-stat">
          <div className="ov-stat-top"><span>待确认工单</span><span className="ov-stat-icon amber"><Icon name="shield" /></span></div>
          <div className="ov-stat-value">{counts === undefined ? '—' : (counts.approvalsPending + counts.approvalsQueued)}<small>个</small></div>
          <div className="ov-stat-foot">
            {counts === undefined ? '正在统计' : ((counts.approvalsPending + counts.approvalsQueued) === 0 ? <><span className="ok">已清空</span> · 状态已同步</> : <><span className="up">等待决定</span> · {counts.approvalsQueued > 0 ? `${counts.approvalsQueued} 个排队` : '需你确认'}</>)}
          </div>
        </div>
        <div className="ov-stat">
          <div className="ov-stat-top"><span>今日会话</span><span className="ov-stat-icon blue"><Icon name="chat" /></span></div>
          <div className="ov-stat-value">{counts?.conversationsToday ?? '—'}<small>个</small></div>
          <div className="ov-stat-foot"><span className="ok">{counts?.messagesToday ?? '—'} 条消息</span> · 累计 {counts?.conversations ?? '—'} 个会话</div>
        </div>
        <div className="ov-stat">
          <div className="ov-stat-top"><span>专家运行</span><span className="ov-stat-icon violet"><Icon name="bots" /></span></div>
          <div className="ov-stat-value">{counts?.runsToday ?? '—'}<small>次</small></div>
          <div className="ov-stat-foot">
            {counts === undefined ? '正在统计' : <><span className="ok">{counts.runsSucceededToday} 成功</span> · {counts.runsFailedToday} 失败{counts.runsRunning > 0 ? ` · ${counts.runsRunning} 运行中` : ''}</>}
          </div>
        </div>
        <div className="ov-stat">
          <div className="ov-stat-top"><span>长期记忆</span><span className="ov-stat-icon green"><Icon name="sparkle" /></span></div>
          <div className="ov-stat-value">{counts?.facts ?? '—'}<small>条</small></div>
          <div className="ov-stat-foot"><span className="ok">{counts?.projectsActive ?? '—'} 个活跃项目</span> · 仅 Main 可写</div>
        </div>
      </div>

      <div className="ov-grid">
        <section className="admin-panel">
          <div className="panel-head">
            <div className="panel-title">
              <Icon name="shield" />等待你的决定
              {waiting.length > 0 && <span className="badge badge-amber">{waiting.length}</span>}
            </div>
            <button className="panel-link" type="button" onClick={() => onNavigate('approvals')}>审批中心 <Icon name="arrow-right" /></button>
          </div>
          <div className="panel-body">
            {approvalsQuery.isLoading && waiting.length === 0 && <PageLoading label="正在读取审批…" />}
            {approvalsQuery.isError && <InlineError message="读取审批失败，请稍后重试。" />}
            {!approvalsQuery.isLoading && !approvalsQuery.isError && waiting.length === 0 && (
              <div className="ov-pending-empty">
                <span className="check-mark"><Icon name="check" /></span>
                <div><strong>没有等待决定的工单</strong><span>平台运行平稳。新的高风险动作会先出现在审批中心里。</span></div>
              </div>
            )}
            {waiting.length > 0 && (
              <div className="ov-pending">
                {waiting.slice(0, 2).map((approval) => (
                  <div className="ov-pending-card" key={approval.approvalId}>
                    <div className="ov-pending-top">
                      <span className="approval-shield"><Icon name="shield" /></span>
                      <div className="ov-pending-kicker">
                        {approval.status === 'queued' ? '审批排队中' : '需要你的确认'}<span className="dot" />{riskLabel[approval.riskLevel] ?? approval.riskLevel}
                      </div>
                      <span className={`badge ${approvalStatusBadge[approval.status] ?? 'badge-neutral'}`}>{approvalStatusLabel[approval.status] ?? approval.status}</span>
                    </div>
                    <div className="ov-pending-title">{approval.summary}</div>
                    <div className="ov-pending-desc">动作 {approval.actionType} · 工具 {approval.tool}{approval.targetUrl ? ` · ${approval.targetUrl}` : ''}</div>
                    <div className="ov-pending-meta">
                      <span className="tool-chip">{approval.tool}</span>
                      <span className="tool-chip">{formatExpiry(approval.expiresAt)}</span>
                      <span className="tool-chip">{relativeTime(approval.createdAt)}</span>
                    </div>
                    <div className="ov-pending-actions">
                      <button className="btn btn-primary btn-sm" type="button" onClick={() => onOpenApprovals(approval.approvalId)}>
                        查看工单 <Icon name="arrow-right" className="icon-sm" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="admin-panel">
          <div className="panel-head">
            <div className="panel-title"><Icon name="server" />系统状态</div>
            <span className="panel-link" style={{ pointerEvents: 'none' }}>{runtime === undefined ? '检查中' : `Queue ${runtime.queueDriver}`}</span>
          </div>
          <div className="panel-body">
            <div className="health-list">
              {healthRows.map((row) => (
                <div className="health-row" key={row.label}>
                  <span className="k"><Icon name={row.icon} />{row.label}</span>
                  <span className="v">
                    <span className={`status-dot${row.dot === '' ? '' : ` ${row.dot}`}`} />{row.value}
                    {row.code !== undefined && <span className="mono">· {row.code}</span>}
                  </span>
                </div>
              ))}
            </div>
            <div className="health-foot">
              <Icon name="clock" className="icon-sm" />
              <span>{overview === undefined ? '正在检查服务…' : `最近检查 ${formatDateTime(overview.generatedAt)}${mainHealthy && health?.db === 'ok' ? ' · 核心服务健康' : ' · 请查看异常项'}`}</span>
            </div>
          </div>
        </section>
      </div>

      <div className="ov-grid ov-grid-lower">
        <section className="admin-panel">
          <div className="panel-head">
            <div className="panel-title"><Icon name="activity" />最近活动</div>
            <button className="panel-link" type="button" onClick={() => onNavigate('audit')}>全部审计 <Icon name="arrow-right" /></button>
          </div>
          <div className="panel-body">
            {auditQuery.isLoading && recentAudit.length === 0 && <PageLoading label="正在读取最近活动…" />}
            {auditQuery.isError && <InlineError message="读取最近活动失败。" />}
            {!auditQuery.isLoading && !auditQuery.isError && recentAudit.length === 0 && (
              <EmptyHint icon="activity" title="还没有审计记录">系统开始处理对话、记忆、Bot 或审批后，记录会出现在这里。</EmptyHint>
            )}
            {recentAudit.length > 0 && (
              <div className="activity-feed">
                {recentAudit.map((entry) => {
                  const failed = auditFailed(entry);
                  return (
                    <div className="feed-row" key={entry.id} style={{ cursor: 'pointer' }} role="button" tabIndex={0} onClick={() => onNavigate('audit')} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onNavigate('audit'); } }}>
                      <span className="feed-time">{new Date(entry.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</span>
                      <span className="actor-dot main"><Icon name="sparkle" /></span>
                      <span className="feed-main">
                        <span className="feed-action">{entry.action}</span>
                        <span className="feed-summary">{entry.actor}{entry.target ? ` · ${entry.target}` : ''}</span>
                      </span>
                      <span className={`badge ${failed ? 'badge-red' : 'badge-green'}`}>{failed ? '失败' : '成功'}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <section className="admin-panel">
          <div className="panel-head">
            <div className="panel-title"><Icon name="bots" />Bot 编队</div>
            <button className="panel-link" type="button" onClick={() => onNavigate('bots')}>管理 Bot <Icon name="arrow-right" /></button>
          </div>
          <div className="panel-body">
            {botsQuery.isLoading && bots.length === 0 && <PageLoading label="正在读取 Bot…" />}
            {botsQuery.isError && <InlineError message="读取 Bot 列表失败。" />}
            {!botsQuery.isLoading && !botsQuery.isError && bots.length === 0 && (
              <EmptyHint icon="bots" title="还没有注册 Bot">在 Bot 编队中创建第一个专家 Bot。</EmptyHint>
            )}
            {bots.length > 0 && (
              <>
                <div className="bot-mini-list">
                  {bots.slice(0, 3).map((bot) => (
                    <div className="bot-mini" key={bot.id}>
                      <div className={`bot-avatar ${bot.runtime === 'dsh' ? 'bot-dsh' : 'bot-api'}`}><Icon name={bot.runtime === 'dsh' ? 'globe' : 'activity'} /></div>
                      <div className="bot-mini-main">
                        <span className="bot-mini-name">{bot.name} <span className={`badge ${bot.runtime === 'dsh' ? 'badge-dsh' : 'badge-api'}`}>{runtimeLabel[bot.runtime] ?? bot.runtime}</span></span>
                        <span className="bot-mini-sub">{bot.role}</span>
                      </div>
                      <span className={`badge ${bot.enabled ? 'badge-green' : 'badge-neutral'}`}>{bot.enabled ? '在线' : '已停用'}</span>
                    </div>
                  ))}
                </div>
                <div className="health-foot">
                  <Icon name="activity" className="icon-sm" />
                  <span>{counts?.botsEnabled ?? bots.filter((bot) => bot.enabled).length} / {counts?.bots ?? bots.length} 位在线 · 最近运行 {counts?.runsToday ?? 0} 次（今日）</span>
                </div>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

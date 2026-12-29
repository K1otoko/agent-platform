import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api';
import {
  approvalStatusBadge,
  approvalStatusLabel,
  formatDateTime,
  formatExpiry,
  pretty,
  relativeTime,
  riskLabel,
} from '../lib/format';
import { copyToClipboard } from '../lib/clipboard';
import { InlineError, PageLoading } from '../ui/controls';
import { Icon } from '../ui/icons';
import { Overlay } from '../ui/Overlay';
import { useToast } from '../ui/Toast';
import { errorText } from './shared';

interface ApprovalsPageProps {
  selectedId: string;
  onSelect: (id: string) => void;
}

const statusDot: Record<string, string> = {
  queued: 'gray',
  pending: 'amber',
  approved: 'blue',
  rejected: 'red',
  expired: 'gray',
  consumed: '',
};

export function ApprovalsPage({ selectedId, onSelect }: ApprovalsPageProps): ReactElement {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [modalId, setModalId] = useState<string | null>(null);
  const approvalsQuery = useQuery({ queryKey: ['approvals'], queryFn: api.listApprovals, refetchInterval: 5000 });
  const conversationsQuery = useQuery({ queryKey: ['conversations'], queryFn: api.listConversations, refetchInterval: 15_000 });
  const approvals = useMemo(() => approvalsQuery.data ?? [], [approvalsQuery.data]);
  const conversations = conversationsQuery.data ?? [];

  const waiting = useMemo(
    () => approvals.filter((approval) => approval.status === 'pending' || approval.status === 'queued').sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    [approvals],
  );
  const history = useMemo(
    () => approvals.filter((approval) => approval.status !== 'pending' && approval.status !== 'queued').sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [approvals],
  );

  useEffect(() => {
    if (approvalsQuery.isLoading) return;
    if (approvals.length === 0) {
      if (selectedId !== '') onSelect('');
      return;
    }
    if (!approvals.some((approval) => approval.approvalId === selectedId)) {
      const next = waiting[0] ?? history[0];
      if (next !== undefined) onSelect(next.approvalId);
    }
  }, [approvals, approvalsQuery.isLoading, history, onSelect, selectedId, waiting]);

  const selected = approvals.find((approval) => approval.approvalId === selectedId);
  const modalApproval = modalId === null
    ? undefined
    : approvals.find((approval) => approval.approvalId === modalId && approval.status === 'pending');

  const decide = useMutation({
    mutationFn: (inputDecision: { id: string; decision: 'approve' | 'reject' }) => api.decideApproval(inputDecision.id, inputDecision.decision),
    onSuccess: async (approval) => {
      setModalId(null);
      showToast(`工单已更新：${approvalStatusLabel[approval.status] ?? approval.status}`, approval.status === 'rejected' ? 'x' : 'check');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['approvals'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-list'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-trace'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-bots'] }),
      ]);
    },
    onError: (caught) => showToast(errorText(caught), 'info'),
  });

  const refresh = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['conversations'] }),
    ]);
    showToast('审批列表已刷新', 'refresh');
  };

  const copyTrace = async (traceId: string): Promise<void> => {
    const ok = await copyToClipboard(traceId);
    showToast(ok ? '已复制 Trace ID' : '复制失败，请手动选择', ok ? 'copy' : 'info');
  };

  const conversationTitle = (id: string | null): string => {
    if (id === null) return '—';
    return conversations.find((conversation) => conversation.id === id)?.title ?? id;
  };

  const renderItem = (approval: api.Approval): ReactElement => {
    const status = approval.status;
    const active = approval.approvalId === selectedId;
    return (
      <button
        key={approval.approvalId}
        className={`approval-item${active ? ' active' : ''}`}
        type="button"
        data-approval-select={approval.approvalId}
        onClick={() => onSelect(approval.approvalId)}
      >
        <div className="approval-item-row">
          <span className={`approval-item-status ${status}`}>
            <span className={`status-dot${statusDot[status] ? ` ${statusDot[status]}` : ''}`} />
            {approvalStatusLabel[status] ?? status}
          </span>
          <span className="approval-item-meta" style={{ marginTop: 0 }}>{relativeTime(approval.createdAt)}</span>
        </div>
        <div className="approval-item-title">{approval.summary}</div>
        <div className="approval-item-meta"><span>{approval.tool}</span><span className="tiny-dot" /><span>{approval.targetUrl ?? conversationTitle(approval.conversationId)}</span></div>
      </button>
    );
  };

  const detailBody = (): ReactElement => {
    if (selected === undefined) {
      return <div className="audit-empty">选择一张工单查看详情。</div>;
    }
    const status = selected.status;
    const pending = status === 'pending';
    const queued = status === 'queued';
    const resolved = !pending && !queued;
    const badge = approvalStatusBadge[status] ?? 'badge-neutral';
    const risk = riskLabel[selected.riskLevel] ?? selected.riskLevel;
    const isRejected = status === 'rejected' || status === 'expired';
    const decisionTitle = status === 'rejected'
      ? '已拒绝，动作没有执行'
      : status === 'expired'
        ? '已过期，动作没有执行'
        : status === 'consumed'
          ? '已批准并执行，工单已关闭'
          : '已批准，等待平台执行';
    const decisionText = status === 'rejected'
      ? `由 ${selected.decidedBy ?? 'owner'} 在 ${formatDateTime(selected.decidedAt)} 决定；未调用执行机。`
      : status === 'expired'
        ? `工单于 ${formatDateTime(selected.updatedAt)} 过期，未执行任何动作。`
        : status === 'consumed'
          ? `由 ${selected.decidedBy ?? 'owner'} 在 ${formatDateTime(selected.decidedAt)} 批准；${selected.consumedAt ? `于 ${formatDateTime(selected.consumedAt)} 执行完成` : '已执行完成'}。`
          : selected.lastError
            ? `执行未完成：${selected.lastError}`
            : '批准已生效，等待执行机返回结果。';
    return (
      <>
        <div className="detail-eyebrow">
          <span className="eyebrow">Approval · {selected.approvalId.toUpperCase()}</span>
          <span className={`badge ${badge}`}>{approvalStatusLabel[status] ?? status}</span>
        </div>
        <div className="detail-title">{selected.summary}</div>
        <div className="detail-desc">
          动作 {selected.actionType} · 工具 {selected.tool}{selected.targetUrl ? ` · 目标 ${selected.targetUrl}` : ''}。批准后平台会代表你执行一次；执行前会再次校验工单。
        </div>
        <div className="risk-banner">
          <Icon name="shield" />
          <div>
            <strong>{pending || queued ? `${risk} · 需要你明确确认` : '已处理 · 工单已关闭'}</strong>
            <span>{pending || queued ? '工单绑定精确的工具与参数，只能执行一次；Bot 无法申请、批准或绕过审批。' : '工单关闭后不可再次执行，决定与执行结果都会写入审计。'}</span>
          </div>
        </div>
        <div className="detail-grid">
          <div className="meta-box"><div className="meta-label">动作</div><div className="meta-value">{selected.actionType}</div></div>
          <div className="meta-box"><div className="meta-label">工具</div><div className="meta-value mono">{selected.tool}</div></div>
          <div className="meta-box"><div className="meta-label">目标</div><div className="meta-value">{selected.targetUrl ?? '—'}</div></div>
          <div className="meta-box">
            <div className="meta-label">{pending || queued ? '有效期' : '决定时间'}</div>
            <div className="meta-value"><Icon name={pending || queued ? 'clock' : 'check'} />{pending || queued ? formatExpiry(selected.expiresAt) : formatDateTime(selected.decidedAt ?? selected.updatedAt)}</div>
          </div>
        </div>
        <div className="code-block">{pretty(selected.args)}</div>
        <div className="detail-meta-line">
          <span>来源会话：{conversationTitle(selected.conversationId)}</span>
          <span>Trace <span className="mono">{selected.traceId}</span>{' '}<button className="mini-icon-btn" type="button" aria-label="复制 Trace ID" onClick={() => void copyTrace(selected.traceId)}><Icon name="copy" /></button></span>
        </div>
        {resolved && (
          <div className={`decision-banner${isRejected ? ' rejected' : ''}`}>
            <span className={`check-mark${isRejected ? ' red' : ''}`}><Icon name={isRejected ? 'x' : 'check'} /></span>
            <div>
              <strong>{decisionTitle}</strong>
              <span>{decisionText}</span>
            </div>
          </div>
        )}
        {resolved && (selected.executionResult !== null && selected.executionResult !== undefined || selected.lastError !== null) && (
          <div style={{ marginTop: 12 }}>
            <div className="sheet-section-label">执行结果</div>
            <div className="code-block">{selected.executionResult !== null && selected.executionResult !== undefined ? pretty(selected.executionResult) : selected.lastError}</div>
          </div>
        )}
        {pending && (
          <div className="detail-actions">
            <span className="note">批准后平台执行一次；拒绝不会产生任何副作用。决定会写入审计。</span>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              data-approval-reject={selected.approvalId}
              disabled={decide.isPending}
              onClick={() => decide.mutate({ id: selected.approvalId, decision: 'reject' })}
            >
              拒绝
            </button>
            <button className="btn btn-primary btn-sm" type="button" data-approval-approve={selected.approvalId} disabled={decide.isPending} onClick={() => setModalId(selected.approvalId)}>
              <Icon name="check" />批准并执行
            </button>
          </div>
        )}
        {queued && (
          <div className="detail-actions">
            <span className="note">工单正在排队，等待前序工单处理后才会进入待确认状态；现在无需操作。</span>
          </div>
        )}
        {resolved && !pending && (
          <div className="detail-actions">
            <span className="note">工单已关闭，不可再次执行。</span>
            <span className="send-hint">创建于 {formatDateTime(selected.createdAt)}</span>
          </div>
        )}
      </>
    );
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Approvals</div>
          <h1 className="page-title">审批</h1>
          <p className="page-sub">所有等待决定与已处理的高风险动作都在这里。批准后由平台执行一次，决定与执行结果都会写入审计。</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-glass" type="button" onClick={() => void refresh()}>
            <Icon name="refresh" />刷新
          </button>
        </div>
      </header>

      {approvalsQuery.isError && <InlineError message={`读取审批失败：${errorText(approvalsQuery.error)}`} />}
      {approvalsQuery.isLoading && approvals.length === 0 ? (
        <PageLoading label="正在读取审批工单…" />
      ) : (
        <div className="approval-layout">
          <aside className="approval-list-panel" aria-label="审批工单列表">
            <div className="list-title">待处理 <span className="count">{waiting.length}</span></div>
            <div className="approval-list">
              {waiting.length === 0 && <div className="list-empty">没有等待处理的工单。</div>}
              {waiting.map(renderItem)}
            </div>
            <div className="list-title">最近处理 <span className="count">{history.length}</span></div>
            <div className="approval-list">
              {history.length === 0 && <div className="list-empty">还没有处理记录。</div>}
              {history.map(renderItem)}
            </div>
          </aside>
          <section className="approval-detail" id="approvalDetail" aria-label="工单详情">
            {detailBody()}
          </section>
        </div>
      )}

      <div className="principle-note">
        <Icon name="shield" />
        <p><strong>审批中心是唯一的高风险闸门。</strong> 工单绑定精确的工具与参数，只能执行一次；Bot 不能申请、批准或绕过审批。每张工单的决定与执行结果都会写入审计。</p>
      </div>

      {modalApproval !== undefined && (
        <Overlay open onClose={() => setModalId(null)} variant="center" panelClass="modal-panel" labelledBy="admin-approval-title">
          <div className="modal-icon"><Icon name="shield" /></div>
          <div className="modal-title" id="admin-approval-title">确认批准并执行？</div>
          <div className="modal-sub">批准后，平台会代表你执行一次以下动作；执行前会再次校验工单。此操作会改变外部状态，且不可自动撤回。</div>
          <div className="modal-summary">
            <div className="summary-title">{modalApproval.summary}</div>
            <div className="summary-desc">动作 {modalApproval.actionType} · 工具 {modalApproval.tool} · {riskLabel[modalApproval.riskLevel] ?? modalApproval.riskLevel}</div>
            <div className="modal-grid">
              <div className="meta-box"><div className="meta-label">动作</div><div className="meta-value">{modalApproval.actionType}</div></div>
              <div className="meta-box"><div className="meta-label">工具</div><div className="meta-value mono">{modalApproval.tool}</div></div>
              <div className="meta-box"><div className="meta-label">目标</div><div className="meta-value">{modalApproval.targetUrl ?? '—'}</div></div>
              <div className="meta-box"><div className="meta-label">有效期</div><div className="meta-value"><Icon name="clock" />{formatExpiry(modalApproval.expiresAt)}</div></div>
            </div>
            <div className="code-block" style={{ marginTop: 10 }}>{pretty(modalApproval.args)}</div>
          </div>
          <div className="modal-note">
            <Icon name="info" />
            <span>工单与精确的参数绑定，只能执行一次。如果你拒绝，这个动作不会发生；你也可以先关闭这个窗口，稍后再决定。</span>
          </div>
          <div className="modal-actions">
            <button className="btn btn-ghost" type="button" onClick={() => setModalId(null)} disabled={decide.isPending} data-autofocus>取消</button>
            <button
              className="btn btn-primary"
              type="button"
              data-admin-approval-confirm
              disabled={decide.isPending}
              onClick={() => { if (modalId !== null) decide.mutate({ id: modalId, decision: 'approve' }); }}
            >
              <Icon name="check" />{decide.isPending ? '正在执行…' : '确认批准并执行'}
            </button>
          </div>
        </Overlay>
      )}
    </div>
  );
}

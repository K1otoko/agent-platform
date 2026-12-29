import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api';
import {
  approvalStatusBadge,
  approvalStatusLabel,
  auditFailed,
  dayLabel,
  formatClock,
  formatExpiry,
  formatTime,
  messageTraceId,
  messageUsage,
  modKey,
  pretty,
  relativeTime,
  riskLabel,
} from '../lib/format';
import { CommandPalette, type PaletteAction } from '../ui/CommandPalette';
import { InlineError, PageLoading } from '../ui/controls';
import { Icon } from '../ui/icons';
import { Overlay } from '../ui/Overlay';
import { useToast } from '../ui/Toast';

interface ChatSurfaceProps {
  userId: string;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLogout: () => void;
}

const stageLabel: Record<string, string> = {
  thinking: 'Main 正在思考…',
  worker: '专家 Bot 执行中…',
  approval: '已创建审批工单',
  done: '完成',
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败';
}

function compactValue(value: unknown, length = 140): string {
  if (value === null || value === undefined) return '';
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

async function copyToClipboard(text: string, notify: (message: string, icon?: string) => void): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify('已复制到剪贴板', 'copy');
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
      notify('已复制到剪贴板', 'copy');
    } catch {
      notify('复制失败，请手动选择文本', 'info');
    }
    area.remove();
  }
}

function Paragraphs({ text }: { text: string }): ReactElement {
  return (
    <>
      {text.split(/\n{2,}/).map((paragraph, index) => (
        <p key={index}>
          {paragraph.split('\n').map((line, lineIndex) => (
            <span key={lineIndex}>
              {lineIndex > 0 && <br />}
              {line}
            </span>
          ))}
        </p>
      ))}
    </>
  );
}

function ApprovalCard({
  approval,
  busy,
  onApprove,
  onReject,
}: {
  approval: api.Approval;
  busy: boolean;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
}): ReactElement {
  const pending = approval.status === 'pending';
  const queued = approval.status === 'queued';
  const rejected = approval.status === 'rejected' || approval.status === 'expired';
  const consumed = approval.status === 'consumed';
  const resolved = !pending && !queued;
  const badge = approvalStatusBadge[approval.status] ?? 'badge-neutral';
  const statusText = approvalStatusLabel[approval.status] ?? approval.status;
  const risk = riskLabel[approval.riskLevel] ?? approval.riskLevel;
  const resolvedMessage = consumed
    ? (approval.lastError ? `执行失败：${approval.lastError}` : (approval.executionResult ? `执行结果：${compactValue(approval.executionResult)}` : '执行成功，工单已关闭。'))
    : approval.status === 'rejected'
      ? '工单已关闭，动作没有执行。'
      : approval.status === 'expired'
        ? '工单已过期，动作没有执行。'
        : approval.lastError
          ? `等待执行，最近错误：${approval.lastError}`
          : '已批准，等待平台执行。';

  if (!resolved) {
    return (
      <div className="approval-card" data-approval-card={approval.approvalId}>
        <div className="approval-head">
          <span className="approval-shield"><Icon name="shield" /></span>
          <div className="approval-head-text">
            <div className="approval-kicker">
              {queued ? '审批排队中' : '需要你的确认'} <span className="dot" /> <span style={{ color: 'var(--amber)' }}>{risk}</span>
            </div>
            <div className="approval-meta-top">Main 发起了外部动作 · {relativeTime(approval.createdAt)}</div>
          </div>
          <span className={`badge ${badge}`}>{statusText}</span>
        </div>
        <div className="approval-summary">{approval.summary}</div>
        <div className="approval-desc">
          {queued
            ? '工单正在排队，等待前序工单处理后才会进入待确认状态。'
            : '批准后平台会代表你执行一次该动作；执行前会再次校验工单，请确认动作与参数。'}
        </div>
        <div className="approval-grid">
          <div className="meta-box"><div className="meta-label">动作</div><div className="meta-value">{approval.actionType}</div></div>
          <div className="meta-box"><div className="meta-label">工具</div><div className="meta-value mono">{approval.tool}</div></div>
          <div className="meta-box"><div className="meta-label">有效期</div><div className="meta-value"><Icon name="clock" />{formatExpiry(approval.expiresAt)}</div></div>
        </div>
        <div className="approval-args"><span className="mono-label">args</span><code>{compactValue(approval.args, 260)}</code></div>
        {pending && (
          <div className="approval-actions">
            <button className="btn btn-ghost btn-sm" type="button" data-approval-reject={approval.approvalId} disabled={busy} onClick={() => onReject(approval.approvalId)}>拒绝</button>
            <span className="spacer" />
            <button className="btn btn-primary btn-sm" type="button" data-approval-approve={approval.approvalId} disabled={busy} onClick={() => onApprove(approval.approvalId)}>
              <Icon name="check" />{busy ? '处理中…' : '批准并执行'}
            </button>
          </div>
        )}
        <div className="approval-note">
          <Icon name="lock" />批准后由平台执行一次；Bot 无法绕过审批。
        </div>
      </div>
    );
  }

  return (
    <div className={`approval-card resolved${rejected ? ' rejected' : ''}${consumed ? ' consumed' : ''}`} data-approval-card={approval.approvalId}>
      <div className="approval-head">
        <span className="approval-shield"><Icon name={rejected ? 'x' : 'check'} /></span>
        <div className="approval-head-text">
          <div className="approval-kicker">
            {statusText} <span className="dot" /> {rejected ? '未执行' : (consumed ? '已关闭' : '待执行')}
          </div>
          <div className="approval-meta-top">
            {approval.decidedBy ? `由 ${approval.decidedBy} 在 ${relativeTime(approval.decidedAt)} 决定` : `请求于 ${relativeTime(approval.createdAt)}`}
          </div>
        </div>
        <span className={`badge ${badge}`}>{statusText}</span>
      </div>
      <div className="approval-summary">{approval.summary}</div>
      <div className="approval-desc">动作 {approval.actionType} · 工具 {approval.tool} · 目标 {approval.targetUrl ?? '—'}</div>
      <div className="approval-resolved-row">
        <span className={`check-mark ${rejected ? 'red' : ''}`}><Icon name={rejected ? 'x' : 'check'} /></span>
        <span>{resolvedMessage}</span>
      </div>
    </div>
  );
}

function ApprovalDialog({
  approval,
  busy,
  onConfirm,
  onClose,
}: {
  approval: api.Approval | undefined;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}): ReactElement | null {
  if (approval === undefined) return null;
  return (
    <Overlay open onClose={onClose} variant="center" panelClass="modal-panel" labelledBy="chat-approval-title">
      <div className="modal-icon"><Icon name="shield" /></div>
      <div className="modal-title" id="chat-approval-title">确认批准并执行？</div>
      <div className="modal-sub">批准后，平台会代表你执行一次以下动作；执行前会再次校验工单。此操作会改变外部状态。</div>
      <div className="modal-summary">
        <div className="summary-title">{approval.summary}</div>
        <div className="summary-desc">动作 {approval.actionType} · 工具 {approval.tool} · {riskLabel[approval.riskLevel] ?? approval.riskLevel}</div>
        <div className="modal-grid">
          <div className="meta-box"><div className="meta-label">动作</div><div className="meta-value">{approval.actionType}</div></div>
          <div className="meta-box"><div className="meta-label">工具</div><div className="meta-value mono">{approval.tool}</div></div>
          <div className="meta-box"><div className="meta-label">目标</div><div className="meta-value">{approval.targetUrl ?? '—'}</div></div>
          <div className="meta-box"><div className="meta-label">有效期</div><div className="meta-value"><Icon name="clock" />{formatExpiry(approval.expiresAt)}</div></div>
        </div>
        <div className="code-block" style={{ marginTop: 10 }}>{pretty(approval.args)}</div>
      </div>
      <div className="modal-note">
        <Icon name="info" />
        <span>工单与精确的参数绑定，只能执行一次。如果你拒绝，这个动作不会发生；你也可以先关闭这个窗口，稍后再决定。</span>
      </div>
      <div className="modal-actions">
        <button className="btn btn-ghost" type="button" onClick={onClose} disabled={busy} data-autofocus>取消</button>
        <button className="btn btn-primary" type="button" onClick={onConfirm} disabled={busy} data-chat-approval-confirm>
          <Icon name="check" />{busy ? '正在执行…' : '确认批准并执行'}
        </button>
      </div>
    </Overlay>
  );
}

export function ChatSurface({ userId, theme, onToggleTheme, onLogout }: ChatSurfaceProps): ReactElement {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [selectedId, setSelectedId] = useState('');
  const [draftMode, setDraftMode] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState('');
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [approvalModalId, setApprovalModalId] = useState<string | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const conversationsQuery = useQuery({ queryKey: ['conversations'], queryFn: api.listConversations });
  const conversations = useMemo(() => conversationsQuery.data ?? [], [conversationsQuery.data]);
  const messagesQuery = useQuery({
    queryKey: ['messages', selectedId],
    queryFn: () => api.listMessages(selectedId),
    enabled: selectedId !== '',
  });
  const messages = useMemo(() => messagesQuery.data ?? [], [messagesQuery.data]);
  const approvalsQuery = useQuery({ queryKey: ['approvals'], queryFn: api.listApprovals, refetchInterval: 8000 });
  const approvals = useMemo(() => approvalsQuery.data ?? [], [approvalsQuery.data]);

  const selectedConversation = conversations.find((item) => item.id === selectedId);
  const pendingByConversation = useMemo(() => {
    const map = new Map<string, number>();
    for (const approval of approvals) {
      if ((approval.status === 'pending' || approval.status === 'queued') && approval.conversationId !== null) {
        map.set(approval.conversationId, (map.get(approval.conversationId) ?? 0) + 1);
      }
    }
    return map;
  }, [approvals]);

  useEffect(() => {
    if (!draftMode && selectedId === '' && conversations.length > 0) {
      setSelectedId(conversations[0]?.id ?? '');
    }
  }, [conversations, draftMode, selectedId]);

  const traceIds = useMemo(() => new Set(messages.map((message) => messageTraceId(message.meta)).filter((id): id is string => id !== null)), [messages]);
  const conversationApprovals = useMemo(
    () => approvals
      .filter((approval) => approval.conversationId === selectedId || traceIds.has(approval.traceId))
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    [approvals, selectedId, traceIds],
  );
  const latestTraceId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      const trace = message === undefined ? null : messageTraceId(message.meta);
      if (trace !== null) return trace;
    }
    return null;
  }, [messages]);
  const latestUsage = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role !== 'assistant') continue;
      const usage = messageUsage(message.meta);
      if (usage !== null) return usage;
    }
    return null;
  }, [messages]);
  const contextAuditQuery = useQuery({
    queryKey: ['audit-trace', latestTraceId],
    queryFn: () => api.fetchAudit(latestTraceId ?? ''),
    enabled: contextOpen && latestTraceId !== null,
  });

  const decide = useMutation({
    mutationFn: (inputDecision: { id: string; decision: 'approve' | 'reject' }) => api.decideApproval(inputDecision.id, inputDecision.decision),
    onSuccess: async (approval) => {
      setApprovalModalId(null);
      showToast(`工单已更新：${approvalStatusLabel[approval.status] ?? approval.status}`, approval.status === 'rejected' ? 'x' : 'check');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['approvals'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-trace'] }),
        queryClient.invalidateQueries({ queryKey: ['messages', selectedId] }),
      ]);
    },
    onError: (caught) => showToast(errorText(caught), 'info'),
  });

  useEffect(() => {
    const element = textareaRef.current;
    if (element === null) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 116)}px`;
  }, [input]);

  const showWelcome = draftMode || selectedId === '' || (!sending && messagesQuery.isSuccess && messages.length === 0);
  const showLoading = selectedId !== '' && messagesQuery.isLoading && !draftMode;

  useEffect(() => {
    const scroll = scrollRef.current;
    if (scroll === null) return;
    if (draftMode || selectedId === '') return;
    scroll.scrollTop = scroll.scrollHeight;
  }, [draftMode, selectedId, messages.length, conversationApprovals.length, sending, streaming, stage]);

  const closeNav = (): void => setNavOpen(false);

  const focusComposer = (): void => {
    window.setTimeout(() => textareaRef.current?.focus(), 30);
  };

  const startNewChat = useCallback((): void => {
    if (sending) {
      showToast('请等待当前回复完成', 'info');
      return;
    }
    setDraftMode(true);
    setSelectedId('');
    setInput('');
    setError('');
    setStreaming('');
    setStage('');
    setNavOpen(false);
    focusComposer();
  }, [sending, showToast]);

  const selectConversation = (id: string): void => {
    if (sending) {
      showToast('请等待当前回复完成', 'info');
      return;
    }
    setDraftMode(false);
    setSelectedId(id);
    setError('');
    setStreaming('');
    setStage('');
    setNavOpen(false);
    setContextOpen(false);
  };

  const send = async (): Promise<void> => {
    const text = input.trim();
    if (text === '' || sending) return;
    setSending(true);
    setInput('');
    setError('');
    setStreaming('');
    setStage('thinking');
    let accepted = false;
    let conversationId = selectedId;
    try {
      if (conversationId === '') {
        const title = text.replace(/\s+/g, ' ').slice(0, 28) || '新对话';
        const created = await api.createConversation(title);
        conversationId = created.id;
        setSelectedId(created.id);
        setDraftMode(false);
        await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      }
      const result = await api.postMessage(conversationId, text);
      accepted = true;
      await queryClient.invalidateQueries({ queryKey: ['messages', conversationId] });
      await api.streamTurn(result.streamUrl, (event) => {
        if (event.type === 'delta') setStreaming((previous) => previous + event.text);
        else if (event.type === 'status') setStage(event.stage);
        else if (event.type === 'approval') {
          setStage('approval');
          void queryClient.invalidateQueries({ queryKey: ['approvals'] });
        } else if (event.type === 'error') {
          setError(`${event.code}: ${event.message}`);
          setStage('');
        } else if (event.type === 'done') {
          setStage('done');
        }
      });
    } catch (caught) {
      setError(errorText(caught));
      if (!accepted) setInput(text);
      setStage('');
    } finally {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['messages', conversationId] }),
        queryClient.invalidateQueries({ queryKey: ['conversations'] }),
        queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      ]);
      setStreaming('');
      setSending(false);
      setStage('');
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void send();
  };

  const onComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const openContext = (): void => {
    if (latestTraceId === null && conversationApprovals.length === 0) return;
    setContextOpen(true);
  };

  const paletteActions = useMemo<PaletteAction[]>(() => [
    { section: '对话', icon: 'plus', label: '新对话', hint: modKey('N'), run: startNewChat },
    ...conversations.map((conversation): PaletteAction => ({
      section: '最近对话',
      icon: 'chat',
      label: conversation.title ?? '未命名会话',
      hint: relativeTime(conversation.updatedAt),
      run: () => selectConversation(conversation.id),
    })),
    { section: '外观', icon: theme === 'dark' ? 'sun' : 'moon', label: theme === 'dark' ? '切换到浅色外观' : '切换到深色外观', hint: modKey('1'), run: onToggleTheme },
    { section: '账号', icon: 'log-out', label: '退出登录', run: onLogout },
  ], [conversations, onLogout, onToggleTheme, startNewChat, theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const editable = target !== null && target.closest('input, textarea, select, [contenteditable="true"]') !== null;
      if (mod && event.key.toLowerCase() === 'k') {
        if (approvalModalId !== null || contextOpen) return;
        event.preventDefault();
        setPaletteOpen(true);
      } else if (editable) {
        // Do not steal typing shortcuts (Ctrl/Cmd+N, Escape) from inputs.
        return;
      } else if (mod && event.key.toLowerCase() === 'n') {
        if (paletteOpen || approvalModalId !== null || contextOpen) return;
        event.preventDefault();
        startNewChat();
      } else if (event.key === 'Escape' && navOpen) {
        setNavOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [approvalModalId, contextOpen, navOpen, paletteOpen, startNewChat]);

  // A dialog is only actionable while its ticket is still pending. If the
  // ticket is decided elsewhere or expires, the stale dialog disappears.
  const modalApproval = approvalModalId === null
    ? undefined
    : approvals.find((approval) => approval.approvalId === approvalModalId && approval.status === 'pending');
  const auditEvents = contextAuditQuery.data ?? [];
  const visibleMessages = messages.filter((message) => message.role === 'user' || message.role === 'assistant' || message.role === 'system');
  const firstMessage = visibleMessages[0];
  const title = draftMode ? '新对话' : (selectedConversation?.title ?? (selectedId === '' ? '新对话' : '未命名会话'));
  const metaSecondary = draftMode || selectedId === '' ? '随时开始' : `${messages.length} 条消息`;

  return (
    <div className={`chat-app${navOpen ? ' nav-open' : ''}`}>
      <div className="chat-scrim" onClick={closeNav} aria-hidden="true" />
      <aside className="chat-sidebar" aria-label="会话侧栏">
        <div className="c-brand">
          <div className="orb" aria-hidden="true" />
          <div className="c-brand-text">
            <span className="c-brand-name">第二自我</span>
            <span className="c-brand-sub">Personal Agent OS</span>
          </div>
          <button className="icon-btn c-side-close" type="button" onClick={closeNav} aria-label="关闭会话列表">
            <Icon name="x" />
          </button>
        </div>

        <button className="c-new" type="button" onClick={startNewChat} aria-label="新对话">
          <Icon name="plus" className="icon-sm" /><span>新对话</span><span className="kbd">{modKey('N')}</span>
        </button>
        <button className="c-search" type="button" onClick={() => setPaletteOpen(true)} aria-label="搜索对话与操作">
          <Icon name="search" className="icon-sm" /><span>搜索对话与操作</span><span className="kbd">{modKey('K')}</span>
        </button>

        <div className="c-recent">
          <div className="c-recent-label">最近对话</div>
          <div className="c-recent-list">
            {conversationsQuery.isLoading && <div className="c-recent-empty">正在加载会话…</div>}
            {conversationsQuery.isError && <div className="c-recent-empty">会话加载失败，请稍后重试。</div>}
            {!conversationsQuery.isLoading && !conversationsQuery.isError && conversations.length === 0 && <div className="c-recent-empty">还没有会话，发一条消息开始吧。</div>}
            {conversations.map((conversation) => {
              const pending = pendingByConversation.get(conversation.id) ?? 0;
              const active = !draftMode && conversation.id === selectedId;
              return (
                <button
                  key={conversation.id}
                  className={`c-recent-item${active ? ' active' : ''}`}
                  type="button"
                  onClick={() => selectConversation(conversation.id)}
                  aria-current={active ? 'true' : undefined}
                >
                  <span className="c-recent-title">{conversation.title ?? '未命名会话'}</span>
                  <span className="c-recent-meta">
                    <span>{relativeTime(conversation.updatedAt)}</span>
                    {pending > 0 && <><span className="c-dot" /><span className="pending-text">{pending} 个待确认</span></>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="c-side-break" />
        <div className="c-side-foot">
          <div className="c-status">
            <span className="status-dot" /><span>Main Agent</span><span className="dot-sep">·</span><span>Memory managed by Main</span>
          </div>
          <div className="c-user">
            <span className="user-avatar" aria-hidden="true">{(userId || 'O').slice(0, 1).toUpperCase()}</span>
            <span className="c-user-text">
              <span className="c-user-name">{userId || 'owner'}</span>
              <span className="c-user-role">个人工作区</span>
            </span>
            <div className="footer-actions">
              <button className="icon-btn" type="button" onClick={onToggleTheme} aria-label="切换深浅外观" title="切换外观">
                <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
              </button>
              <button className="icon-btn" type="button" onClick={onLogout} aria-label="退出登录" title="退出登录">
                <Icon name="log-out" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      <main className="chat-main">
        <section className="chat-stage" aria-label="对话">
          <header className="chat-topbar">
            <button className="icon-btn chat-menu-btn" type="button" onClick={() => setNavOpen(true)} aria-label="打开会话列表">
              <Icon name="menu" />
            </button>
            <div className="chat-title-wrap">
              <div className="chat-title">{title}</div>
              <div className="chat-meta">
                <span className="status-dot" /><span>Main Agent</span>
                <span className="dot-sep">·</span><span>{metaSecondary}</span>
              </div>
            </div>
            <div className="topbar-actions">
              {!showWelcome && (
                <button className="pill-btn" type="button" onClick={openContext} disabled={latestTraceId === null && conversationApprovals.length === 0}>
                  <Icon name="layers" /><span>本轮上下文</span>
                </button>
              )}
            </div>
          </header>

          <div className="chat-scroll" ref={scrollRef}>
            <div className="chat-column">
              {showWelcome && (
                <div className="welcome">
                  <div className="orb orb-xl" aria-hidden="true" />
                  <div className="welcome-eyebrow">YOUR SECOND SELF</div>
                  <h1>今天，想一起完成什么？</h1>
                  <p>你的第二自我，记得你在意的一切。</p>
                  <div className="prompt-grid">
                    <button className="prompt-card" type="button" onClick={() => { setInput('记住：我不喜欢早起，重要安排尽量放在上午 10 点之后。'); focusComposer(); }}>
                      <span className="prompt-icon"><Icon name="sparkle" /></span>
                      <span className="prompt-text"><strong>记住一个偏好</strong><small>写进长期记忆，随时可更正</small></span>
                    </button>
                    <button className="prompt-card" type="button" onClick={() => { setInput('我有哪些长期偏好？'); focusComposer(); }}>
                      <span className="prompt-icon"><Icon name="book" /></span>
                      <span className="prompt-text"><strong>回忆我的偏好</strong><small>从长期记忆里找答案</small></span>
                    </button>
                    <button className="prompt-card" type="button" onClick={() => { setInput('帮我起草一段云南慢旅行的发布文案，先不要发布。'); focusComposer(); }}>
                      <span className="prompt-icon"><Icon name="send" /></span>
                      <span className="prompt-text"><strong>起草一段文案</strong><small>先写草稿，不会直接发布</small></span>
                    </button>
                    <button className="prompt-card" type="button" onClick={() => { setInput('帮我整理一个清晰、可执行的计划。'); focusComposer(); }}>
                      <span className="prompt-icon"><Icon name="layers" /></span>
                      <span className="prompt-text"><strong>整理与规划</strong><small>把想法变成下一步</small></span>
                    </button>
                  </div>
                  <div className="welcome-foot"><span className="status-dot" />已连接 Main Agent · 长期记忆由 Main 统一管理</div>
                </div>
              )}

              {!showWelcome && showLoading && <PageLoading label="正在读取对话…" />}
              {messagesQuery.isError && <InlineError message={`读取对话失败：${errorText(messagesQuery.error)}`} />}
              {approvalsQuery.isError && <InlineError message={`审批状态读取失败：${errorText(approvalsQuery.error)}`} />}

              {!showWelcome && !showLoading && (
                <div className="chat-thread-wrap">
                  {visibleMessages.length > 0 && firstMessage !== undefined && (
                    <div className="day-divider"><span>{dayLabel(firstMessage.createdAt)}</span></div>
                  )}
                  {visibleMessages.map((message) => {
                    if (message.role === 'system') {
                      return <div key={message.id} className="system-note">{message.content}</div>;
                    }
                    if (message.role === 'user') {
                      return (
                        <div key={message.id} className="msg user">
                          <div className="bubble">{message.content}</div>
                        </div>
                      );
                    }
                    return (
                      <div key={message.id} className="assistant-block">
                        <div className="msg assistant">
                          <div className="orb orb-sm" aria-hidden="true" />
                          <div className="msg-body">
                            <div className="msg-head"><span className="msg-name">第二自我</span><span className="msg-time">{formatClock(message.createdAt)}</span></div>
                            <div className="msg-text"><Paragraphs text={message.content} /></div>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {sending && streaming === '' && (
                    <div className="msg assistant typing-row">
                      <div className="orb orb-sm" aria-hidden="true" />
                      <div className="msg-body">
                        <div className="typing"><i /><i /><i /><span>{stageLabel[stage] ?? (stage === '' ? '正在思考…' : stage)}</span></div>
                      </div>
                    </div>
                  )}
                  {sending && streaming !== '' && (
                    <div className="assistant-block">
                      <div className="msg assistant">
                        <div className="orb orb-sm" aria-hidden="true" />
                        <div className="msg-body">
                          <div className="msg-head"><span className="msg-name">第二自我</span><span className="msg-time">正在回复</span></div>
                          <div className="msg-text"><Paragraphs text={streaming} /></div>
                        </div>
                      </div>
                    </div>
                  )}

                  {conversationApprovals.map((approval) => (
                    <div className="assistant-block" key={approval.approvalId}>
                      <div className="approval-slot">
                        <ApprovalCard
                          approval={approval}
                          busy={decide.isPending && decide.variables?.id === approval.approvalId}
                          onApprove={(id) => setApprovalModalId(id)}
                          onReject={(id) => decide.mutate({ id, decision: 'reject' })}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="composer-area">
            <div className="composer-wrap">
              {error !== '' && <InlineError message={error} />}
              <form className="composer" onSubmit={submit}>
                <textarea
                  ref={textareaRef}
                  id="messageInput"
                  rows={1}
                  placeholder="告诉第二自我你想完成什么…"
                  aria-label="输入消息"
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={onComposerKeyDown}
                  disabled={sending}
                />
                <div className="composer-bar">
                  <div className="composer-left">
                    <span className="composer-chip">
                      <Icon name="sparkle" />Main Agent
                    </span>
                    {selectedConversation !== undefined && selectedConversation !== null && (
                      <span className="send-hint">{selectedConversation.mainProvider}</span>
                    )}
                  </div>
                  <div className="composer-right">
                    <span className="send-hint">Enter 发送 · Shift+Enter 换行</span>
                    <button className={`send-btn${input.trim() === '' || sending ? ' empty' : ''}`} type="submit" aria-label="发送消息" disabled={input.trim() === '' || sending}>
                      <Icon name="arrow-up" />
                    </button>
                  </div>
                </div>
              </form>
              <div className="composer-note">Main 可能会调用专家 Bot 或申请审批 · 高风险动作须经你确认</div>
            </div>
          </div>
        </section>
      </main>

      <Overlay open={contextOpen} onClose={() => setContextOpen(false)} variant="sheet" panelClass="sheet" labelledBy="chat-context-title">
        <div className="sheet-head">
          <div className="sheet-head-text">
            <div className="sheet-eyebrow">Context</div>
            <div className="sheet-title" id="chat-context-title">本轮上下文</div>
          </div>
          <button className="sheet-close" type="button" onClick={() => setContextOpen(false)} aria-label="关闭"><Icon name="x" /></button>
        </div>
        <div className="sheet-body">
          {latestTraceId === null && conversationApprovals.length === 0 ? (
            <div className="sheet-card"><div className="ctx-empty">这段对话还没有可用的 Trace 记录。发送消息后，这里会出现本轮上下文与审批摘要。</div></div>
          ) : (
            <>
              <div>
                <div className="sheet-section-label">本轮概要</div>
                <div className="sheet-card">
                  <div className="sheet-row"><span className="k">会话</span><span className="v">{title}</span></div>
                  <div className="sheet-row"><span className="k">Trace</span><span className="v mono">{latestTraceId ?? '—'}</span></div>
                  <div className="sheet-row">
                    <span className="k">Token 用量</span>
                    <span className="v">{latestUsage === null ? '—' : `${latestUsage.input.toLocaleString()} 输入 / ${latestUsage.output.toLocaleString()} 输出`}</span>
                  </div>
                </div>
              </div>
              <div>
                <div className="sheet-section-label">本轮审批 · {conversationApprovals.length}</div>
                <div className="sheet-card">
                  {conversationApprovals.length === 0 && <div className="ctx-empty">本轮没有审批记录。</div>}
                  {conversationApprovals.map((approval) => (
                    <div className="ctx-approval-line" key={approval.approvalId}>
                      <span className="approval-shield" style={{ width: 26, height: 26, borderRadius: 8 }}><Icon name="shield" /></span>
                      <div className="activity-main">
                        <div className="activity-title">{approval.summary} <span className={`badge ${approvalStatusBadge[approval.status] ?? 'badge-neutral'}`}>{approvalStatusLabel[approval.status] ?? approval.status}</span></div>
                        <div className="activity-sub">{approval.actionType} · {approval.tool} · {formatExpiry(approval.expiresAt)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div className="sheet-section-label">上下文事件</div>
                <div className="sheet-card">
                  {contextAuditQuery.isLoading && <div className="ctx-empty">正在读取 Trace 事件…</div>}
                  {contextAuditQuery.isError && <div className="ctx-empty">读取 Trace 事件失败：{errorText(contextAuditQuery.error)}</div>}
                  {!contextAuditQuery.isLoading && !contextAuditQuery.isError && auditEvents.length === 0 && (
                    <div className="ctx-empty">这条 Trace 暂无额外事件。</div>
                  )}
                  {[...auditEvents].reverse().slice(0, 8).map((entry) => (
                    <div className="ctx-event" key={entry.id}>
                      <span className="activity-main">
                        <div className="activity-title">
                          {entry.action} {auditFailed(entry) ? <span className="badge badge-red">失败</span> : <span className="badge badge-green">完成</span>}
                        </div>
                        <div className="activity-sub">{entry.actor} · {entry.target ?? '—'}</div>
                      </span>
                      <span className="ctx-event-time">{formatTime(entry.createdAt)}</span>
                    </div>
                  ))}
                </div>
              </div>
              {latestTraceId !== null && (
                <div>
                  <div className="sheet-section-label">Trace</div>
                  <div className="sheet-trace">
                    <Icon name="activity" /><span>{latestTraceId}</span>
                    <button className="copy-btn" type="button" onClick={() => void copyToClipboard(latestTraceId, showToast)}><Icon name="copy" />复制</button>
                  </div>
                </div>
              )}
            </>
          )}
          <p className="ctx-sheet-note">这里只展示本轮摘要；完整记录由平台保存。Bot 只会收到完成子任务所需的最小上下文。</p>
        </div>
      </Overlay>

      <ApprovalDialog
        approval={modalApproval}
        busy={decide.isPending}
        onConfirm={() => { if (approvalModalId !== null) decide.mutate({ id: approvalModalId, decision: 'approve' }); }}
        onClose={() => setApprovalModalId(null)}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        actions={paletteActions}
        placeholder="搜索对话或操作…"
        ariaLabel="搜索对话或操作"
      />
    </div>
  );
}

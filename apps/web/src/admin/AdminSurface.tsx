import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api';
import { modKey, runtimeLabel } from '../lib/format';
import { CommandPalette, type PaletteAction } from '../ui/CommandPalette';
import { Icon } from '../ui/icons';
import { useToast } from '../ui/Toast';
import { ApprovalsPage } from './ApprovalsPage';
import { AuditPage } from './AuditPage';
import { BotsPage } from './BotsPage';
import { MemoryPage } from './MemoryPage';
import { OverviewPage } from './OverviewPage';
import { SettingsPage } from './SettingsPage';
import { VIEW_LABEL, VALID_VIEWS, isAdminView, type AdminView } from './shared';

interface AdminSurfaceProps {
  userId: string;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLogout: () => void;
}

function readViewFromHash(): AdminView {
  const raw = window.location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
  return isAdminView(raw) ? raw : 'overview';
}

const NAV_GROUPS: ReadonlyArray<{ label: string; items: ReadonlyArray<{ view: AdminView; icon: string; label: string }> }> = [
  { label: '工作台', items: [{ view: 'overview', icon: 'grid', label: '概览' }] },
  { label: '运营', items: [{ view: 'approvals', icon: 'shield', label: '审批' }, { view: 'memory', icon: 'sparkle', label: '记忆' }, { view: 'audit', icon: 'activity', label: '审计' }] },
  { label: '编队', items: [{ view: 'bots', icon: 'bots', label: 'Bot 编队' }] },
  { label: '系统', items: [{ view: 'settings', icon: 'sliders', label: '策略与运行时' }] },
];

const SHORTCUTS: Record<string, AdminView> = { '1': 'overview', '2': 'approvals', '3': 'memory', '4': 'audit', '5': 'bots', '6': 'settings' };

export function AdminSurface({ userId, theme, onToggleTheme, onLogout }: AdminSurfaceProps): ReactElement {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [view, setView] = useState<AdminView>(readViewFromHash);
  const [selectedApprovalId, setSelectedApprovalId] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);

  const overviewQuery = useQuery({ queryKey: ['admin-overview'], queryFn: api.getAdminOverview, refetchInterval: 15000 });
  const approvalsQuery = useQuery({ queryKey: ['approvals'], queryFn: api.listApprovals, refetchInterval: 8000 });
  const overview = overviewQuery.data;
  const runtime = overview?.runtime;
  const health = overview?.health;
  const waitingCount = approvalsQuery.data !== undefined
    ? approvalsQuery.data.filter((approval) => approval.status === 'pending' || approval.status === 'queued').length
    : (overview === undefined ? 0 : overview.counts.approvalsPending + overview.counts.approvalsQueued);
  const mainHealthy = health?.mainAgent === 'ok';
  const runtimeText = runtime === undefined || runtime.mainRuntime === 'unknown' ? 'Main Agent' : runtime.mainRuntime === 'dsh' ? 'DSH Main' : 'API Main';
  const statusText = overviewQuery.isLoading && overview === undefined ? '状态检查中' : (overviewQuery.isError ? '状态不可用' : (mainHealthy ? `${runtimeText} 在线` : `${runtimeText} 异常`));
  const statusTone = overviewQuery.isLoading && overview === undefined ? 'gray' : (overviewQuery.isError || !mainHealthy ? 'red' : '');

  const navigate = useCallback((next: AdminView): void => {
    if (!VALID_VIEWS.includes(next)) return;
    setView(next);
    setNavOpen(false);
    try { window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${next}`); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const onHashChange = (): void => setView(readViewFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const refreshAll = useCallback(async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-list'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-trace'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-bots'] }),
      queryClient.invalidateQueries({ queryKey: ['facts'] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
      queryClient.invalidateQueries({ queryKey: ['conversations'] }),
    ]);
    showToast('状态已刷新', 'refresh');
  }, [queryClient, showToast]);

  const paletteActions = useMemo<PaletteAction[]>(() => [
    ...VALID_VIEWS.map((item, index): PaletteAction => ({
      section: '页面',
      icon: item === 'overview' ? 'grid' : item === 'approvals' ? 'shield' : item === 'memory' ? 'sparkle' : item === 'audit' ? 'activity' : item === 'bots' ? 'bots' : 'sliders',
      label: VIEW_LABEL[item],
      hint: modKey(String(index + 1)),
      run: () => navigate(item),
    })),
    { section: '快捷操作', icon: 'refresh', label: '刷新当前状态', run: () => { void refreshAll(); } },
    { section: '外观', icon: theme === 'dark' ? 'sun' : 'moon', label: theme === 'dark' ? '切换到浅色外观' : '切换到深色外观', run: onToggleTheme },
    { section: '账号', icon: 'log-out', label: '退出登录', run: onLogout },
  ], [navigate, onLogout, onToggleTheme, refreshAll, theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const editable = target !== null && target.closest('input, textarea, select, [contenteditable="true"]') !== null;
      if (mod && event.key.toLowerCase() === 'k') {
        const openDialog = document.querySelector('.overlay.open');
        if (openDialog !== null) return;
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (editable) return;
      if (mod && SHORTCUTS[event.key] !== undefined) {
        if (paletteOpen || document.querySelector('.overlay.open') !== null) return;
        event.preventDefault();
        navigate(SHORTCUTS[event.key] as AdminView);
        return;
      }
      if (event.key === 'Escape' && navOpen) setNavOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navigate, navOpen, paletteOpen]);

  const selectFromOverview = (approvalId: string): void => {
    setSelectedApprovalId(approvalId);
    navigate('approvals');
  };

  return (
    <div className={`admin-shell${navOpen ? ' nav-open' : ''}`}>
      <div className="admin-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />
      <aside className="admin-side" aria-label="管理后台导航">
        <div className="admin-brand">
          <div className="brand">
            <div className="orb" aria-hidden="true" />
            <div className="brand-text">
              <span className="brand-name">第二自我</span>
              <span className="brand-sub">Owner Console</span>
            </div>
          </div>
          <span className="console-tag">Console</span>
          <button className="icon-btn admin-side-close" type="button" onClick={() => setNavOpen(false)} aria-label="关闭导航"><Icon name="x" /></button>
        </div>

        <div className="admin-workspace">
          <Icon name="server" />
          <div className="admin-workspace-text">
            <strong>个人工作区</strong>
            <small><span className="status-dot" />Workspace · {userId || 'owner'}</small>
          </div>
          <span className="badge badge-neutral">V1</span>
        </div>

        {NAV_GROUPS.map((group) => (
          <div className="admin-nav-group" key={group.label}>
            <div className="a-nav-label">{group.label}</div>
            <nav className="a-nav" aria-label={group.label}>
              {group.items.map((item) => {
                const active = view === item.view;
                return (
                  <button
                    key={item.view}
                    className={`a-nav-item${active ? ' active' : ''}`}
                    type="button"
                    data-admin-nav={item.view}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => navigate(item.view)}
                  >
                    <Icon name={item.icon} /><span>{item.label}</span>
                    {item.view === 'approvals' && waitingCount > 0 && <span className="a-nav-badge">{waitingCount}</span>}
                  </button>
                );
              })}
            </nav>
          </div>
        ))}

        <div className="a-nav-spacer" />

        <div className="admin-side-foot">
          <div className="admin-side-status">
            <span className={`status-dot${statusTone === '' ? '' : ` ${statusTone}`}`} />
            <span>{statusText}</span>
            {runtime !== undefined && <><span className="dot-sep">·</span><span>Queue {runtime.queueDriver}</span></>}
          </div>
          <div className="admin-side-user">
            <span className="user-avatar" aria-hidden="true">{(userId || 'O').slice(0, 1).toUpperCase()}</span>
            <span className="admin-side-user-text">
              <strong>{userId || 'owner'}</strong>
              <small title={`管理员 · ${userId || 'owner'}`}>管理员</small>
            </span>
            <div className="admin-side-actions">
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

      <main className="admin-main">
        <header className="admin-topbar">
          <button className="icon-btn admin-menu-btn" type="button" onClick={() => setNavOpen(true)} aria-label="打开导航">
            <Icon name="menu" />
          </button>
          <div className="admin-crumb">
            <span>第二自我 Console</span>
            <Icon name="chevron-right" />
            <strong>{VIEW_LABEL[view]}</strong>
          </div>
          <div className="admin-topbar-spacer" />
          <button className="admin-search" type="button" onClick={() => setPaletteOpen(true)} aria-label="搜索页面与操作">
            <Icon name="search" /><span>搜索或跳转</span><span className="kbd">{modKey('K')}</span>
          </button>
          <span className="admin-env">
            <span className={`status-dot${statusTone === '' ? '' : ` ${statusTone}`}`} />
            {overviewQuery.isLoading && overview === undefined ? '状态检查中' : (overviewQuery.isError ? '状态不可用' : (health?.mainAgent === 'ok' ? `${runtimeText} 在线` : `${runtimeText} 异常`))}
          </span>
        </header>

        <div className="view active" data-admin-view={view}>
          <div className="page-scroll" key={view}>
            {view === 'overview' && <OverviewPage onOpenApprovals={selectFromOverview} onNavigate={navigate} />}
            {view === 'approvals' && <ApprovalsPage selectedId={selectedApprovalId} onSelect={setSelectedApprovalId} />}
            {view === 'memory' && <MemoryPage />}
            {view === 'audit' && <AuditPage />}
            {view === 'bots' && <BotsPage />}
            {view === 'settings' && <SettingsPage />}
          </div>
        </div>
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        actions={paletteActions}
        placeholder="搜索页面或操作…"
        ariaLabel="搜索页面或操作"
      />
    </div>
  );
}

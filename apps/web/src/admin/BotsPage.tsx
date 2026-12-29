import { useMemo, useState, type FormEvent, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api';
import { formatDateTime, relativeTime, runtimeLabel } from '../lib/format';
import { EmptyHint, InlineError, PageLoading, Switch } from '../ui/controls';
import { Icon } from '../ui/icons';
import { Overlay } from '../ui/Overlay';
import { useToast } from '../ui/Toast';
import { BOT_TOOL_OPTIONS, errorText } from './shared';

interface BotFormState {
  mode: 'create' | 'edit';
  id: string;
  name: string;
  role: string;
  description: string;
  runtime: string;
  capabilities: string;
  allowedTools: string[];
  timeoutSeconds: string;
  maxConcurrent: string;
  enabled: boolean;
}

function timeoutLabel(ms: number | undefined): string {
  if (ms === undefined) return '—';
  if (ms >= 60_000) return `${Number((ms / 60_000).toFixed(1))} 分钟`;
  return `${Number((ms / 1000).toFixed(1))} 秒`;
}

function defaultTimeoutSeconds(runtime: string): string {
  return runtime === 'dsh' ? '300' : '120';
}

function defaultConcurrency(runtime: string): string {
  return runtime === 'dsh' ? '1' : '2';
}

function botRuntimeConfig(runtime: string): Record<string, unknown> {
  if (runtime === 'dsh') return { provider: 'deepseek-official', model: '' };
  return { model: 'mock:worker' };
}

function botAvatarClass(runtime: string): string {
  if (runtime === 'dsh') return 'bot-dsh';
  if (runtime === 'api') return 'bot-api';
  return 'bot-api';
}

function botAvatarIcon(runtime: string): string {
  if (runtime === 'dsh') return 'globe';
  if (runtime === 'codex') return 'code';
  if (runtime === 'claude-code') return 'eye';
  return 'activity';
}

export function BotsPage(): ReactElement {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [form, setForm] = useState<BotFormState | null>(null);
  const [formError, setFormError] = useState('');
  const botsQuery = useQuery({ queryKey: ['admin-bots'], queryFn: api.listAdminBots, refetchInterval: 20000 });
  const overviewQuery = useQuery({ queryKey: ['admin-overview'], queryFn: api.getAdminOverview });
  const bots = useMemo(() => botsQuery.data ?? [], [botsQuery.data]);
  const counts = overviewQuery.data?.counts;

  const invalidateBots = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin-bots'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-list'] }),
    ]);
  };

  const toggle = useMutation({
    mutationFn: (inputToggle: { id: string; enabled: boolean }) => api.updateBot(inputToggle.id, { enabled: inputToggle.enabled }),
    onSuccess: async (bot, variables) => {
      showToast(variables.enabled ? `已启用 ${bot.name}` : `已停用 ${bot.name}`, variables.enabled ? 'check' : 'info');
      await invalidateBots();
    },
    onError: (caught) => showToast(errorText(caught), 'info'),
  });

  const saveBot = useMutation({
    mutationFn: async (state: BotFormState) => {
      const capabilities = state.capabilities.split(/[,，]/).map((item) => item.trim()).filter((item) => item !== '').slice(0, 20);
      const timeoutMs = Math.round(Number(state.timeoutSeconds) * 1000);
      const maxConcurrent = Number(state.maxConcurrent);
      const limits = {
        ...(Number.isFinite(timeoutMs) && timeoutMs >= 100 ? { timeoutMs: Math.min(timeoutMs, 1_800_000) } : {}),
        ...(Number.isFinite(maxConcurrent) && maxConcurrent >= 1 ? { maxConcurrent: Math.min(Math.round(maxConcurrent), 32) } : {}),
      };
      if (state.mode === 'create') {
        const input: api.BotInput = {
          id: state.id.trim(),
          name: state.name.trim(),
          role: state.role.trim(),
          description: state.description.trim(),
          capabilities,
          runtime: state.runtime,
          runtimeConfig: botRuntimeConfig(state.runtime),
          allowedTools: state.allowedTools,
          limits,
          enabled: state.enabled,
        };
        return api.createBot(input);
      }
      return api.updateBot(state.id, {
        name: state.name.trim(),
        role: state.role.trim(),
        description: state.description.trim(),
        capabilities,
        allowedTools: state.allowedTools,
        limits,
        enabled: state.enabled,
      });
    },
    onSuccess: async (bot, state) => {
      setForm(null);
      setFormError('');
      showToast(state.mode === 'create' ? `Bot ${bot.name} 已创建` : `Bot ${bot.name} 已更新`, 'check');
      await invalidateBots();
    },
    onError: (caught) => setFormError(errorText(caught)),
  });

  const openCreate = (): void => {
    setFormError('');
    setForm({ mode: 'create', id: '', name: '', role: '', description: '', runtime: 'dsh', capabilities: '', allowedTools: ['browser_open', 'browser_snapshot', 'browser_close', 'file_read'], timeoutSeconds: '300', maxConcurrent: '1', enabled: true });
  };

  const openEdit = (bot: api.BotDefinition): void => {
    setFormError('');
    setForm({
      mode: 'edit',
      id: bot.id,
      name: bot.name,
      role: bot.role,
      description: bot.description,
      runtime: bot.runtime,
      capabilities: bot.capabilities.join(', '),
      allowedTools: bot.allowedTools,
      timeoutSeconds: String(Math.round((bot.limits.timeoutMs ?? (bot.runtime === 'dsh' ? 300_000 : 120_000)) / 1000)),
      maxConcurrent: String(bot.limits.maxConcurrent ?? (bot.runtime === 'dsh' ? 1 : 2)),
      enabled: bot.enabled,
    });
  };

  const refresh = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin-bots'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
    ]);
    showToast('Bot 列表已刷新', 'refresh');
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (form === null) return;
    if (form.mode === 'create' && !/^[a-z][a-z0-9-]{1,47}$/.test(form.id.trim())) {
      setFormError('Bot ID 需以小写字母开头，只包含小写字母、数字和短横线（2–48 位）。');
      return;
    }
    if (form.name.trim() === '' || form.role.trim() === '' || form.description.trim() === '') {
      setFormError('请填写名称、职责与描述。');
      return;
    }
    const timeout = Number(form.timeoutSeconds);
    const concurrency = Number(form.maxConcurrent);
    if (!Number.isFinite(timeout) || timeout < 0.1 || timeout > 1800) {
      setFormError('超时时间需在 0.1–1800 秒之间。');
      return;
    }
    if (!Number.isFinite(concurrency) || concurrency < 1 || concurrency > 32) {
      setFormError('最大并发需在 1–32 之间。');
      return;
    }
    saveBot.mutate(form);
  };

  const switchRuntime = (runtime: string): void => {
    if (form === null) return;
    setForm({
      ...form,
      runtime,
      timeoutSeconds: form.timeoutSeconds === defaultTimeoutSeconds(form.runtime) ? defaultTimeoutSeconds(runtime) : form.timeoutSeconds,
      maxConcurrent: form.maxConcurrent === defaultConcurrency(form.runtime) ? defaultConcurrency(runtime) : form.maxConcurrent,
    });
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Bot Fleet</div>
          <h1 className="page-title">Bot 编队</h1>
          <p className="page-sub">为不同的任务选择最合适的专家。每个 Bot 拥有独立的 Runtime、模型与工具权限；所有结果都由 Main 汇总给你。</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-glass" type="button" onClick={() => void refresh()}>
            <Icon name="refresh" />刷新
          </button>
          <button className="btn btn-primary" type="button" onClick={openCreate}>
            <Icon name="plus" />新建 Bot
          </button>
        </div>
      </header>

      {botsQuery.isError && <InlineError message={`读取 Bot 列表失败：${errorText(botsQuery.error)}`} />}
      {botsQuery.isLoading && bots.length === 0 ? (
        <PageLoading label="正在读取 Bot 编队…" />
      ) : (
        <>
          {!botsQuery.isLoading && !botsQuery.isError && bots.length === 0 && (
            <EmptyHint icon="bots" title="还没有注册 Bot">点击右上角“新建 Bot”，为平台添加第一个专家。</EmptyHint>
          )}
          <div className="bot-grid">
            {bots.map((bot) => {
              const busy = toggle.isPending && toggle.variables?.id === bot.id;
              const timeout = bot.limits.timeoutMs;
              const concurrency = bot.limits.maxConcurrent;
              return (
                <article className={`bot-card${bot.enabled ? '' : ' bot-disabled'}`} data-bot-card={bot.id} key={bot.id}>
                  <div className="bot-head">
                    <div className={`bot-avatar-lg ${botAvatarClass(bot.runtime)}`}><Icon name={botAvatarIcon(bot.runtime)} /></div>
                    <div className="bot-head-text">
                      <div className="bot-name">
                        {bot.name}
                        <span className={`badge ${bot.enabled ? 'badge-green' : 'badge-neutral'} bot-enabled-badge`}>{bot.enabled ? '在线' : '已停用'}</span>
                      </div>
                      <div className="bot-role">{bot.role}</div>
                    </div>
                    <Switch checked={bot.enabled} onChange={(next) => toggle.mutate({ id: bot.id, enabled: next })} label={bot.enabled ? `停用 ${bot.name}` : `启用 ${bot.name}`} disabled={busy} />
                  </div>
                  <p className="bot-desc">{bot.description}</p>
                  <div className="bot-divider" />
                  <div className="bot-meta">
                    <span className={`badge ${bot.runtime === 'dsh' ? 'badge-dsh' : 'badge-api'}`}>{runtimeLabel[bot.runtime] ?? bot.runtime}</span>
                    <span className="badge badge-neutral">{bot.model || (bot.runtime === 'dsh' ? '平台默认模型' : '未指定模型')}</span>
                    <span className="badge badge-neutral">超时 {timeoutLabel(timeout)}</span>
                    <span className="badge badge-neutral">并发 {concurrency ?? '—'}</span>
                  </div>
                  <div className="bot-tools">
                    {bot.allowedTools.length === 0 && <span className="tool-chip">无需工具</span>}
                    {bot.allowedTools.map((tool) => <span className="tool-chip" key={tool}>{tool}</span>)}
                  </div>
                  <div className="bot-policy-note"><Icon name="lock" />无长期记忆与审批权 · 仅使用当次 run 的执行机令牌</div>
                  <div className="bot-foot">
                    <div className="bot-stats"><span>ID <b className="mono">{bot.id}</b></span><span>·</span><span>更新于 {relativeTime(bot.updatedAt)}</span></div>
                    <div className="bot-card-actions">
                      <button className="btn btn-glass btn-sm" type="button" onClick={() => openEdit(bot)}>
                        <Icon name="sliders" />配置
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      <div className="bot-roadmap">
        <Icon name="code" />
        <div>
          <strong>Codex 工程师 / Claude 审阅者：规划中。</strong> V1 只启用 DSH 与 API 两种 Runtime；Codex 与 Claude Code 需要独立仓库、CLI 凭据与沙箱边界，将在后续版本接入。当前创建 Bot 时只可选择 DSH 或 API Runtime。
        </div>
      </div>

      <div className="fleet-note">
        <Icon name="shield" />
        <p><strong>所有结果都回到 Main。</strong> Bot 之间不能直接通信，也不能自行派生；每个 Bot 只拿到当次 run 的工具令牌，没有长期记忆、没有审批权。Main 汇总所有结果后，再交给你。当前在线 {counts?.botsEnabled ?? bots.filter((bot) => bot.enabled).length} / {counts?.bots ?? bots.length} 位。</p>
      </div>

      {form !== null && (
        <Overlay open onClose={() => { if (!saveBot.isPending) setForm(null); }} variant="center" panelClass="modal-panel form-panel" labelledBy="bot-form-title">
          <div className="detail-eyebrow" style={{ marginBottom: 8 }}><span className="eyebrow">Bot Fleet</span></div>
          <div className="modal-title" id="bot-form-title">{form.mode === 'create' ? '新建 Bot' : `配置 ${form.name || form.id}`}</div>
          <div className="modal-sub">
            {form.mode === 'create' ? '创建一个一次性专家 Bot。派发时由 Main 汇总结果，Bot 之间不直接通信。' : `配置 ${form.id} 的运行参数、工具权限与启停状态。Runtime 与模型由平台注册表管理。`}
          </div>
          <form onSubmit={submit} style={{ marginTop: 16 }}>
            <div className="form-grid">
              <label className="field">
                <span className="field-label">Bot ID</span>
                <input
                  className="input"
                  value={form.id}
                  onChange={(event) => setForm({ ...form, id: event.target.value })}
                  placeholder="例如 writer-bot"
                  disabled={form.mode === 'edit'}
                  autoComplete="off"
                  spellCheck={false}
                  data-autofocus={form.mode === 'create' ? true : undefined}
                  required
                />
                <span className="form-hint">小写 slug；仅创建时可填写，创建后不可修改。</span>
              </label>
              <label className="field">
                <span className="field-label">Runtime</span>
                {form.mode === 'create' ? (
                  <select className="select" value={form.runtime} onChange={(event) => switchRuntime(event.target.value)}>
                    <option value="dsh">DSH · 0.4.0-rc.2</option>
                    <option value="api">API WorkerRuntime · 回退</option>
                  </select>
                ) : (
                  <input className="input" value={`${runtimeLabel[form.runtime] ?? form.runtime} · ${form.runtime === 'dsh' ? 'DSH' : 'API WorkerRuntime'}`} disabled />
                )}
                <span className="form-hint">{form.runtime === 'dsh' ? 'DSH Runtime；派发需要 BullMQ 队列。' : 'API WorkerRuntime；用于轻量任务与回退。'}</span>
              </label>
              <label className="field">
                <span className="field-label">名称</span>
                <input className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如：资料整理员" data-autofocus={form.mode === 'edit' ? true : undefined} required />
              </label>
              <label className="field">
                <span className="field-label">职责</span>
                <input className="input" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })} placeholder="一句话说明它擅长什么" required />
              </label>
              <label className="field span-2">
                <span className="field-label">描述</span>
                <textarea className="textarea" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="描述这个 Bot 的能力边界、输入与输出，供 Main 决定何时派发。" required />
              </label>
              <label className="field span-2">
                <span className="field-label">能力标签（可选，逗号分隔）</span>
                <input className="input" value={form.capabilities} onChange={(event) => setForm({ ...form, capabilities: event.target.value })} placeholder="research, summarize, travel" />
              </label>
              <div className="field span-2">
                <span className="field-label">允许的工具</span>
                <div className="check-grid">
                  {BOT_TOOL_OPTIONS.map((tool) => {
                    const checked = form.allowedTools.includes(tool);
                    return (
                      <label className={`check-chip${checked ? ' checked' : ''}`} key={tool}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => setForm({
                            ...form,
                            allowedTools: event.target.checked ? [...form.allowedTools, tool] : form.allowedTools.filter((item) => item !== tool),
                          })}
                        />
                        <span>{tool}</span>
                      </label>
                    );
                  })}
                </div>
                <span className="form-hint">只能授予 worker 可调用的非高危工具；高危动作始终由平台审批闸门控制，Bot 无法绕过。</span>
              </div>
              <label className="field">
                <span className="field-label">超时（秒）</span>
                <input className="input" type="number" min="0.1" max="1800" step="0.1" value={form.timeoutSeconds} onChange={(event) => setForm({ ...form, timeoutSeconds: event.target.value })} required />
              </label>
              <label className="field">
                <span className="field-label">最大并发</span>
                <input className="input" type="number" min="1" max="32" step="1" value={form.maxConcurrent} onChange={(event) => setForm({ ...form, maxConcurrent: event.target.value })} required />
              </label>
              <div className="field span-2">
                <div className="bot-form-note">
                  <Icon name="info" />
                  <span>
                    {form.mode === 'create'
                      ? `创建后 Runtime 配置默认为：${form.runtime === 'dsh' ? 'provider=deepseek-official，模型使用平台默认 DSH 模型' : '模型 mock:worker（本地/回退 API Worker）'}。`
                      : 'Runtime、provider 与模型由平台注册表管理，本表单只修改描述、工具权限、限额与启停。'}
                    {' '}所有 Bot 固定 memoryPolicy=none、approvalPolicy=platform-gated。
                  </span>
                </div>
              </div>
              <div className="field span-2">
                <label className="check-chip" style={{ alignSelf: 'flex-start' }}>
                  <input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />
                  <span>创建后立即启用 / 保持启用</span>
                </label>
              </div>
            </div>
            {formError !== '' && <InlineError message={formError} />}
            <div className="form-actions">
              <button className="btn btn-ghost" type="button" onClick={() => setForm(null)} disabled={saveBot.isPending}>取消</button>
              <button className="btn btn-primary" type="submit" disabled={saveBot.isPending}>
                {saveBot.isPending ? '正在保存…' : (form.mode === 'create' ? '创建 Bot' : '保存配置')}
              </button>
            </div>
          </form>
        </Overlay>
      )}
    </div>
  );
}

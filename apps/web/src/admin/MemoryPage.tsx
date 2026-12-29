import { useEffect, useMemo, useState, type FormEvent, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api';
import {
  factSourceLabel,
  formatDateTime,
  projectProgress,
  projectStatusLabel,
  relativeTime,
  topicClass,
  topicLabel,
  topicOptions,
} from '../lib/format';
import { ConfirmDialog, EmptyHint, InlineError, PageLoading, Segmented } from '../ui/controls';
import { Icon } from '../ui/icons';
import { Overlay } from '../ui/Overlay';
import { useToast } from '../ui/Toast';
import { errorText } from './shared';

type TopicFilter = 'all' | (typeof topicOptions)[number]['value'];

interface FactFormState {
  mode: 'create' | 'edit';
  id?: string;
  topic: string;
  content: string;
  priority: string;
  validUntil: string;
}

interface ProjectFormState {
  mode: 'create';
  title: string;
  goal: string;
}

const topicFilterOptions: ReadonlyArray<{ value: TopicFilter; label: string }> = [
  { value: 'all', label: '全部' },
  ...topicOptions.map((topic) => ({ value: topic.value, label: topic.label })),
];

function toDateInput(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function priorityDots(priority: number): number {
  return Math.max(1, Math.min(5, Math.round(priority / 2)));
}

export function MemoryPage(): ReactElement {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [topic, setTopic] = useState<TopicFilter>('all');
  const [selectedFact, setSelectedFact] = useState<api.Fact | undefined>(undefined);
  const [factForm, setFactForm] = useState<FactFormState | null>(null);
  const [factError, setFactError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<api.Fact | undefined>(undefined);
  const [projectForm, setProjectForm] = useState<ProjectFormState | null>(null);
  const [projectError, setProjectError] = useState('');
  const [projectBusyId, setProjectBusyId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 260);
    return () => window.clearTimeout(timer);
  }, [query]);

  const overviewQuery = useQuery({ queryKey: ['admin-overview'], queryFn: api.getAdminOverview });
  const factsQuery = useQuery({
    queryKey: ['facts', debouncedQuery, topic],
    queryFn: () => api.listFacts({ ...(debouncedQuery !== '' ? { q: debouncedQuery } : {}), ...(topic !== 'all' ? { topic } : {}), limit: 50 }),
  });
  const projectsQuery = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const facts = useMemo(() => factsQuery.data ?? [], [factsQuery.data]);
  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const counts = overviewQuery.data?.counts;

  const invalidateMemory = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['facts'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-list'] }),
    ]);
  };

  const saveFact = useMutation({
    mutationFn: async (state: FactFormState) => {
      const payload = {
        topic: state.topic,
        content: state.content.trim(),
        priority: Number(state.priority),
        validUntil: state.validUntil === '' ? null : new Date(`${state.validUntil}T23:59:59`).toISOString(),
      };
      return state.mode === 'create' ? api.createFact(payload) : api.updateFact(state.id ?? '', payload);
    },
    onSuccess: async () => {
      setFactForm(null);
      setFactError('');
      showToast(factForm?.mode === 'edit' ? '记忆已更新' : '记忆已新增', 'check');
      await invalidateMemory();
    },
    onError: (caught) => {
      setFactError(errorText(caught));
    },
  });

  const removeFact = useMutation({
    mutationFn: (id: string) => api.deleteFact(id),
    onSuccess: async () => {
      setDeleteTarget(undefined);
      showToast('记忆已删除', 'trash');
      await invalidateMemory();
    },
    onError: (caught) => showToast(errorText(caught), 'info'),
  });

  const createProject = useMutation({
    mutationFn: (state: ProjectFormState) => api.createProject({ title: state.title.trim(), goal: state.goal.trim() }),
    onSuccess: async () => {
      setProjectForm(null);
      setProjectError('');
      showToast('项目已创建', 'check');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-list'] }),
      ]);
    },
    onError: (caught) => setProjectError(errorText(caught)),
  });

  const changeProjectStatus = async (project: api.Project, status: string): Promise<void> => {
    setProjectBusyId(project.id);
    try {
      await api.updateProject(project.id, { status, reason: 'manual console change' });
      showToast(`项目已${projectStatusLabel[status] ?? status}`, 'check');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-list'] }),
      ]);
    } catch (caught) {
      showToast(errorText(caught), 'info');
    } finally {
      setProjectBusyId(null);
    }
  };

  const openFactEdit = (fact: api.Fact): void => {
    setSelectedFact(undefined);
    setFactError('');
    setFactForm({ mode: 'edit', id: fact.id, topic: fact.topic, content: fact.content, priority: String(fact.priority), validUntil: toDateInput(fact.validUntil) });
  };

  const openFactCreate = (): void => {
    setFactError('');
    setFactForm({ mode: 'create', topic: 'preference', content: '', priority: '5', validUntil: '' });
  };

  const submitFact = (event: FormEvent): void => {
    event.preventDefault();
    if (factForm === null) return;
    if (factForm.content.trim() === '') {
      setFactError('请填写记忆内容');
      return;
    }
    saveFact.mutate(factForm);
  };

  const submitProject = (event: FormEvent): void => {
    event.preventDefault();
    if (projectForm === null) return;
    if (projectForm.title.trim() === '' || projectForm.goal.trim() === '') {
      setProjectError('请填写项目标题和目标');
      return;
    }
    createProject.mutate(projectForm);
  };

  const refresh = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['facts'] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] }),
    ]);
    showToast('记忆数据已刷新', 'refresh');
  };

  const factsCount = counts?.facts;
  const filtered = debouncedQuery !== '' || topic !== 'all';

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Memory</div>
          <h1 className="page-title">记忆</h1>
          <p className="page-sub">你告诉过我的事、你的偏好与长期目标。只有 Main 可以写入、更正与删除它们；这里负责查看、检索、修正与追溯。</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-glass" type="button" onClick={() => void refresh()}>
            <Icon name="refresh" />刷新
          </button>
          <button className="btn btn-primary" type="button" onClick={openFactCreate}>
            <Icon name="plus" />新建记忆
          </button>
        </div>
      </header>

      <div className="stat-row">
        <div className="stat-card">
          <div className="stat-top"><span className="stat-label">长期事实</span><Icon name="book" /></div>
          <div className="stat-num">{factsCount ?? '—'}<small>条</small></div>
          <div className="stat-foot">仅 Main 可写入与修改</div>
        </div>
        <div className="stat-card">
          <div className="stat-top"><span className="stat-label">活跃项目</span><Icon name="layers" /></div>
          <div className="stat-num">{counts?.projectsActive ?? '—'}<small>个</small></div>
          <div className="stat-foot">共 {counts?.projects ?? '—'} 个持续项目</div>
        </div>
        <div className="stat-card">
          <div className="stat-top"><span className="stat-label">当前筛选</span><Icon name="sparkle" /></div>
          <div className="stat-num">{factsQuery.isLoading ? '…' : facts.length}<small>条</small></div>
          <div className="stat-foot">{filtered ? '按关键词 / 主题筛选' : '最多展示最近 50 条'}</div>
        </div>
        <div className="stat-card principle">
          <div className="stat-top"><span className="stat-label">写入原则</span><Icon name="shield" /></div>
          <div className="principle-title"><Icon name="lock" />只由 Main 写入</div>
          <div className="stat-foot">每条记忆都可追溯、可纠正、可删除。</div>
        </div>
      </div>

      <div className="toolbar">
        <label className="search-field">
          <Icon name="search" />
          <input
            type="search"
            placeholder="搜索记忆内容、主题或偏好…"
            aria-label="搜索记忆"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Segmented<TopicFilter> value={topic} options={topicFilterOptions} onChange={setTopic} ariaLabel="按主题筛选" />
      </div>

      <div className="memory-summary">
        {factsQuery.isLoading && <span>正在读取记忆…</span>}
        {!factsQuery.isLoading && (
          <span>
            {filtered ? <>筛选出 <strong>{facts.length}</strong> 条</> : <>显示 <strong>{facts.length}</strong> 条</>}
            {factsCount !== undefined && factsCount > facts.length && <> · 共 {factsCount} 条</>}
            {factsCount !== undefined && factsCount > 50 && <> · 最多展示最近 50 条</>}
          </span>
        )}
      </div>

      {factsQuery.isError && <InlineError message={`读取记忆失败：${errorText(factsQuery.error)}`} />}
      {factsQuery.isLoading && facts.length === 0 && <PageLoading label="正在读取长期记忆…" />}
      {!factsQuery.isLoading && !factsQuery.isError && facts.length === 0 && (
        <div className="memory-empty">
          <Icon name="search" />
          <div>{filtered ? '没有找到匹配的记忆。试试别的关键词，或清除筛选。' : '还没有长期记忆。可以点击“新建记忆”手动补充。'}</div>
        </div>
      )}
      {facts.length > 0 && (
        <div className="memory-grid">
          {facts.map((fact) => (
            <button className="memory-card" type="button" key={fact.id} onClick={() => setSelectedFact(fact)}>
              <div className="memory-top">
                <span className={`topic-pill ${topicClass(fact.topic)}`}>{topicLabel(fact.topic)}</span>
                <span className="priority-dots" aria-label={`优先级 ${fact.priority} / 10`} title={`优先级 ${fact.priority} / 10`}>
                  {Array.from({ length: 5 }, (_, index) => <i key={index} className={index < priorityDots(fact.priority) ? 'on' : ''} />)}
                </span>
              </div>
              <div className="memory-content">{fact.content}</div>
              <div className="memory-foot">
                <span className="memory-source"><Icon name={fact.source === 'manual' ? 'check' : 'refresh'} />{factSourceLabel(fact.source)}</span>
                <span className="tiny-dot" /><span>{relativeTime(fact.updatedAt)}</span>
                <span className="used">{fact.validUntil ? `有效至 ${formatDateTime(fact.validUntil)}` : '长期有效'}</span>
              </div>
            </button>
          ))}
        </div>
      )}

      <section className="projects-section">
        <div className="section-head">
          <div className="section-title">持续项目 <span className="count">{projects.length}</span></div>
          <button className="btn btn-glass btn-sm" type="button" onClick={() => { setProjectError(''); setProjectForm({ mode: 'create', title: '', goal: '' }); }}>
            <Icon name="plus" />新建项目
          </button>
        </div>
        {projectsQuery.isLoading && projects.length === 0 && <PageLoading label="正在读取持续项目…" />}
        {projectsQuery.isError && <InlineError message={`读取项目失败：${errorText(projectsQuery.error)}`} />}
        {!projectsQuery.isLoading && !projectsQuery.isError && projects.length === 0 && (
          <EmptyHint icon="layers" title="还没有持续项目">把跨对话的目标交给第二自我持续跟进。</EmptyHint>
        )}
        {projects.length > 0 && (
          <div className="project-grid">
            {projects.map((project) => {
              const progress = projectProgress(project);
              const status = project.status;
              const busy = projectBusyId === project.id;
              return (
                <div className={`project-card ${status}`} key={project.id}>
                  <div className="project-top">
                    <span className={`project-status ${status}`}>
                      <span className={`status-dot${status === 'active' ? '' : status === 'paused' ? ' gray' : ' gray'}`} />{projectStatusLabel[status] ?? status}
                    </span>
                    <span className="project-updated">更新于 {relativeTime(project.updatedAt)}</span>
                  </div>
                  <div className="project-title">{project.title}</div>
                  <div className="project-goal">{project.goal}</div>
                  <div className="project-meta">
                    {progress !== null && (
                      <>
                        <span>进度 {progress}%</span>
                        <span className="project-progress"><i style={{ width: `${progress}%` }} /></span>
                      </>
                    )}
                    {progress === null && <span>创建于 {formatDateTime(project.createdAt)}</span>}
                  </div>
                  <div className="project-actions">
                    {status !== 'active' && <button className="text-btn" type="button" disabled={busy} onClick={() => void changeProjectStatus(project, 'active')}>激活</button>}
                    {status !== 'paused' && <button className="text-btn" type="button" disabled={busy} onClick={() => void changeProjectStatus(project, 'paused')}>暂停</button>}
                    {status !== 'archived' && <button className="text-btn" type="button" disabled={busy} onClick={() => void changeProjectStatus(project, 'archived')}>归档</button>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {selectedFact !== undefined && (
        <Overlay open onClose={() => setSelectedFact(undefined)} variant="sheet" panelClass="sheet" labelledBy="fact-sheet-title">
          <div className="sheet-head">
            <div className="sheet-head-text">
              <div className="sheet-eyebrow">Memory</div>
              <div className="sheet-title" id="fact-sheet-title">{topicLabel(selectedFact.topic)} · 记忆</div>
            </div>
            <button className="sheet-close" type="button" onClick={() => setSelectedFact(undefined)} aria-label="关闭"><Icon name="x" /></button>
          </div>
          <div className="sheet-body">
            <div className="sheet-quote">{selectedFact.content}</div>
            <div>
              <div className="sheet-section-label">记忆详情</div>
              <div className="sheet-card">
                <div className="sheet-row"><span className="k">主题</span><span className="v">{topicLabel(selectedFact.topic)}</span></div>
                <div className="sheet-row"><span className="k">来源</span><span className="v">{factSourceLabel(selectedFact.source)}</span></div>
                <div className="sheet-row"><span className="k">优先级</span><span className="v">{selectedFact.priority} / 10</span></div>
                <div className="sheet-row"><span className="k">有效期</span><span className="v">{selectedFact.validUntil ? formatDateTime(selectedFact.validUntil) : '长期有效'}</span></div>
                <div className="sheet-row"><span className="k">创建时间</span><span className="v">{formatDateTime(selectedFact.createdAt)}</span></div>
                <div className="sheet-row"><span className="k">更新时间</span><span className="v">{formatDateTime(selectedFact.updatedAt)}</span></div>
              </div>
            </div>
            <div className="sheet-actions">
              <button className="btn btn-primary btn-sm" type="button" onClick={() => openFactEdit(selectedFact)}><Icon name="edit" />编辑记忆</button>
              <button className="btn btn-ghost btn-sm" type="button" style={{ color: 'var(--red)' }} onClick={() => { setSelectedFact(undefined); setDeleteTarget(selectedFact); }}>
                <Icon name="trash" />删除
              </button>
            </div>
            <p className="ctx-sheet-note">记忆的写操作由 Orchestrator 转发给 Main，再由 Main 写入 Memory；每次修改与删除都会写入审计。</p>
          </div>
        </Overlay>
      )}

      {factForm !== null && (
        <Overlay open onClose={() => { if (!saveFact.isPending) setFactForm(null); }} variant="center" panelClass="modal-panel form-panel" labelledBy="fact-form-title">
          <div className="detail-eyebrow" style={{ marginBottom: 8 }}>
            <span className="eyebrow">Memory</span>
          </div>
          <div className="modal-title" id="fact-form-title">{factForm.mode === 'create' ? '新建一条记忆' : '编辑记忆'}</div>
          <div className="modal-sub">内容会作为长期事实保存，并在后续对话中被 Main 参考。</div>
          <form onSubmit={submitFact} style={{ marginTop: 16 }}>
            <div className="form-grid">
              <label className="field">
                <span className="field-label">主题</span>
                <select className="select" value={factForm.topic} onChange={(event) => setFactForm({ ...factForm, topic: event.target.value })}>
                  {topicOptions.map((option) => <option key={option.value} value={option.value}>{option.label}（{option.en}）</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field-label">优先级</span>
                <select className="select" value={factForm.priority} onChange={(event) => setFactForm({ ...factForm, priority: event.target.value })}>
                  {Array.from({ length: 10 }, (_, index) => <option key={index + 1} value={String(index + 1)}>{index + 1} / 10</option>)}
                </select>
              </label>
              <label className="field span-2">
                <span className="field-label">记忆内容</span>
                <textarea
                  className="textarea"
                  value={factForm.content}
                  onChange={(event) => setFactForm({ ...factForm, content: event.target.value })}
                  placeholder="例如：回答时先给结论，再给必要的补充。"
                  autoFocus
                  data-autofocus
                  required
                />
              </label>
              <label className="field span-2">
                <span className="field-label">有效期（可选）</span>
                <input className="input" type="date" value={factForm.validUntil} onChange={(event) => setFactForm({ ...factForm, validUntil: event.target.value })} />
                <span className="form-hint">留空表示长期有效；到期后 Main 将不再参考这条记忆。</span>
              </label>
            </div>
            {factError !== '' && <InlineError message={factError} />}
            <div className="form-actions">
              <button className="btn btn-ghost" type="button" onClick={() => setFactForm(null)} disabled={saveFact.isPending}>取消</button>
              <button className="btn btn-primary" type="submit" disabled={saveFact.isPending || factForm.content.trim() === ''}>
                {saveFact.isPending ? '正在保存…' : (factForm.mode === 'create' ? '保存记忆' : '保存修改')}
              </button>
            </div>
          </form>
        </Overlay>
      )}

      {projectForm !== null && (
        <Overlay open onClose={() => { if (!createProject.isPending) setProjectForm(null); }} variant="center" panelClass="modal-panel form-panel" labelledBy="project-form-title">
          <div className="detail-eyebrow" style={{ marginBottom: 8 }}><span className="eyebrow">Project</span></div>
          <div className="modal-title" id="project-form-title">新建持续项目</div>
          <div className="modal-sub">持续项目用于承载跨对话的目标、约束与进展，由 Main 在后续对话中参考。</div>
          <form onSubmit={submitProject} style={{ marginTop: 16 }}>
            <div className="form-grid">
              <label className="field span-2">
                <span className="field-label">项目标题</span>
                <input className="input" value={projectForm.title} onChange={(event) => setProjectForm({ ...projectForm, title: event.target.value })} placeholder="例如：云南 5 天慢旅行" autoFocus data-autofocus required />
              </label>
              <label className="field span-2">
                <span className="field-label">项目目标</span>
                <textarea className="textarea" value={projectForm.goal} onChange={(event) => setProjectForm({ ...projectForm, goal: event.target.value })} placeholder="描述想在项目里达成的结果" required />
              </label>
            </div>
            {projectError !== '' && <InlineError message={projectError} />}
            <div className="form-actions">
              <button className="btn btn-ghost" type="button" onClick={() => setProjectForm(null)} disabled={createProject.isPending}>取消</button>
              <button className="btn btn-primary" type="submit" disabled={createProject.isPending || projectForm.title.trim() === '' || projectForm.goal.trim() === ''}>
                {createProject.isPending ? '正在创建…' : '创建项目'}
              </button>
            </div>
          </form>
        </Overlay>
      )}

      <ConfirmDialog
        open={deleteTarget !== undefined}
        title="删除这条长期记忆？"
        description={deleteTarget === undefined ? '' : `“${deleteTarget.content}” 将被永久删除，Main 在后续对话中将不再参考它。此操作会写入审计。`}
        confirmLabel="确认删除"
        danger
        loading={removeFact.isPending}
        onConfirm={() => { if (deleteTarget !== undefined) removeFact.mutate(deleteTarget.id); }}
        onClose={() => { if (!removeFact.isPending) setDeleteTarget(undefined); }}
      />
    </div>
  );
}

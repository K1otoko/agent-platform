import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Input,
  Message,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from '@arco-design/web-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from './api';

const topicOptions = [
  { label: '偏好 preference', value: 'preference' },
  { label: '旅行 travel', value: 'travel' },
  { label: '购物 shopping', value: 'shopping' },
  { label: '规则 rule', value: 'rule' },
  { label: '风险策略 risk_policy', value: 'risk_policy' },
  { label: '资料 profile', value: 'profile' },
];

const statusColor: Record<string, string> = {
  queued: 'gray',
  pending: 'orange',
  approved: 'blue',
  rejected: 'red',
  expired: 'gray',
  consumed: 'green',
};

const statusLabel: Record<string, string> = {
  queued: '排队中',
  pending: '待审批',
  approved: '已批准',
  rejected: '已拒绝',
  expired: '已过期',
  consumed: '已执行',
};

const stageLabel: Record<string, string> = {
  thinking: 'Main 思考中…',
  worker: 'Worker 执行中…',
  approval: '已创建审批工单',
  done: '完成',
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败';
}

function pretty(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function LoginPage({ onLogin }: { onLogin: (token: string, userId: string) => void }): ReactElement {
  const [userId, setUserId] = useState('owner');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const submit = async (): Promise<void> => {
    if (password === '') {
      setError('请输入密码');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await api.login(userId.trim(), password);
      api.saveSession(result.token, result.userId);
      onLogin(result.token, result.userId);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-wrap">
      <Card style={{ width: 380 }} title="个人 Agent 平台">
        <div className="stack">
          <Input addBefore="用户" value={userId} onChange={setUserId} placeholder="owner" />
          <Input.Password
            value={password}
            onChange={setPassword}
            placeholder="密码"
            onPressEnter={() => void submit()}
          />
          {error !== '' && <Alert type="error" content={error} />}
          <Button type="primary" long loading={loading} onClick={() => void submit()}>
            登录
          </Button>
        </div>
      </Card>
    </div>
  );
}

function ChatPage({ onOpenApprovals }: { onOpenApprovals: () => void }): ReactElement {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState('');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState('');
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [approvalNotice, setApprovalNotice] = useState('');
  const [traceId, setTraceId] = useState('');

  const conversations = useQuery({ queryKey: ['conversations'], queryFn: api.listConversations });
  const messages = useQuery({
    queryKey: ['messages', selectedId],
    queryFn: () => api.listMessages(selectedId),
    enabled: selectedId !== '',
  });

  useEffect(() => {
    const list = conversations.data ?? [];
    if (selectedId === '' && list.length > 0) setSelectedId(list[0]?.id ?? '');
  }, [conversations.data, selectedId]);

  const newConversation = useMutation({
    mutationFn: () => api.createConversation(),
    onSuccess: async (conversation) => {
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      setSelectedId(conversation.id);
      setStreaming('');
      setError('');
    },
    onError: (caught) => Message.error(errorText(caught)),
  });

  const send = async (): Promise<void> => {
    const text = input.trim();
    if (text === '' || selectedId === '' || sending) return;
    setSending(true);
    setInput('');
    setError('');
    setStreaming('');
    setApprovalNotice('');
    setStage('thinking');
    setTraceId('');
    try {
      const result = await api.postMessage(selectedId, text);
      setTraceId(result.traceId);
      await queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
      await api.streamTurn(result.streamUrl, (event) => {
        if (event.type === 'delta') setStreaming((previous) => previous + event.text);
        else if (event.type === 'status') setStage(event.stage);
        else if (event.type === 'approval') {
          setApprovalNotice(event.approvalId);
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
      setStage('');
    } finally {
      await queryClient.invalidateQueries({ queryKey: ['messages', selectedId] });
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      await queryClient.invalidateQueries({ queryKey: ['approvals'] });
      setStreaming('');
      setSending(false);
    }
  };

  return (
    <div className="chat-layout">
      <div className="chat-sidebar stack">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong>会话</strong>
          <Button size="small" type="primary" loading={newConversation.isPending} onClick={() => newConversation.mutate()}>
            新建
          </Button>
        </div>
        {(conversations.data ?? []).map((conversation) => (
          <div
            key={conversation.id}
            className={`conversation-item ${conversation.id === selectedId ? 'active' : ''}`}
            onClick={() => {
              setSelectedId(conversation.id);
              setError('');
              setStreaming('');
              setApprovalNotice('');
            }}
          >
            <div>{conversation.title ?? '未命名会话'}</div>
            <div className="muted">{new Date(conversation.updatedAt).toLocaleString()}</div>
          </div>
        ))}
        {(conversations.data ?? []).length === 0 && (
          <div className="muted">还没有会话，点击“新建”开始。</div>
        )}
      </div>
      <div className="chat-main stack">
        <div className="messages">
          {selectedId === '' && <div className="muted">请选择或新建一个会话。</div>}
          {(messages.data ?? []).map((message) => (
            <div key={message.id} className={`message ${message.role}`}>
              <div className="message-role">{message.role === 'user' ? '你' : message.role === 'assistant' ? 'Main Agent' : message.role}</div>
              <div className="message-bubble">{message.content}</div>
            </div>
          ))}
          {streaming !== '' && (
            <div className="message assistant">
              <div className="message-role">Main Agent（流式中）</div>
              <div className="message-bubble">{streaming}</div>
            </div>
          )}
          {sending && streaming === '' && stage !== '' && stage !== 'done' && (
            <div className="muted">{stageLabel[stage] ?? stage}</div>
          )}
        </div>
        {stage !== '' && sending && <div className="muted">{stageLabel[stage] ?? stage}</div>}
        {traceId !== '' && <div className="muted">traceId: {traceId}（可在“审计”页查看调用链）</div>}
        {error !== '' && <Alert type="error" content={error} />}
        {approvalNotice !== '' && (
          <Alert
            type="warning"
            content={
              <span>
                已创建审批工单 {approvalNotice}，未批准前不会执行。
                <Button size="mini" type="primary" style={{ marginLeft: 8 }} onClick={onOpenApprovals}>
                  去审批
                </Button>
              </span>
            }
          />
        )}
        <div className="composer">
          <Input.TextArea
            value={input}
            onChange={setInput}
            placeholder="输入消息，例如：记住我不爱早起 / 做一份云南旅游攻略"
            autoSize={{ minRows: 2, maxRows: 5 }}
            disabled={selectedId === '' || sending}
          />
          <Button type="primary" loading={sending} disabled={selectedId === '' || input.trim() === ''} onClick={() => void send()}>
            发送
          </Button>
        </div>
      </div>
    </div>
  );
}

function ApprovalsPage(): ReactElement {
  const queryClient = useQueryClient();
  const approvals = useQuery({ queryKey: ['approvals'], queryFn: api.listApprovals, refetchInterval: 5000 });
  const decide = useMutation({
    mutationFn: (input: { id: string; decision: 'approve' | 'reject' }) => api.decideApproval(input.id, input.decision),
    onSuccess: async (approval) => {
      Message.success(`工单已更新：${statusLabel[approval.status] ?? approval.status}`);
      await queryClient.invalidateQueries({ queryKey: ['approvals'] });
    },
    onError: (caught) => Message.error(errorText(caught)),
  });

  return (
    <div className="card-panel stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 className="section-title">审批工单</h2>
        <Button size="small" onClick={() => void approvals.refetch()}>刷新</Button>
      </div>
      <Alert type="info" content="高风险动作只有在用户批准后才会由 Orchestrator 通过 MCP 执行；每张工单只能消费一次。" />
      <Table
        rowKey="approvalId"
        loading={approvals.isLoading}
        pagination={false}
        data={approvals.data ?? []}
        columns={[
          {
            title: '摘要',
            dataIndex: 'summary',
            width: 260,
            render: (_: unknown, record: api.Approval) => (
              <div>
                <div>{record.summary}</div>
                <div className="muted">{record.approvalId}</div>
                {record.targetUrl && <div className="muted">{record.targetUrl}</div>}
                {record.screenshotUrl && <div><a href={record.screenshotUrl} target="_blank" rel="noreferrer">查看截图</a></div>}
              </div>
            ),
          },
          {
            title: '动作 / 工具',
            width: 170,
            render: (_: unknown, record: api.Approval) => (
              <div>
                <Tag color="red">{record.riskLevel}</Tag>
                <div>{record.actionType}</div>
                <div className="muted">{record.tool}</div>
              </div>
            ),
          },
          {
            title: '参数（脱敏）',
            width: 240,
            render: (_: unknown, record: api.Approval) => <div className="json-cell">{pretty(record.args)}</div>,
          },
          {
            title: '状态',
            width: 110,
            render: (_: unknown, record: api.Approval) => (
              <div>
                <Tag color={statusColor[record.status] ?? 'gray'}>{statusLabel[record.status] ?? record.status}</Tag>
                <div className="muted">{record.expiresAt ? `过期 ${new Date(record.expiresAt).toLocaleTimeString()}` : ''}</div>
              </div>
            ),
          },
          {
            title: '执行结果',
            width: 240,
            render: (_: unknown, record: api.Approval) => (
              <div className="json-cell">{record.executionResult ? pretty(record.executionResult) : (record.lastError ?? '—')}</div>
            ),
          },
          {
            title: '操作',
            width: 150,
            fixed: 'right',
            render: (_: unknown, record: api.Approval) =>
              record.status === 'pending' ? (
                <Space>
                  <Button
                    size="small"
                    type="primary"
                    loading={decide.isPending && decide.variables?.id === record.approvalId}
                    onClick={() => decide.mutate({ id: record.approvalId, decision: 'approve' })}
                  >
                    通过
                  </Button>
                  <Button
                    size="small"
                    status="danger"
                    loading={decide.isPending && decide.variables?.id === record.approvalId}
                    onClick={() => decide.mutate({ id: record.approvalId, decision: 'reject' })}
                  >
                    拒绝
                  </Button>
                </Space>
              ) : (
                <span className="muted">无</span>
              ),
          },
        ]}
      />
    </div>
  );
}

function FactsPanel(): ReactElement {
  const queryClient = useQueryClient();
  const facts = useQuery({ queryKey: ['facts'], queryFn: api.listFacts });
  const [content, setContent] = useState('');
  const [topic, setTopic] = useState('preference');
  const [priority, setPriority] = useState('5');
  const [editing, setEditing] = useState<api.Fact | undefined>(undefined);
  const [editContent, setEditContent] = useState('');
  const [editTopic, setEditTopic] = useState('preference');
  const [editPriority, setEditPriority] = useState('5');

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['facts'] });
  };
  const create = useMutation({
    mutationFn: () => api.createFact({ topic, content: content.trim(), priority: Number(priority) }),
    onSuccess: async () => {
      Message.success('已新增记忆');
      setContent('');
      await refresh();
    },
    onError: (caught) => Message.error(errorText(caught)),
  });
  const update = useMutation({
    mutationFn: () => api.updateFact(editing?.id ?? '', { topic: editTopic, content: editContent.trim(), priority: Number(editPriority) }),
    onSuccess: async () => {
      Message.success('已更新记忆');
      setEditing(undefined);
      await refresh();
    },
    onError: (caught) => Message.error(errorText(caught)),
  });

  const openEdit = (fact: api.Fact): void => {
    setEditing(fact);
    setEditContent(fact.content);
    setEditTopic(fact.topic);
    setEditPriority(String(fact.priority));
  };
  const remove = async (id: string): Promise<void> => {
    try {
      await api.deleteFact(id);
      Message.success('已删除记忆');
      await refresh();
    } catch (caught) {
      Message.error(errorText(caught));
    }
  };

  return (
    <div className="card-panel stack">
      <h2 className="section-title">长期事实（user_fact）</h2>
      <div className="row">
        <Select
          style={{ width: 190 }}
          value={topic}
          options={topicOptions}
          onChange={(value) => setTopic(String(value))}
        />
        <Select
          style={{ width: 100 }}
          value={priority}
          options={Array.from({ length: 10 }, (_, index) => ({ label: String(index + 1), value: String(index + 1) }))}
          onChange={(value) => setPriority(String(value))}
        />
        <Input
          style={{ flex: 1, minWidth: 280 }}
          value={content}
          onChange={setContent}
          placeholder="手动新增一条事实，例如：我不爱早起"
          onPressEnter={() => content.trim() !== '' && create.mutate()}
        />
        <Button type="primary" loading={create.isPending} disabled={content.trim() === ''} onClick={() => create.mutate()}>
          新增
        </Button>
      </div>
      <Table
        rowKey="id"
        loading={facts.isLoading}
        pagination={false}
        data={facts.data ?? []}
        columns={[
          { title: '内容', dataIndex: 'content' },
          { title: '主题', dataIndex: 'topic', width: 120 },
          { title: '来源', dataIndex: 'source', width: 90 },
          { title: '优先级', dataIndex: 'priority', width: 90 },
          {
            title: '有效期',
            width: 180,
            render: (_: unknown, record: api.Fact) => (record.validUntil ? new Date(record.validUntil).toLocaleString() : '永久'),
          },
          {
            title: '操作',
            width: 140,
            render: (_: unknown, record: api.Fact) => (
              <Space>
                <Button size="mini" onClick={() => openEdit(record)}>编辑</Button>
                <Button size="mini" status="danger" onClick={() => void remove(record.id)}>删除</Button>
              </Space>
            ),
          },
        ]}
      />
      <Modal
        title="编辑事实"
        visible={editing !== undefined}
        onCancel={() => setEditing(undefined)}
        onOk={() => update.mutate()}
        confirmLoading={update.isPending}
        okText="保存"
        cancelText="取消"
      >
        <div className="stack">
          <Select value={editTopic} options={topicOptions} onChange={(value) => setEditTopic(String(value))} />
          <Select
            value={editPriority}
            options={Array.from({ length: 10 }, (_, index) => ({ label: String(index + 1), value: String(index + 1) }))}
            onChange={(value) => setEditPriority(String(value))}
          />
          <Input.TextArea value={editContent} onChange={setEditContent} autoSize={{ minRows: 3 }} />
        </div>
      </Modal>
    </div>
  );
}

function ProjectsPanel(): ReactElement {
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['projects'] });
  };
  const create = useMutation({
    mutationFn: () => api.createProject({ title: title.trim(), goal: goal.trim() }),
    onSuccess: async () => {
      Message.success('已创建项目');
      setTitle('');
      setGoal('');
      await refresh();
    },
    onError: (caught) => Message.error(errorText(caught)),
  });
  const changeStatus = async (id: string, status: string): Promise<void> => {
    try {
      await api.updateProject(id, { status, reason: 'manual ui change' });
      Message.success('已更新项目状态');
      await refresh();
    } catch (caught) {
      Message.error(errorText(caught));
    }
  };
  return (
    <div className="card-panel stack">
      <h2 className="section-title">持续项目（user_project）</h2>
      <div className="row">
        <Input style={{ width: 200 }} value={title} onChange={setTitle} placeholder="项目标题" />
        <Input style={{ flex: 1, minWidth: 260 }} value={goal} onChange={setGoal} placeholder="项目目标" />
        <Button
          type="primary"
          loading={create.isPending}
          disabled={title.trim() === '' || goal.trim() === ''}
          onClick={() => create.mutate()}
        >
          新建项目
        </Button>
      </div>
      <Table
        rowKey="id"
        loading={projects.isLoading}
        pagination={false}
        data={projects.data ?? []}
        columns={[
          { title: '标题', dataIndex: 'title', width: 180 },
          { title: '目标', dataIndex: 'goal' },
          {
            title: '状态',
            width: 100,
            render: (_: unknown, record: api.Project) => <Tag color={record.status === 'active' ? 'green' : 'gray'}>{record.status}</Tag>,
          },
          {
            title: '操作',
            width: 260,
            render: (_: unknown, record: api.Project) => (
              <Space>
                <Button size="mini" onClick={() => void changeStatus(record.id, 'active')}>激活</Button>
                <Button size="mini" onClick={() => void changeStatus(record.id, 'paused')}>暂停</Button>
                <Button size="mini" onClick={() => void changeStatus(record.id, 'archived')}>归档</Button>
              </Space>
            ),
          },
        ]}
      />
    </div>
  );
}

function MemoryPage(): ReactElement {
  return (
    <div className="stack">
      <FactsPanel />
      <ProjectsPanel />
    </div>
  );
}

function AuditPage(): ReactElement {
  const [input, setInput] = useState('');
  const [traceId, setTraceId] = useState('');
  const logs = useQuery({
    queryKey: ['audit', traceId],
    queryFn: () => api.fetchAudit(traceId),
    enabled: traceId !== '',
  });
  return (
    <div className="card-panel stack">
      <h2 className="section-title">调用链审计</h2>
      <div className="row">
        <Input
          style={{ flex: 1, minWidth: 280 }}
          value={input}
          onChange={setInput}
          placeholder="输入 traceId，例如 tr_..."
          onPressEnter={() => setTraceId(input.trim())}
        />
        <Button type="primary" disabled={input.trim() === ''} onClick={() => setTraceId(input.trim())}>查询</Button>
      </div>
      {logs.isError && <Alert type="error" content={errorText(logs.error)} />}
      <Table
        rowKey="id"
        loading={logs.isFetching}
        pagination={false}
        data={logs.data ?? []}
        columns={[
          { title: '时间', width: 190, render: (_: unknown, record: api.AuditEntry) => new Date(record.createdAt).toLocaleString() },
          { title: 'Actor', dataIndex: 'actor', width: 160 },
          { title: 'Action', dataIndex: 'action', width: 180 },
          { title: 'Target', dataIndex: 'target', width: 160 },
          { title: '耗时(ms)', dataIndex: 'durationMs', width: 100 },
          {
            title: 'Payload / Result',
            render: (_: unknown, record: api.AuditEntry) => (
              <div className="json-cell">{pretty({ payload: record.payload, result: record.result })}</div>
            ),
          },
        ]}
      />
    </div>
  );
}

export function App(): ReactElement {
  const [token, setToken] = useState(api.getToken());
  const [userId, setUserId] = useState(api.getSavedUser());
  const [tab, setTab] = useState('chat');

  if (token === '') {
    return (
      <LoginPage
        onLogin={(nextToken, nextUser) => {
          setToken(nextToken);
          setUserId(nextUser);
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-brand">个人 Agent 平台</div>
        <Space>
          <Typography.Text type="secondary">{userId}</Typography.Text>
          <Button
            size="small"
            onClick={() => {
              api.clearSession();
              setToken('');
              setUserId('');
            }}
          >
            退出
          </Button>
        </Space>
      </header>
      <main className="app-content">
        <Tabs activeTab={tab} onChange={(key) => setTab(key)}>
          <Tabs.TabPane key="chat" title="对话">
            <ChatPage onOpenApprovals={() => setTab('approvals')} />
          </Tabs.TabPane>
          <Tabs.TabPane key="approvals" title="审批">
            <ApprovalsPage />
          </Tabs.TabPane>
          <Tabs.TabPane key="memory" title="记忆">
            <MemoryPage />
          </Tabs.TabPane>
          <Tabs.TabPane key="audit" title="审计">
            <AuditPage />
          </Tabs.TabPane>
        </Tabs>
      </main>
    </div>
  );
}

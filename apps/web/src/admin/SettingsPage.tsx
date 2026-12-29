import type { ReactElement } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api';
import { PageLoading, InlineError } from '../ui/controls';
import { Icon } from '../ui/icons';
import { useToast } from '../ui/Toast';
import { HEALTH_LABEL, errorText } from './shared';

export function SettingsPage(): ReactElement {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const overviewQuery = useQuery({ queryKey: ['admin-overview'], queryFn: api.getAdminOverview, refetchInterval: 15000 });
  const overview = overviewQuery.data;
  const runtime = overview?.runtime;
  const health = overview?.health;

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    showToast('运行时状态已刷新', 'refresh');
  };

  if (overviewQuery.isLoading && overview === undefined) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <div className="eyebrow">Settings</div>
            <h1 className="page-title">策略与运行时</h1>
            <p className="page-sub">查看平台当前的 Runtime、安全边界与运行限额。</p>
          </div>
        </header>
        <PageLoading label="正在读取运行时信息…" />
      </div>
    );
  }

  const mainHealthy = health?.mainAgent === 'ok';
  const runtimeText = runtime === undefined || runtime.mainRuntime === 'unknown' ? '未知' : runtime.mainRuntime === 'dsh' ? 'DSH' : 'API';
  const mainAgentLabel = mainHealthy ? '在线' : (health === undefined ? '检查中' : '异常');

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Settings</div>
          <h1 className="page-title">策略与运行时</h1>
          <p className="page-sub">查看平台当前的 Runtime、安全边界与运行限额。这些配置来自服务器环境变量与代码约束；控制台只读展示，变更需要走部署流程。</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-glass" type="button" onClick={() => void refresh()}>
            <Icon name="refresh" />刷新状态
          </button>
        </div>
      </header>

      {overviewQuery.isError && <InlineError message={`读取运行时信息失败：${errorText(overviewQuery.error)}`} />}

      <div className="settings-grid">
        <section className="admin-panel">
          <div className="panel-head">
            <div className="panel-title"><Icon name="server" />Main Agent Runtime</div>
            <span className={`badge ${mainHealthy ? 'badge-green' : 'badge-red'}`}>{mainAgentLabel}</span>
          </div>
          <div className="panel-body">
            <div className="setting-row">
              <div className="setting-info">
                <div className="setting-label">当前运行时</div>
                <div className="setting-desc">Main Agent 使用的 Agent Runtime；生产环境可使用 DSH 或 API 回退路径。</div>
              </div>
              <div className="setting-value mono">{runtimeText}</div>
            </div>
            <div className="setting-row">
              <div className="setting-info">
                <div className="setting-label">Main Agent 健康</div>
                <div className="setting-desc">由控制台主动探测 Main Agent 的 /health 接口，仅展示运行状态。</div>
              </div>
              <div className="setting-value">{mainAgentLabel}{health?.mainAgent === 'ok' && <span className="settings-runtime-badge"> <span className="status-dot" /></span>}</div>
            </div>
            <div className="setting-row">
              <div className="setting-info">
                <div className="setting-label">任务队列</div>
                <div className="setting-desc">Bot 派发使用的队列驱动；DSH Bot 必须使用 BullMQ。</div>
              </div>
              <div className="setting-value mono">{runtime?.queueDriver ?? '—'}</div>
            </div>
            <div className="setting-row">
              <div className="setting-info">
                <div className="setting-label">Memory Service</div>
                <div className="setting-desc">长期记忆的唯一读写入口；Main 写入，Bot 不可访问。</div>
              </div>
              <div className="setting-value">{health === undefined ? '检查中' : (HEALTH_LABEL[health.memoryService] ?? health.memoryService)}</div>
            </div>
          </div>
          <div className="panel-foot-note"><Icon name="info" />实际运行值来自服务器环境变量；此处只读，变更需更新 .env 并走部署流程。</div>
        </section>

        <section className="admin-panel">
          <div className="panel-head">
            <div className="panel-title"><Icon name="sliders" />运行限额</div>
            <span className="setting-lock"><Icon name="lock" />只读</span>
          </div>
          <div className="panel-body">
            <div className="readonly-grid">
              <div className="readonly-box"><div className="k">Worker 最大并发</div><div className="v mono">{runtime?.workerMaxConcurrent ?? '—'}</div></div>
              <div className="readonly-box"><div className="k">最大任务深度</div><div className="v mono">{runtime?.workerMaxDepth ?? '—'}</div></div>
              <div className="readonly-box"><div className="k">审批有效期</div><div className="v mono">{runtime === undefined ? '—' : `${runtime.approvalTtlMin} 分钟`}</div></div>
              <div className="readonly-box"><div className="k">最大待审批数</div><div className="v mono">{runtime?.approvalMaxPending ?? '—'}</div></div>
            </div>
            <div className="settings-note">
              <Icon name="info" />
              <span><strong>限制的意义：</strong> Worker 并发与深度防止一次性专家无限占用资源；审批 TTL 与最大待审批数防止工单堆积。两者都由 Orchestrator 在服务端强制执行，不依赖界面约束。</span>
            </div>
          </div>
        </section>

        <section className="admin-panel">
          <div className="panel-head">
            <div className="panel-title"><Icon name="shield" />平台硬约束</div>
            <span className="setting-lock"><Icon name="lock" />强制启用</span>
          </div>
          <div className="panel-body">
            <div className="setting-row"><div className="setting-info"><div className="setting-label">高风险外部动作必须人工审批</div><div className="setting-desc">任何提交、发布、删除或支付动作，都必须得到你的确认。</div></div></div>
            <div className="setting-row"><div className="setting-info"><div className="setting-label">工单绑定精确参数，只能执行一次</div><div className="setting-desc">批准时校验工具与参数哈希；消费后不可重放，同一工单只能执行一次。</div></div></div>
            <div className="setting-row"><div className="setting-info"><div className="setting-label">Bot 不能申请、批准或绕过审批</div><div className="setting-desc">只有 Main 可以发起申请；Bot 只执行当次任务，权限不随界面变化。</div></div></div>
            <div className="setting-row"><div className="setting-info"><div className="setting-label">长期记忆只能由 Main 写入</div><div className="setting-desc">Bot 在运行时看不到长期记忆，只能收到 Main 给出的最小任务上下文。</div></div></div>
          </div>
        </section>

        <section className="admin-panel">
          <div className="panel-head">
            <div className="panel-title"><Icon name="key" />信任边界</div>
            <span className="setting-lock"><Icon name="lock" />只读</span>
          </div>
          <div className="panel-body">
            <div className="setting-row"><div className="setting-info"><div className="setting-label">Main 是唯一记忆所有者与审批申请者</div><div className="setting-desc">Orchestrator 只转发记忆写操作给 Main；Web 控制台不直接访问 Memory。</div></div></div>
            <div className="setting-row"><div className="setting-info"><div className="setting-label">Bot 仅持有当次 run 的执行机令牌</div><div className="setting-desc">Bot 没有平台 MCP、长期记忆、审批权与调度权；所有结果经 Main 汇总。</div></div></div>
            <div className="setting-row"><div className="setting-info"><div className="setting-label">DSH Runtime 使用受限 profile</div><div className="setting-desc">原生工具与 telemetry 关闭，沙箱只读；Main 只挂平台工具 MCP，Bot 只挂执行 MCP。</div></div></div>
            <div className="setting-row"><div className="setting-info"><div className="setting-label">凭据只从服务器环境变量注入</div><div className="setting-desc">控制台不读取、不展示、不回显 API Key、JWT、内部令牌或验证密钥；密钥不会写入数据库、日志或审计。</div></div></div>
          </div>
          <div className="panel-foot-note"><Icon name="info" />控制台只展示运行时与边界状态，不提供修改密钥或策略的写入口。</div>
        </section>
      </div>
    </div>
  );
}

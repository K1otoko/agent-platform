# V1：DSH Main + DSH Bot 编队（开发与运维指南）

> **状态（2026-12-30，已上线）**：V1 已部署到生产并完成真实 DeepSeek Key 验收。`main` `9ec3e28` 经首次 GitHub Actions 全链路部署（执行机 MCP、核心机新镜像/迁移/种子、网关均更新）；核心机 `.env` 显式 `MAIN_RUNTIME=dsh` 且配置真实 Key，`main-agent /health` 返回 `runtime:"dsh"`。真实验收通过：DSH Main 对话、`memory_write` + 跨会话召回、`dsh-researcher` 真实浏览器调研（BullMQ + 执行 MCP）、`request_approval` 工单创建并被拒绝未执行；验收记忆已清理，无残留 DSH 进程/run 目录。本地/镜像 fake-model 联调、V1 当时 38/38 测试与 `pnpm build` 亦均通过；**2026-12-30 后续 Web Console 双入口改造已补齐 Web Bot 管理 UI 与真实管理端**（`/admin`，全量 45/45 测试；见 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)），下文涉及“Web Bot 管理 UI 未实现/不在 V1”的描述均指 V1 初始范围。高并发/长时间压测、多 turn 并发与回退演练仍待做。
> 设计来源：[DSH-BOT-PLATFORM-DESIGN.md](DSH-BOT-PLATFORM-DESIGN.md)；架构决策：[DECISIONS.md](DECISIONS.md) 的 V1 条目；部署手册：[DEPLOYMENT.md](DEPLOYMENT.md)。

## 1. 架构回顾

- **Main = 第二自我**：唯一长期记忆所有者、唯一审批申请者、唯一面对用户的 Agent，负责拆任务、选 Bot、汇总结果。
- **Bot = 可配置的一次性专家**：定义可持久化，但每次派发创建独立 Bot Run（复用 `worker_run`），用完释放上下文与进程；Bot 不保留用户记忆。
- **Bot 之间不直接通信**：没有 Bot-to-Bot 工具或内部通道；A 的结果只能回 Main，再由 Main 交给 B。
- **每 Bot 独立配置 Runtime/模型**：`bot_definition.runtime` + `runtime_config`；V1 只启用 `dsh` 与 `api`，Codex/Claude Code 仅在 schema 中登记。
- **平台 PostgreSQL 是唯一事实来源**：facts/projects、消息、审批、审计、Bot 定义与运行记录都在平台库；DSH Session 不是长期记忆或历史来源。
- **审批中心仍是唯一高风险闸门**：DSH 与 Bot 内部的审批一律关闭；外部副作用只能由 Main 调 `request_approval`，用户批准后由 Orchestrator 以 executor 令牌执行。

V1 数据流：

```text
用户消息 → Orchestrator 预取记忆 → Main（API loop 或 DSH SDK 子进程）
  Main ──平台工具 MCP (/mcp/main)──▶ Orchestrator Bot API
  Orchestrator ── /internal/bots/dispatch ──▶ worker_run 入队（BullMQ）
  Worker 消费：runtime=dsh 时启动 DSH Bot 子进程；runtime=api 时走旧 WorkerRuntime
  DSH Bot ──仅执行 MCP（worker 能力令牌，按 allowedTools 限定）──▶ agent-exec MCP
  Main 调 wait_bots 收集结果 → 汇总 → 最终回答 / 审批申请
```

## 2. V1 实现了什么

### 2.1 DSH Main（`MAIN_RUNTIME=dsh`，可选）

- 代码：`apps/main-agent/src/dsh-main.ts`、`main-tools-mcp.ts`；`apps/main-agent/dsh/main-restricted.yml`；健康检查 `/health` 返回当前 `runtime`。
- 通过 `@deepseek-ai/dsh-sdk-client`（`0.4.0-rc.2`）启动 DSH 子进程，使用 stock `sdk` profile，并在每次启动时叠加受限 patch（`DSH_MAIN_PATCH`）；`DSH_HOME` 与工作目录由 `DSH_MAIN_HOME` / `DSH_MAIN_WORKSPACE` 指定。
- 平台通过 `POST /mcp/main`（main-agent 3002）向 Main 暴露 7 个工具，DSH 侧实际工具名为 `mcp__platform__*`：
  `memory_search`、`memory_write`、`list_bots`、`dispatch_bot`、`wait_bots`、`cancel_bot`、`request_approval`。
- 每轮平台对话启动一个全新的 DSH 进程/会话；本轮上下文由平台 prompt 携带（`<platform_context>` 中预取的 facts/projects/摘要 + `<conversation>` 近期消息），**不恢复**上一轮的 DSH Session；轮结束/超时/取消时 `harness.close()`。
- 平台 MCP 端点的 Bearer 令牌是 `kind=main-tools` 能力令牌，绑定 `userId + conversationId + traceId`，TTL 3600s；端点只接受当前活跃 turn 的 trace（否则 409 `TURN_INACTIVE`）。
- 助手文本按 DSH `assistant/message` 步骤提交（step-committed），不是逐 token 流；最终 `delta`/`done`（含 usage）映射到现有 SSE 契约。
- 提示词中的对话、facts/projects JSON 与摘要会转义平台分隔标签（`<platform_context>`、`<facts>`、`<projects>`、`<conversation>` 等），避免用户/模型/网页文本闭合数据区；`/invoke` 未带 trace 时生成随机 trace，活跃 trace 重复返回 409 `CONFLICT`，`activeTurns` 按对象身份清理，避免并发 turn 串用工具上下文。
- 默认 `MAIN_RUNTIME=api` 时行为与 v1.1 完全一致；DSH 失败映射为 `PROVIDER_ERROR` / `WORKER_TIMEOUT` 等现有错误码。

### 2.2 DSH Bot 运行时（worker）

- 代码：`apps/worker/dsh/bot-restricted.yml`、`apps/worker/src/**`（DSH Bot 执行器），由 worker 按 `worker_run.runtime=dsh` 路由。
- 每次 Bot Run 启动独立 DSH 子进程与隔离的 DSH home/work 目录（`DSH_BOT_RUNS_DIR/<runId>/{home,work}`）；运行结束/超时/取消时关闭 harness 并清理该 run 目录（`finally` 中只删除本 run 目录）。取消通过轮询 `worker_run.status`（`cancelled`）与超时定时器触发 `harness.close()`；`finish` 只允许 `running → 终态`，不会覆盖已取消状态。
- Bot 只挂载执行 MCP（`EXECUTION_MCP_URL`/`EXECUTION_MCP_TOKEN` 由 worker 注入子进程环境，不是运维配置项），令牌是本次 run 的 worker 能力令牌，仅含 `allowedTools` 且短 TTL；**没有**平台 MCP、Memory、审批或 Bot 调度工具。
- DSH Bot **必须走 BullMQ**（`QUEUE_DRIVER=bullmq`，生产 compose 的 orchestrator 已固定设置）；`QUEUE_DRIVER=inline` 时派发 `dsh` Bot 返回 400 `VALIDATION_FAILED`（`DSH Bots require QUEUE_DRIVER=bullmq`），不会在 Orchestrator 进程内拉起重型 DSH 子进程。
- 结果写入 `worker_run.output`（结构 `{ text, artifacts, truncated, usage }`，V1 DSH Bot 的 `artifacts` 为空数组）；`worker_run` 另有 `bot_id`、`runtime`、`artifacts` 列（`artifacts` 列由 schema 预留，V1 DSH Bot 未单独写入该列）。工作目录/工具结果中的不可信内容按数据对待；状态机沿用 `pending → running → succeeded/failed/timeout/cancelled` 与既有审计（含 `dsh.turn`、工具调用审计与 `worker.transition`）。
- 本地 **fake-model 端到端已通过**：模型只看到 `mcp__execution__file_read` 与 `mcp__execution__file_write` 两个执行工具（无其它执行工具、无平台/原生工具），工具调用成功；成功输出、在途超时（`timeout` / `WORKER_TIMEOUT`）与 DB 取消（`cancelled`）三种终态及 per-run 目录清理均验证通过。复现命令与边界见 §5/§7（可选脚本，不属于 `pnpm test`）。
- `api` runtime 继续使用旧 `WorkerRuntime`，作为回退与确定性任务路径。

### 2.3 Bot 注册表与派发 API

- 数据模型：`bot_definition` 表 + `worker_run.bot_id / runtime / artifacts` 列；迁移 `prisma/migrations/20261230000000_bot_registry/migration.sql` 同时写入两个种子 Bot。
- 公开 API（用户 JWT，`/api/*`）：
  - `GET /api/bots`：列出启用的 Bot（安全 DTO；不返回 `systemPrompt` 与完整 `runtimeConfig`，只暴露 provider/model 摘要）；
  - `POST /api/bots`、`GET /api/bots/:id`、`PATCH /api/bots/:id`：创建/读取/更新 Bot 定义（`enabled` 可启停）。
- 内部 API（`X-Internal-Token`）：`GET /internal/bots`（仅启用项）、`POST /internal/bots/dispatch`（Main 派发唯一入口）。
- 派发校验：Bot 存在且启用；runtime ∈ `dsh | api`；`allowedTools` 必须是已知且 worker 可调用的低风险工具（`browser_click/fill/submit`、`file_delete`、`shell_exec` 等高风险或未知工具直接拒绝）；`memoryPolicy=none` 与 `approvalPolicy=platform-gated` 不可提升；`limits.maxConcurrent` 按该 Bot 的 `pending+running` 计数；`limits.timeoutMs` 作为上限裁剪请求超时；创建 `worker_run` 时写入 `bot_id/runtime`（DSH 的 `model` 记为 `dsh:<model|default>`）。
- 并发准入：Bot 级 `maxConcurrent` 与用户级 `WORKER_MAX_CONCURRENT` 的“计数 + 创建”在同一 orchestrator 进程内分别按 Bot / 用户串行化（`KeyedMutex`），并行 `dispatch_bot` 不会同时穿过限制；该串行化是进程内的，横向扩容 orchestrator 前需改为数据库锁/队列。orchestrator 每 30s 运行孤儿回收：`running` 超过 `timeoutMs + 60s` 宽限或 `pending` 超过 `max(timeoutMs, 30min)` 的 run 会被置为 `timeout` / `WORKER_TIMEOUT` 并写 `worker.transition` 审计（actor `system:worker-reaper`），避免 worker 崩溃后永久占用 Bot 额度。
- Bot 配置创建/更新会写 `bot.create` / `bot.update` 审计（actor `user:<id>`，只记录字段名与 runtime/tools/enabled/limits，不记录 `systemPrompt` 内容）；重复 id 的并发创建映射为 409 `CONFLICT`。
- 生产/本地种子 Bot：

| Bot id | runtime | runtimeConfig（种子值） | allowedTools | limits |
|---|---|---|---|---|
| `dsh-researcher` | `dsh` | `provider=deepseek-official`，`model=""`（回退 `DSH_BOT_MODEL`） | `browser_open`、`browser_snapshot`、`browser_scroll`、`browser_close`、`file_read` | `timeoutMs=300000`，`maxConcurrent=1` |
| `api-fast` | `api` | `model="mock:worker"` | `[]` | `timeoutMs=120000`，`maxConcurrent=2` |

`skillRefs`、`outputSchema`、`environmentProfile` 会被持久化但 V1 不在运行时强制生效（公开 DTO 只回显 `environmentProfile`）。`bot_definition.systemPrompt`、`name`、`role`、`description`、`capabilities` 会作为**不可信 Bot 配置数据**放进任务 prompt 的 `<bot_definition>` 区块，辅助角色扮演；它们不能覆盖受限 profile 的平台系统提示词或安全规则（Bot 人设仍以受限 profile 为准）。Web Bot 管理界面未实现，V1 只提供 API + 种子 Bot。

## 3. 启用与配置

### 3.1 环境变量（`deploy/docker-compose.core.yml` 默认值见括号）

Main / main-agent：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `MAIN_RUNTIME` | `api`（代码与 compose 默认） | `api` 或 `dsh`；保持 `api` 即回退旧链路 |
| `MCP_CAPABILITY_SECRET` | 必填 | 签发/校验 Main 平台工具令牌；生产已因 orchestrator 要求而存在 |
| `PLATFORM_MCP_URL` | `http://127.0.0.1:3002/mcp/main` | DSH 访问平台工具 MCP 的地址 |
| `DSH_MAIN_HOME` | `/data/dsh-main/home`（本地代码默认 `.tmp/dsh-main/home`） | DSH home（持久卷 `dsh-main-data`） |
| `DSH_MAIN_WORKSPACE` | `/data/dsh-main/work`（本地 `.tmp/dsh-main/work`） | DSH 工作目录 |
| `DSH_MAIN_PATCH` | `apps/main-agent/dsh/main-restricted.yml`（Compose 值） | 受限 profile patch；本地不设时用代码内模块相对默认路径。注意：应用 cwd 在 `apps/main-agent`，手工设成仓库根相对路径会找不到文件 |
| `DSH_MAIN_PROVIDER` | `deepseek-official` | V1 只支持 `deepseek-official` |
| `DSH_MAIN_MODEL` | `deepseek-flash` | DSH Main 模型 |
| `DSH_MAIN_MAX_TOKENS` | `8192` | 单轮最大输出 token |
| `DSH_MAIN_INITIALIZE_TIMEOUT_MS` | `30000` | DSH initialize 超时 |
| `DSH_MAIN_TIME_ZONE` | `Asia/Shanghai` | 传入 DSH session.run 的时区 |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` | 经 `*provider-env` 注入 | **必须真实 Key**；headless DSH SDK 不读取 DSH 桌面登录态 |

Worker / DSH Bot：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DSH_BOT_PATCH` | `apps/worker/dsh/bot-restricted.yml`（Compose 值） | 受限 profile patch；本地不设时用代码内模块相对默认路径（worker cwd 在 `apps/worker`） |
| `DSH_BOT_RUNS_DIR` | `/data/dsh-worker/runs`（本地默认 `.tmp/dsh-bots`） | 每个 run 的隔离目录根；持久卷 `dsh-worker-data` |
| `DSH_BOT_PROVIDER` | `deepseek-official` | V1 只支持 `deepseek-official` |
| `DSH_BOT_MODEL` | `deepseek-flash` | Bot 默认模型；可被 Bot `runtimeConfig.model` 覆盖 |
| `DSH_BOT_MAX_TOKENS` | `8192` | 可被 Bot `runtimeConfig.maxTokens` 覆盖 |
| `DSH_BOT_INITIALIZE_TIMEOUT_MS` | `30000` | DSH Bot initialize 超时 |
| `DSH_BOT_TIME_ZONE` | `Asia/Shanghai` | DSH Bot 时区 |
| `WORKER_PROCESS_CONCURRENCY` | `1`（compose 默认；旧默认 2） | DSH run 较重，生产先保守为 1 |
| `MCP_URL`、`MCP_CAPABILITY_SECRET`、`DEEPSEEK_API_KEY` | 已有/必填 | 执行 MCP 与模型凭据 |
| `QUEUE_DRIVER` | `bullmq`（生产 orchestrator 已固定） | DSH Bot 必须 BullMQ |

其它要求：**Node.js ≥ 24.22.3**（DSH engine `^24.22.3 || >=26.13.1`）；全部 Dockerfile 已统一为 `node:24.22.3-bookworm-slim`；DSH 包锁定 `0.4.0-rc.2`。

### 3.2 按 Bot 配置

- `runtimeConfig` 可覆盖 `provider` / `model` / `maxTokens`（DSH Bot）；V1 只支持 `deepseek-official`，worker 在运行 DSH Bot 时会再次校验 provider（非 `deepseek-official` 时该 run 失败）。`api` Bot 用 `runtimeConfig.model`（如 `mock:worker` 或 `provider:model`）。
- `limits.timeoutMs`（100–1,800,000）与 `limits.maxConcurrent`（1–32）按 Bot 生效；`dispatch_bot.timeoutMs` 只能缩短，不能超过 `limits.timeoutMs`。
- `allowedTools` 只能包含 worker 可调用工具；高风险工具在创建/更新/派发时被拒绝；worker 运行前仍会再次校验，若 Bot 或 run 的授权中出现非 worker 可调用工具，会让该 run 失败而不是静默降级。
- `memoryPolicy` 固定 `none`、`approvalPolicy` 固定 `platform-gated`；PATCH schema 不暴露这两个字段，派发时再次校验。
- 示例（需用户 JWT；不要把密钥写进 Bot 配置）：

```bash
# 列出启用的 Bot
curl -s -H "Authorization: Bearer <user-jwt>" https://<host>/api/bots

# 调整 dsh-researcher 的模型与超时
curl -s -X PATCH -H "Authorization: Bearer <user-jwt>" -H 'Content-Type: application/json' \
  -d '{"runtimeConfig":{"provider":"deepseek-official","model":"deepseek-flash"},"limits":{"timeoutMs":300000,"maxConcurrent":1}}' \
  https://<host>/api/bots/dsh-researcher
```

### 3.3 启用顺序（概要，生产步骤见 §6）

1. 准备真实 `DEEPSEEK_API_KEY` 并只写入服务器 `/opt/agent-platform/.env`（或部署环境），不要提交、不要发到聊天。
2. 在核心机 `.env` 设 `MAIN_RUNTIME=dsh`（可保留其它 `DSH_*` 默认值）；worker 的 `DSH_BOT_*` 默认值已由 compose 提供。
3. 重新**构建**核心镜像并启动（新增 DSH 依赖，不能只 `restart`）；确认迁移 `20261230000000_bot_registry` 已应用。
4. 按 §6 验证 `/health`、日志、Bot API 与真实 Key 冒烟；DSH Bot 需等 Main 派发（`dsh-researcher`）或直接调内部 dispatch 验证。

## 4. 安全边界

- **Main 的 DSH profile 禁用全部原生宽工具**：`tool-bash`、`tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-web`、`tool-skill`、`tool-ask-user`、`present`、`tool-document`、`workspace-dependencies`、`tool-subagent`、`tool-subagent-fork`、`tool-subagent-control`、`tool-agent-team`、`tool-schedule`、`tool-plugin-manager`、`tool-cordis`、`tool-todo`、`tool-goal`、`plan-mode`、`command-goal`、`mcp-resources`；telemetry/session-log 上传（`session-telemetry-otel`、`otel`、`session-log-deepseek`）全部关闭；`approval.policy=never`、`sandbox-policy=mode: read-only`、permission 默认 `restricted`。子进程环境另设 `DSH_TELEMETRY_DISABLED=1`、`DSH_PERMISSION_MODE=read-only`、`DSH_PRIMARY_RUNTIME=''`。
- **Bot 的 DSH profile 同样禁用这些原生工具与 telemetry**，固定 read-only / approval never；唯一 MCP 是执行机；Bot 的 DSH 子进程只拿到 allowlist 后的环境变量（OS 基础变量 + `DSH_HOME` + 遥测/权限开关 + 模型 Key + 短期执行 MCP 令牌），**不会**拿到 `INTERNAL_TOKEN`、`MEMORY_WRITE_TOKEN`、`JWT_SECRET`、`APPROVAL_VERIFY_TOKEN`、数据库/Redis 连接或平台 MCP 令牌。
- **`MAIN_RUNTIME=dsh` 时 main-agent 仍不持有数据库凭据**，但作为平台工具 MCP 宿主持有 `MCP_CAPABILITY_SECRET`；worker 持有 DB/Redis 并拉起 DSH Bot 子进程。V1 **没有**新增独立 `agent-runtime` 容器，DSH 隔离依赖受限 profile、子进程环境 allowlist、令牌与容器边界；更强的独立沙箱容器留待后续加固。
- **Bot 无平台权限**：没有平台 MCP、`memory_*`、`request_approval`、`dispatch_bot`、`list_bots`；不能读写 Message/记忆/审批；只能以 worker 能力令牌调用 `allowedTools` 内的执行 MCP 工具。高风险动作由 Main 走审批，Bot 只能返回“建议动作”。
- **执行 MCP 最小可见**：`mcp-server` 的 `tools/list` 按 `allowedTools` 过滤 worker 能力令牌（V1 起）；未授权工具不会出现在列表中，若某 worker 令牌被授予高危工具名仍会列出，以便调用时返回明确的 `APPROVAL_REQUIRED`/`FORBIDDEN_ACTOR`。executor 上下文（审批执行）仍可见全部工具，执行前仍由 MCP 校验并消费审批工单。DSH Bot 永不被授予高危工具，因此只见低风险 `allowedTools`。
- **Main 的平台 MCP 端点**：Bearer main-tools 令牌绑定活跃 trace（userId/conversationId/traceId），TTL 3600s；`GET/DELETE /mcp/main` 返回 405；无活跃 turn 返回 409。只有 `POST /mcp/main` 在 main-agent 内网端口可用，不对外发布。
- **凭据不落库、不进 prompt**：`DEEPSEEK_API_KEY` 只注入 DSH 子进程环境；`bot_definition.runtime_config` 只存 provider/model 等非密钥配置；`worker_run`/`message`/`audit_log` 不保存模型 Key；日志与审计沿用脱敏。
- **绝不使用/暴露 DSH 桌面登录态**：headless SDK 只读取 `DEEPSEEK_API_KEY`；不要把用户桌面 `DSH_HOME` 或桌面凭据挂载进容器。
- 既有 v1.1 约束不变：只有 Main 写记忆/申请审批（P1/P4）；Bot 是一次性耗材（P2）；中心化协作（P3）；审批绑定 `tool + argsHash` 并原子消费。

## 5. 已知限制 / 不在 V1

- **真实 DeepSeek API Key 推理已验证（2026-12-30 生产验收）**：普通对话、记忆写入/跨会话召回、DSH Bot 真实浏览器调研、审批工单创建与拒绝均通过；详见 §7。高并发/长时间稳定性仍未经压测。
- **本地已验证**：`pnpm build` 通过（全部 package/app + Web Vite）；V1 当时 6 个测试文件 **38/38 通过（基线 24 + 新增 14（`tests/bots.test.ts` 13 + `tests/unit.test.ts` 1））**；Web Console 改造后新增 `tests/admin-api.test.ts` 7 个，全量 **45/45**；两类 fake-model 端到端联调均通过：
  - **DSH Main（`pnpm dsh:e2e`）**：`MAIN_RUNTIME=dsh` 启动真实 main-agent、真实 DSH SDK 与真实 `/mcp/main`，模型可见工具恰好 7 个平台工具，`memory_write`/`memory_search`/`list_bots`/`dispatch_bot`/`wait_bots`/`request_approval` 均经 MCP 执行，SSE 收到 `status`/`approval`/`delta`/`done` 与 usage，记忆写入带 `X-Main-Token`。复现：`pnpm build && pnpm dsh:e2e`（桩 Orchestrator/Memory/假模型，不调用真实推理；见 `scripts/dsh-e2e/README.md`）。
  - **DSH Bot（`pnpm dsh:bot-e2e`）**：先 `pnpm build`，再在回环测试库上设置 `DSH_E2E_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/agent_test` 后运行 `pnpm dsh:bot-e2e`（脚本 `scripts/dsh-e2e/bot-run.mjs`；数据库必须为本机回环地址，脚本只写/删自己的 e2e 行）。它运行真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 真实执行 MCP server（本地 `mcp-server`）+ 假模型：模型恰见 `mcp__execution__file_read`、`mcp__execution__file_write` 两个执行工具（无其它执行工具、无平台/原生工具），工具调用成功，成功输出为 `{text, artifacts: [], truncated:false, usage}`，per-run DSH 目录已清理；在途超时 → `timeout`/`WORKER_TIMEOUT`（约 7s）且目录清理；DB 取消 → `cancelled`（关闭 harness）且目录清理。
  - 两个脚本都是**可选的本地联调**，**不属于 `pnpm test`**，也不是 CI 的阻塞步骤（可在 CI 中手动执行）。DSH Bot 脚本不经过 BullMQ 队列、不连接真实执行机、不调用真实模型。
- **Linux/Docker 镜像（已通过）**：在 agent-core 上用 `NPM_REGISTRY=https://registry.npmmirror.com` 构建核心镜像成功（`agent-platform:v1-build-test`，约 3GB，Node v24.22.3），包含 `pnpm install --frozen-lockfile`（DSH 原生 postinstall）与 `pnpm build`。镜像内 `--network none` 运行 `scripts/dsh-e2e/run.mjs` 得到 `E2E_PASS`（真实 DSH Main + 平台 MCP，假模型）；用临时回环 PostgreSQL 与 `--network host` 运行 `scripts/dsh-e2e/bot-run.mjs` 得到 `BOT_E2E_PASS`（成功/超时/取消与最小工具可见）。锁文件移除 `@embedded-postgres/darwin-*` 后 npmmirror supply-chain 校验通过（1118 entries）。手工验证之外，2026-12-30 的首次 GitHub Actions 也已用相同源码完成三机部署（核心/MCP/Web 镜像与网关均更新）。
- **尚未验证**：高并发/长时间稳定性与内存压测；同一 `DSH_MAIN_HOME` 下多 turn 并发；真实 Key 下的失败/超时/取消边界演练；回退演练（改回 `MAIN_RUNTIME=api`）尚未实际执行；Codex/Claude Code、审批结果回灌等仍不含（Web Bot 管理 UI 已由双入口 Owner Console 补齐）。两个 `dsh:*` 脚本不覆盖真实推理、BullMQ 与真实执行机（这些已由生产验收覆盖）。
- **DSH Main 每轮新会话**：不恢复 DSH Session，上下文完全由平台 prompt 重建；DSH session 日志会累积在 `DSH_HOME`（`dsh-main-data` 卷），需按运维手册清理。会话恢复/映射留待后续。
- **多 turn 并发**：V1 未实测同一 `DSH_MAIN_HOME` 下多个 DSH Main turn 并发运行；单用户建议串行对话；后续可按 turn 隔离 home 或引入并发控制。
- **助手文本 step-committed**：不是逐 token 流式输出；UI 会在 DSH 步骤完成时收到文本。
- **DSH 仍是预览版**：锁定 `0.4.0-rc.2`（本机 Desktop 为 `0.4.0-rc.1`）；升级需回归。DSH 原生 subagent/Agent Team 等未启用。
- **仅首个 Runtime**：Codex/Claude Code 仅在 schema 登记，V1 在创建/更新/派发时拒绝；只支持 `dsh` 与 `api`；模型只支持 `deepseek-official`。
- **没有独立 agent-runtime 容器**：DSH Main/Bot 作为 main-agent/worker 的子进程运行（见 §4），更强隔离延后。
- **Web Bot 管理 UI**：V1 初始仅 Bot API + 迁移种子；2026-12-30 已由 `/admin` Owner Console 补齐（启停/编辑/校验/创建，真实数据；见 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)）。`skillRefs`/`outputSchema`/`environmentProfile` 仍只存储、不强制生效；`systemPrompt` 仅作为任务 prompt 中的不可信配置数据，不是系统指令。
- **审批结果回灌未实现**：沿用 v1.1 非阻塞工单，没有 `get_pending_approvals` 工具；Bot 不能申请审批。无 Bot-to-Bot、无多用户租户。
- **DSH 嵌入式沙箱为只读**（纵深防御）；Bot 实际工具调用只来自执行 MCP 的 `allowedTools`；每次 run 的隔离 home/work 在结束后清理（异常崩溃后可能残留，见 §6）。
- **执行 MCP 预检**：`DshBotRuntime` 强制要求 `MCP_URL`/`MCP_CAPABILITY_SECRET`，但当前 DSH SDK 对暂时不可达的 MCP 服务器可能在等待后继续初始化（模型可能看不到执行工具）；V1 依赖部署侧 MCP `/health` 探针与真实验收，后续可增加运行前 `listTools` 预检。
- 既有 v1.1 限制仍在：事件总线在进程内、无附件上传、无企业微信完整回调、无向量检索/多租户。

## 6. 运维 Runbook（核心机 `agent-core`）

> 当前生产**已启用 DSH**（2026-12-30）：核心机 `.env` 为 `MAIN_RUNTIME=dsh` + 真实 `DEEPSEEK_API_KEY`，首次 Actions 部署与真实验收已完成。以下命令用于运维、复验与回退；均在 `/opt/agent-platform` 执行，`.env` 权限保持 600；**绝不在聊天、日志或提交中打印密钥**。

1. **准备环境**（只编辑核心机 `/opt/agent-platform/.env`，不提交）：
   - 添加/确认 `DEEPSEEK_API_KEY=<真实 Key>`（直接在服务器上编辑或由运维通道注入）；
   - 设 `MAIN_RUNTIME=dsh` 以启用 DSH Main；不设或设 `api` 即回退；
   - 可选：`DSH_MAIN_MODEL`、`DSH_MAIN_MAX_TOKENS`、`DSH_MAIN_TIME_ZONE`；worker 的 `DSH_BOT_*` 由 compose 默认值提供；
   - 确认 `MCP_CAPABILITY_SECRET` 已存在（orchestrator 已要求）；确认 `QUEUE_DRIVER=bullmq`（compose 固定）；`WORKER_PROCESS_CONCURRENCY` 默认 1。
2. **构建并部署**：提交并 push 到 `main` 触发 GitHub Actions（verify → deploy-exec → deploy-core → deploy-gateway），或在核心机手工：
   ```bash
   docker compose --env-file .env -f deploy/docker-compose.core.yml up -d --build --wait --wait-timeout 300
   ```
   首次启用必须重建镜像以包含 `@deepseek-ai/dsh*` 依赖；迁移会在 `migrate` 服务中应用。发布期间 API 会短暂中断（单机替换，不是零停机）。
3. **验证**：
   - `docker compose ... ps`：postgres/redis/memory-service/main-agent/orchestrator 为 healthy，worker 为 Up；
   - 核心机内部健康探针（在 orchestrator 容器内执行 `scripts/verify-orchestrator.mjs`），期望 db/memory/mcp/redis 全 ok、`queueDriver=bullmq`；
   - main-agent `/health` 应返回 `"runtime":"dsh"`（可在容器内 `docker compose ... exec -T main-agent node -e "fetch('http://127.0.0.1:3002/health')..."` 查看）；
   - `docker compose ... logs --tail=100 main-agent worker orchestrator` 无 DSH 初始化/权限/profile 错误；
   - 用真实 Key 走验收：登录 → 普通对话（DSH Main 回复）→ 记忆写入/跨会话召回 → “帮我做云南旅游攻略”触发 `dsh-researcher` → 检查 `worker_run.bot_id/runtime/output` 与审计；审批类消息应产生工单而不是直接执行。Bot API 可先 `GET /api/bots` 确认 `dsh-researcher`、`api-fast` 存在。
   - 详细验收清单见 §7；真实 Key 验收结论由 lead/运维记录后再宣布启用完成。
4. **监控内存**：4C4G 核心机上 `main-agent` 与 `worker` 各 `mem_limit: 1g`，加上 postgres 768m、redis 256m、memory-service 384m、orchestrator 512m，限额总和约 3.9g。用 `docker stats --no-stream`、`free -m`、`docker compose ... ps` 与 dmesg 观察 OOM/重启；DSH 开启后先保持 `WORKER_PROCESS_CONCURRENCY=1`，实测后再决定是否提高。若内存吃紧，优先回退 `MAIN_RUNTIME=api` 或降低并发，而不是无上限加 limit。
5. **数据卷**：
   - 现有：`agent-platform-core_postgres-data`、`agent-platform-core_redis-data`；
   - V1 新增：`agent-platform-core_dsh-main-data`（DSH Main home/work 与 session 日志）、`agent-platform-core_dsh-worker-data`（Bot 隔离 run 目录）。
   - 备份仍以 PostgreSQL 为必选项；DSH 卷不是长期事实来源，但清理/迁移前先确认无待处理 turn/run。
6. **日志位置**：`docker compose --env-file .env -f deploy/docker-compose.core.yml logs --tail=100 main-agent`（DSH Main 错误、profile 问题）、`worker`（DSH Bot run 状态/超时/取消）、`orchestrator`（Bot 派发、审批、SSE）；日志由 Docker 轮转（10 MB × 3）。DSH 子进程自身的 session 日志在 `dsh-main-data` 卷下。
7. **清理陈旧 DSH 目录**：
   - Bot run 目录在 run 结束后由 worker 清理；进程崩溃/强杀可能残留 `/data/dsh-worker/runs/<runId>`。先确认没有对应 `pending/running` 的 `worker_run`，再仅删除陈旧 run 目录：
     ```bash
     docker compose --env-file .env -f deploy/docker-compose.core.yml exec -T worker sh -lc 'ls -1 /data/dsh-worker/runs'
     # 确认 <runId> 已终态且无进程使用后：
     docker compose --env-file .env -f deploy/docker-compose.core.yml exec -T worker sh -lc 'rm -rf /data/dsh-worker/runs/<runId>'
     ```
   - DSH Main 每轮新建会话，session 日志会持续累积在 `DSH_MAIN_HOME`（`dsh-main-data` 卷）。在无活跃 turn 时按保留策略清理旧 session 数据（例如 `docker compose ... exec -T main-agent sh -lc 'find /data/dsh-main -maxdepth 3 -type d ...'` 先查看再删除）；不要把整个卷根删掉。
8. **回退**：把 `/opt/agent-platform/.env` 的 `MAIN_RUNTIME` 改回 `api`（或删除该行），然后：
   ```bash
   docker compose --env-file .env -f deploy/docker-compose.core.yml up -d --no-build
   ```
   这只重建 main-agent，DSH 卷保留但不再使用；旧 API Main + mock/旧模型链路恢复。若镜像本身有问题，用 `git revert` 修复提交并重新走流水线。DSH Bot 可通过 `PATCH /api/bots/dsh-researcher {"enabled":false}` 停用（API Bot 保留）。
9. **回滚后确认**：`/health` 的 `runtime` 回到 `api`；普通对话恢复；审批/记忆回归正常。

## 7. 测试与验收状态

- **已有基线（2026-12-30 验收）**：`pnpm build` 通过（全部 package/app + Web Vite）；V1 当时 6 个测试文件 **38/38 通过（基线 24 + 新增 14（`tests/bots.test.ts` 13 + `tests/unit.test.ts` 1））**；Web Console 改造后 7 个文件 **45/45**，浏览器 E2E 本地 full 28/28、smoke 14/14。
- **本地 fake-model 端到端（已通过）**：
  - DSH Main：`pnpm build && pnpm dsh:e2e`（真实 DSH Main + 真实 `/mcp/main`；7 工具、记忆/Bot/审批调用与 SSE）。
  - DSH Bot：`pnpm build` 后 `DSH_E2E_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/agent_test pnpm dsh:bot-e2e`（真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 本地 `mcp-server` 执行 MCP + 假模型；`file_read`/`file_write` 最小工具可见、工具成功、成功/超时/取消终态与目录清理）。
  - 两者均为可选本地联调（不属于 `pnpm test`，不阻塞 CI）；DSH Bot 脚本只用回环测试库，不经过 BullMQ/真实执行机。
- **Linux/Docker 镜像（已通过）**：核心镜像已在 agent-core 用 npmmirror 构建（3GB）；镜像内运行 DSH Main（`--network none`）与 DSH Bot（临时回环 PostgreSQL + `--network host`）的 fake-model E2E，分别输出 `E2E_PASS` 与 `BOT_E2E_PASS`。首次 GitHub Actions 全链路结果见下条。
- **首次 GitHub Actions 全链路部署（2026-12-30 成功）**：`main` `9ec3e28` 触发 verify → deploy-exec → deploy-core → deploy-gateway；执行机 MCP 镜像/容器更新（Node 24.22.3）、核心机 `agent-platform:local` 3GB 镜像构建成功、迁移 `20261230000000_bot_registry` 与种子 Bot 生效、网关静态资源更新（ETag 变更、HTTPS 200）。三机服务 healthy，随后核心机显式切 `MAIN_RUNTIME=dsh` 并完成真实验收。
- **真实 Key 生产验收（2026-12-30 通过）**：
  1. **普通对话**：真实 DSH Main 返回“DSH Main 真实模型验收通过。”，SSE `done`，usage `input 2860 / output 26`。
  2. **记忆写入 + 跨会话召回**：`memory_write` 创建验收记忆（fact id 2，topic `travel`，source `manual`，“验收测试：用户旅游时不喜欢早起（可删除）”）；新会话询问旅游偏好回答正确；随后删除该记忆，数据库中验收测试事实剩余 0。
  3. **DSH Bot 真实派发**：Main 调 `list_bots` → `dispatch_bot` → `wait_bots`；`worker_run` `wr_2g6drcewm1sbazf90i`：bot `dsh-researcher`、runtime `dsh`、status `succeeded`、model `dsh:default`、usage 8933/454；Bot 通过执行 MCP 真实只读浏览 `https://example.com` 并返回标题与首段，审计含 `worker.create`、`worker.transition`、`dsh.turn`；Main 汇总时明确未点击链接、未操作表单。
  4. **审批闸门**：`request_approval` 创建 `shell.exec` 工单 `ap_l9zrz65u7jkb77tivs`，SSE 收到 `approval`（pending）；用管理员账号拒绝后状态 `rejected`、`execution_result` 为 NULL、未执行 `echo`；Main 回复中未声称已执行。
  5. **收尾与资源**：验收后主服务内无残留 DSH 子进程；worker run 目录数量 0；main-agent 错误日志 0；验收结束时核心机内存 1146/3718MiB，main-agent/worker/orchestrator 各约 118/103/125MiB（均远低于 1g/1g/512m 限额）。验收对话标题为 `V1验收-*`，已拒绝工单与运行审计保留作证据。
- **待完成验收/后续**：
  1. 高并发/长时间稳定性与内存压测（尤其多 turn 并发、多 Bot 并发）；
  2. 真实 Key 下的失败/超时/取消边界演练；
  3. 回退演练（把 `MAIN_RUNTIME` 改回 `api` 并重建）尚未实际执行；
  4. Codex/Claude Code Runtime、审批结果回灌等 V1 不含项（Web Bot 管理 UI 已于 2026-12-30 补齐）。

## 8. 相关文档

- [DSH-BOT-PLATFORM-DESIGN.md](DSH-BOT-PLATFORM-DESIGN.md)：完整设计与“实施状态（V1）”对照
- [DEPLOYMENT.md](DEPLOYMENT.md)：三机拓扑、防火墙、常规运维与 V1 启用/回退
- [DECISIONS.md](DECISIONS.md)：V1 架构决策
- [MILESTONES.md](MILESTONES.md)：里程碑与待办
- [AGENT-PLATFORM-SPEC.md](AGENT-PLATFORM-SPEC.md)：v1.1 基线 + V1 DSH 扩展
- `scripts/dsh-e2e/README.md`：fake-model E2E 复现说明
- [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)：双入口 Web Console、管理端 API 与浏览器 E2E（`scripts/web-e2e/README.md`）

# 个人 Agent 平台 · 开发规格说明书 v1.1

> 本版由桌面上原始 v1.0 规格与评审意见修订而来，作为本仓库的实现基线。
> 核心定位不变：**一个 Main Agent 代表“用户本人” + 若干一次性 Worker + 一台共享执行电脑**。
> 与 v1.0 的差异及理由见 `docs/DECISIONS.md`，实施顺序见 `docs/MILESTONES.md`。
> **V1 DSH 扩展（2026-12-30）**：v1.1 基线保持不变；DSH Main 与 DSH Bot 已在 V1 落地（受限 profile + 平台能力令牌，见 §13 与 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md)）。本文中“v1.1 不启用 DSH”的表述仅描述 v1.1 基线；V1 起 DSH 在 §13 的硬限制下启用，Codex/Claude Code CLI 仍后置。**生产已于 2026-12-30 部署并启用 `MAIN_RUNTIME=dsh`，真实 DeepSeek Key 验收通过**（普通对话、记忆跨会话、`dsh-researcher` 真实派发、审批拦截；详见 §13.5 与 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md)）。

## 0. v1.1 关键修订

1. 高危动作只允许 **Main 发起申请**，由 Orchestrator 管工单，用户批准后由 Orchestrator 调度 MCP 执行；Worker 不执行高危动作，也不等待审批。
2. 审批与具体 `tool + 规范化 args` 的 SHA-256 绑定；MCP 执行前调用 Orchestrator 校验接口，校验成功的同一条条件更新把工单原子置为 `consumed`，一单只能用一次。
3. 审批增加 `queued` 状态：每用户最多 3 个 `pending`，超出排队，名额释放后自动激活；到期未决定自动过期。
4. 风险不再按“看起来安全”的工具名粗略划分：点击、填表、表单提交、文件删除、shell 均属高危，只能走审批执行通道；Worker 仅可被授予低风险读工具和 WORK_DIR 内写文件的 `file_write`。
5. 服务凭证拆分，不再用可伪造的 `X-Actor: main`。只有 Main 持有 `MEMORY_WRITE_TOKEN`；Worker 没有 Memory 凭证。
6. 记忆写入改为真正的工具调用 `memory_write`；取消文本 `MEMORY_WRITE` 块。
7. 流式契约统一为“异步创建一轮 + 按 traceId 订阅 SSE”，支持 `Last-Event-ID` 重放，事件类型为 `delta/status/approval/error/done`。
8. Worker 是“单任务内的有限工具循环”，默认最多 4 轮；补齐 `userId/conversationId/depth` 等运行字段和独立 Worker 进程。
9. `user_project.status` 为独立列；历史变更为独立 `project_history` 表。
10. v1.1 基线不启用 CLI Agent Worker，也不提供 DSH provider；只有 API provider 与 mock provider。V1 DSH 扩展（§13）在受限 profile + 能力令牌下启用 DSH Main 与 DSH Bot；Codex/Claude Code CLI 仍不开放。

## 1. 四条原则（修订后）

| # | 原则 | 具体含义 |
|---|---|---|
| P1 | **记忆只有一个所有者** | 只有 Main（持有独立写 token 的组件）能写 `user_fact` / `user_project`。Worker 拿到的只是 Main 打包的 task/context，没有任何 Memory 凭证。Web 记忆管理页的写操作经 Main 代理。 |
| P2 | **Worker 是一次性耗材** | Worker 没有独立身份、对话历史、长期记忆和人格。任务终态或超时后销毁其上下文、Provider 会话与浏览器页面归属；数据库只留审计字段。共享 profile 的登录态属于执行机，不属于 Worker。 |
| P3 | **中心化协作** | Worker 之间禁止直接通信。v1.1 只允许 Main 创建 Worker，Worker 不能自派生；`parentRunId` 仅保留给 Main 做受控分组。A 的产出交给 B 必须经 Main。 |
| P4 | **高风险动作只有一个闸门** | 外部副作用写操作（提交、发布、评论、下单、删除等）、点击/填表（可能触发前端副作用）和 shell 执行，必须由 Main `request_approval`，用户批准后执行。MCP 对每次高危调用验证一次性审批凭证。 |

## 2. 架构

```
Web(React) / 微信适配器
        │  POST /api/messages → { traceId, streamUrl }
        ▼
Orchestrator（Express）
  ├─ TurnEventBus：事件重放、心跳、SSE
  ├─ ConversationService：消息、摘要滚动
  ├─ WorkerService：状态机、并发/深度限制、队列
  ├─ ApprovalService：排队、过期、绑定、原子消费、调度执行
  └─ 其余为纯胶水，不做 AI 推理
        │                         │
        ▼                         ▼
  Main Agent（/invoke）      Worker Pool
  工具循环、记忆/Worker/审批     apps/worker 或 inline 驱动
        │                         │
        └──────────┬──────────────┘
                   ▼
        Memory Service（独立 HTTP）
        PostgreSQL 16 + Redis 7/BullMQ（生产）
                   │
                   ▼  MCP Streamable HTTP
        Shared MCP Server（执行机）
        Playwright 持久 profile / 文件 / 白名单 shell
```

请求流程：

1. `POST /api/messages` 落库用户消息并立即返回 `traceId + streamUrl`，后台开始执行一轮。
2. Orchestrator 按用户最新输入从 Memory 取最多 8 条有效事实（无命中时回退到最高优先级事实）和 active 项目；带摘要调用 Main `/invoke`。
3. Main 以工具循环调用 `memory_write` / `create_worker` / `wait_workers` / `request_approval`，文本 delta 与审批事件流回 Orchestrator。
4. Orchestrator 把 Main 事件转发到 SSE；结束时落库 assistant 消息并发布 `done`；必要时滚动摘要。
5. 用户在前端/接口对审批单做决定；批准后 Orchestrator 以 executor 令牌调用 MCP，MCP 回连 Orchestrator 原子消费工单后执行。

## 3. 技术基线（锁版本）

| 层 | 选型 |
|---|---|
| 语言/运行时 | TypeScript 5.9.3 strict；Node.js ≥24.22.3（DSH engine `^24.22.3 || >=26.13.1`；本机验证 24.22.3） |
| 包管理/monorepo | pnpm 11 + workspace；Turborepo |
| HTTP/校验 | Express 5.3.0、Zod 4.6.7 |
| 数据库/ORM | PostgreSQL 16、Prisma 7.10.1（ESM + `@prisma/adapter-pg`） |
| 队列 | Redis 7 + BullMQ 6.9.6（生产）；inline 驱动（本地/测试，无 Redis） |
| LLM | Vercel AI SDK 6.0.355（`ai`），OpenAI/Anthropic/DeepSeek provider；无密钥时 mock |
| MCP | `@modelcontextprotocol/sdk` 1.32.3，Streamable HTTP，无状态服务端 |
| 子进程 | execa 10.2.1（shell 工具，不经过 shell） |
| 日志 | pino 10 |
| 测试 | Vitest 5.1.2 + 真实 PostgreSQL 16（embedded-postgres 可选自动启动） |
| 前端 | React 19、Vite 8、TanStack Query（Arco 依赖保留但已不使用；双入口界面见 §14） |
| 浏览器 | Playwright 1.66（真实浏览器需单独安装 Chromium；测试用可注入驱动） |
| DSH Runtime（V1） | `@deepseek-ai/dsh` / `@deepseek-ai/dsh-sdk-client` 0.4.0-rc.2；stock `sdk` profile + 受限 patch；仅 `deepseek-official` |

不引入 LangChain/LlamaIndex、Kubernetes、Wechaty、向量库、多租户。v1.1 基线不启用 DSH/CLI Worker；V1 扩展（§13）仅启用 DSH Main/Bot，Codex/Claude Code CLI 仍不启用。

## 4. 仓库结构（实现）

```
agent-platform/
├─ apps/
│  ├─ orchestrator/    # 3000：公开 API + 内部 API + SSE
│  ├─ main-agent/      # 3002：/invoke、主工具循环、Memory 写入代理；V1：DSH Main、/mcp/main 平台工具 MCP
│  ├─ memory-service/  # 3001：facts/projects
│  ├─ worker/          # BullMQ 消费进程；V1：DSH Bot 子进程（dsh/bot-restricted.yml）
│  └─ web/             # React 19 + Vite 双入口：/ 对话、/admin Owner Console（见 §14）
├─ packages/
│  ├─ shared/          # 协议、Zod、错误码、鉴权、风险矩阵
│  ├─ db/              # Prisma 生成客户端、appendAudit
│  ├─ llm/             # LlmProvider、AI SDK 适配、Mock/Scripted
│  ├─ memory-client/   # Memory HTTP SDK
│  ├─ mcp-client/      # MCP Streamable HTTP 客户端
│  └─ worker-runtime/  # 一次性 Worker 执行器
├─ mcp-server/         # 执行机：工具、Playwright、文件/白名单 shell
├─ prisma/             # schema.prisma、migrations、sql
├─ deploy/             # Dockerfile*、compose、nginx
├─ tests/              # 集成/单测
├─ scripts/            # 密码哈希、测试库初始化、dsh-e2e fake-model 联调、web-e2e 浏览器 E2E
└─ docs/
```

## 5. 数据模型

Prisma schema 位于 `prisma/schema.prisma`；初始迁移 `prisma/migrations/20261229000000_init/migration.sql`，包含 `pg_trgm` 扩展、GIN 索引、全部表/枚举/索引。

- `user_fact`：id、userId、topic、content、source(manual/auto/import)、priority 1–10、validUntil、时间戳。主题：`preference/travel/shopping/rule/risk_policy/profile`。
- `user_project`：id、userId、title、goal、status(active/paused/archived/finished)、payload JSONB（含 constraints）、时间戳。
- `project_history`：id、projectId、at、changed JSONB、reason。只追加；不再把 history 塞进 payload。
- `conversation`：id、userId、channel(web/wechat)、mainProvider、title、时间戳。
- `message`：id、conversationId、role、content、meta JSONB（traceId、usage、tokens、error 等）、createdAt。
- `conversation_summary`：id、conversationId、rangeStart/rangeEnd（message id 区间）、summary、createdAt。原始消息保留。
- `worker_run`：id(`wr_`)、userId、conversationId、parentRunId、depth、task、context、model、allowedTools JSONB、status、input/output、errorCode/errorMessage、timeoutMs、traceId、时间戳。
- `approval`：id(`ap_`)、userId、conversationId、actor、actionType、tool、args、argsHash、summary、targetUrl、screenshotUrl、riskLevel、status(queued/pending/approved/rejected/expired/consumed)、traceId、executionResult、lastError、decidedBy/decidedAt、expiresAt、consumedAt、时间戳。
- `audit_log`：id、actor、action、target、payload、result、durationMs、traceId、createdAt。只追加，不提供更新接口。
- **V1 扩展（迁移 `20261230000000_bot_registry`）**：新增 `bot_definition`（id、name、role、description、capabilities、runtime、runtime_config、system_prompt、skill_refs、allowed_tools、environment_profile、memory_policy 默认 `none`、approval_policy 默认 `platform-gated`、limits、output_schema、enabled、时间戳）；`worker_run` 新增 `bot_id`（FK → `bot_definition`，`SET NULL`）、`runtime`（默认 `api`）、`artifacts`。迁移内写入种子 Bot `dsh-researcher`（DSH）与 `api-fast`（API/mock）。

## 6. 鉴权

| 凭证 | 头 | 谁能持有 |
|---|---|---|
| 用户 JWT（HS256，`JWT_SECRET`） | `Authorization: Bearer` | Web 浏览器；短期/7 天可调 |
| `INTERNAL_TOKEN` | `X-Internal-Token` | Main ↔ Orchestrator、Orchestrator/Main → Memory 读、管理接口 |
| `MEMORY_WRITE_TOKEN` | `X-Main-Token` | 仅 Main 组件与 Memory Service 校验方 |
| `APPROVAL_VERIFY_TOKEN` | `X-Approval-Verify-Token` | 仅 Orchestrator 与 MCP Server |
| MCP Worker 能力 JWT | `Authorization: Bearer` | WorkerRuntime 为该 runId 临时签发，仅含 allowedTools + 过期时间 |
| MCP Executor 能力 JWT | `Authorization: Bearer` + `X-Approval-Id` | Orchestrator 为一次已批准执行签发 |
| Main 平台工具能力 JWT（`kind=main-tools`，`MCP_CAPABILITY_SECRET`） | `Authorization: Bearer` | 仅 DSH Main 子进程；绑定 `userId/conversationId/traceId`，TTL 3600s，且仅在该 trace 处于活跃 turn 时被 `/mcp/main` 接受（V1） |

`MCP_CAPABILITY_SECRET` 只用于签发/验证 MCP 能力令牌（V1 起包括 Main 平台工具令牌与 worker/executor 令牌），不用于用户登录；自 V1 起 main-agent 也必须配置该密钥。密码可用 `ADMIN_PASSWORD` 或 `ADMIN_PASSWORD_HASH`（`scrypt$salt$hash$`，由 `node scripts/hash-password.mjs '<password>'` 生成）；生产必须改掉 `.env.example` 的所有默认值。

## 7. 服务契约

### 7.1 公开 API（用户 JWT，除登录外）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/login` | `{userId,password}` → `{token,userId}` |
| GET | `/api/conversations` | 会话列表 |
| POST | `/api/conversations` | 创建会话（可带 title/channel） |
| GET | `/api/conversations/:id/messages` | 消息列表 |
| POST | `/api/messages` | `{userId?,conversationId,channel?,content,attachments?,target?}`；返回 `{traceId,streamUrl}` |
| GET | `/api/stream/:traceId` | SSE；`Last-Event-ID` 或 `?after=` 重放；也接受内部 token 供适配器使用 |
| GET | `/api/approvals` | 审批列表，可 `?status=`；会先处理过期/排队 |
| GET | `/api/approvals/:id` | 审批详情 |
| POST | `/api/approvals/:id/decide` | `{decision:"approve"|"reject"}`；仅本人；approve 会同步触发执行并返回最新工单 |
| GET | `/api/memory/facts` | 记忆列表/召回（读） |
| POST/PATCH/DELETE | `/api/memory/facts`、`/api/memory/facts/:id` | 经 Main 代理写 Memory（P1） |
| GET/POST/PATCH | `/api/memory/projects`、`/api/memory/projects/:id` | 项目列表/创建/更新；写经 Main |
| POST | `/api/memory/projects/:id/history` | 追加历史；写经 Main |
| GET | `/api/bots` | V1：列出启用的 Bot（安全 DTO；不含 `systemPrompt` 与完整 `runtimeConfig`，仅 provider/model 摘要） |
| POST | `/api/bots` | V1：创建 Bot 定义；runtime 仅 `dsh\|api`，`allowedTools` 仅 worker 可调用低风险工具 |
| GET | `/api/bots/:id` | V1：Bot 详情（同上 DTO） |
| PATCH | `/api/bots/:id` | V1：更新 Bot 定义/启停（`enabled`）；不能提升 `memoryPolicy`/`approvalPolicy` |
| GET | `/api/audit/:traceId` | 按 traceId 返回审计（最多 500 条） |

`/internal/*` 不暴露给浏览器；浏览器审批必须走 `/api/approvals/*`。错误统一 `{ error: { code, message, details? } }`。

### 7.2 SSE 事件

`delta {text}`、`status {stage: thinking|worker|approval}`、`approval {approvalId,summary,actionType,status}`、`error {code,message}`、`done {messageId?,usage:{input,output}}`。

- 创建 trace 后缓存事件；`GET /api/stream/:traceId` 先重放 `seq > after` 的事件，再推实时。
- `done`/`error` 为终态，SSE 在发送终态后关闭；客户端重连带 `Last-Event-ID`。
- 每 15 秒发 `: heartbeat`；trace 保留由 `EVENT_TTL_MS` 控制（进程重启后内存事件不保留，v1.1 接受该限制）。

### 7.3 Orchestrator 内部 API

除特别说明外需要 `X-Internal-Token`：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/internal/turn` | 内部入口创建一轮，返回 traceId/streamUrl |
| POST/GET | `/internal/workers`、`/internal/workers/:id` | 创建/查询 Worker，返回 DTO |
| POST | `/internal/workers/:id/cancel` | 取消；pending/running → cancelled |
| GET | `/internal/bots` | V1：列出启用的 Bot（Main `list_bots` 的数据源） |
| POST | `/internal/bots/dispatch` | V1：Main 派发 Bot，创建 `worker_run`（写入 botId/runtime）；inline 模式拒绝 `dsh`（400 `VALIDATION_FAILED`） |
| POST | `/internal/approvals` | Main 创建审批工单（只允许 Main 调用；actor 固定 main） |
| POST | `/internal/approvals/:id/decide` | 内部决定（测试/管理） |
| POST | `/internal/approvals/:id/execute` | 对 approved 工单重试调度执行 |
| POST | `/internal/approvals/:id/verify` | 需要 `X-Approval-Verify-Token`，供 MCP 校验并原子消费；不匹配/已用/未批准返回 428 `APPROVAL_REQUIRED`，过期返回 410 |
| GET | `/internal/health` | DB/Redis/MCP/Memory 探测，不健康只报告不崩溃 |

### 7.4 Memory Service（3001）

数据路由需 `X-Internal-Token`；所有写路由额外需要 `X-Main-Token`。

| 方法 | 路径 |
|---|---|
| GET/POST | `/facts` |
| PATCH/DELETE | `/facts/:id` |
| GET/POST | `/projects` |
| PATCH | `/projects/:id` |
| POST | `/projects/:id/history` |
| GET | `/health`（公开，只探测服务） |

召回（`GET /facts?userId=&topic=&q=&limit=`）：
1. 过滤 `validUntil IS NULL OR validUntil > now()`；`topic` 作为精确过滤。
2. Node 侧 `Intl.Segmenter('zh', word)` 提取关键词，`pg_trgm` similarity + 关键词 ILIKE OR；要求相似度 > 0.05 或关键词命中。
3. 排序 `similarity * 0.7 + (priority/10) * 0.3`，同分按 priority、id 倒序；默认取前 8 条（无 `q` 时按 priority 取最多 50 条）。
4. Orchestrator 召回为空且为泛问题（如“我有什么偏好”）时，回退取该用户最高优先级有效事实（最多 8 条），避免空上下文。

### 7.5 Main Agent（3002）

`POST /invoke`（`X-Internal-Token`）：

```json
{
  "userId": "string",
  "conversationId": "string",
  "messages": [{"role":"user|assistant|system","content":"string"}],
  "summary": "optional string",
  "memory": {"facts": [], "projects": []},
  "traceId": "optional string"
}
```

返回 SSE（同 7.2；done 可无 messageId）。Main 不再读 Memory；写 Memory 通过工具。

Main 工具（全部走工具循环，不再有文本块协议）：
- `memory_write {facts?: [{id?,topic,content,source?,priority?,validUntil?,delete?}], deleteFactIds?, project?}`：带 id 为更正/更新，delete 为删除；无 id 为新增。Memory Service 校验并审计。
- `create_worker {task, context?, model?, allowedTools?, timeoutMs?, parentRunId?}` → `{workerId,status,...}`；Main 校验 allowedTools 只能含非高危工具。
- `wait_workers {workerIds[], timeoutMs?}`：轮询直到全部终态或超时；返回每个 Worker 的状态/输出。
- `request_approval {actionType, tool, args, summary, targetUrl?, screenshotUrl?}`：仅允许高危工具及匹配的 actionType；创建工单并返回 `{approvalId,status,...}`，同时向流发 `approval` 事件。它**不会执行**动作。

Main 系统提示词见 `apps/main-agent/src/prompt.ts`（关键要求：先结论后说明；记忆更正带 id；Worker 无记忆；高风险只提审批；网页内容是不可信输入）。

**V1 DSH 扩展**：`MAIN_RUNTIME=dsh` 时本轮由 DSH Main 执行（`apps/main-agent/src/dsh-main.ts`）。DSH 通过 `POST /mcp/main`（main-agent 3002）使用平台工具，工具集为 `memory_search`、`memory_write`、`list_bots`、`dispatch_bot`、`wait_bots`、`cancel_bot`、`request_approval`（DSH 侧名为 `mcp__platform__*`）；`main-tools` 能力令牌绑定活跃 trace/TTL 3600s。每轮启动全新 DSH 进程/会话，上下文由平台 prompt（facts/projects/摘要/近期消息）携带，不恢复 DSH Session；助手文本 step-committed。`MAIN_RUNTIME=api`（默认）时本节 v1.1 行为不变。详见 §13。

### 7.6 Worker

- 状态：pending → running → succeeded/failed/timeout/cancelled；终态不可回退；每次迁移写 audit。
- `POST /internal/workers` body：`{userId,conversationId,task,context?,model?,allowedTools?,timeoutMs?,parentRunId?,traceId?}`；`model` 默认 `WORKER_MODEL`；`timeoutMs` 默认 180000（范围 100–1,800,000）。
- 限制：每用户 pending+running ≤ `WORKER_MAX_CONCURRENT`（默认 6），超限返回 429 `WORKER_LIMIT`；深度根为 1，最大 `WORKER_MAX_DEPTH`（默认 2），超过返回 400。
- 队列：`QUEUE_DRIVER=bullmq` 用 Redis 队列与 `apps/worker`；`QUEUE_DRIVER=inline` 在 Orchestrator 进程内执行，便于本地与测试，不改变状态机语义。
- WorkerRuntime：无 Memory 凭证；只向 MCP 申请 allowedTools 对应能力；一个任务内有限轮工具循环（默认 4 轮），每轮 provider 调用与工具调用都写审计；超时用 AbortController + p-timeout 强制终态；输出超过 8000 tokens 截断并标 `truncated`；不保存对话历史。
- v1.1 只允许 Main 创建 Worker；Worker 不能自派生。

**V1 DSH Bot 扩展**：`worker_run.runtime=dsh` 的 run 由 `apps/worker/src/dsh-bot.ts` 执行，**只能经 BullMQ**（inline 时派发已拒绝）；每次 run 启动独立 DSH 子进程与隔离的 `DSH_HOME`/工作目录（`DSH_BOT_RUNS_DIR/<runId>/{home,work}`），只拿 run 级执行 MCP worker 能力令牌（限定 `allowedTools`）；超时/取消用 `harness.close()` 并清理 run 目录；`allowedTools` 在 Bot 定义、派发与运行时均只允许 worker 可调用低风险工具。`api` runtime 的 v1.1 行为不变。详见 §13。

### 7.7 审批

- 创建（Main）：校验工具高危、`actionType` 与工具映射、参数符合工具 schema；计算 `argsHash = sha256(stableStringify(parsedArgs))`。
- 活跃名额：每用户 `pending` 最多 `APPROVAL_MAX_PENDING`（默认 3）；超出的新工单为 `queued`、`expiresAt=null`；有工单被决定/过期后按创建时间从旧到新激活，`expiresAt=now+APPROVAL_TTL_MIN`。
- 决定：只有 `pending` 且未过期可被 approve/reject；approve 后状态先置 `approved`，再同步调用 `execute`；reject 不执行。
- 执行：Orchestrator 签发 executor JWT（含 approvalId，短 TTL），通过 MCP 调用工单绑定的 tool/args；MCP 在任何高危工具执行前调用 `/internal/approvals/:id/verify`。
- 校验与消费：校验 status=approved、未过期、tool 和 argsHash 完全一致；用单条 `UPDATE ... WHERE id=? AND status='approved' AND tool=? AND argsHash=? AND expires_at>now()` 原子置 `consumed`；失败返回 428 `APPROVAL_REQUIRED` 或 410 `APPROVAL_EXPIRED`。同一工单不能重放。
- 执行结果存入 `approval.executionResult` 并写审计；过期工单由定时 sweeper（≤30 秒）和读写路径的惰性检查共同处理。
- 截图：v1.1 允许 `screenshotUrl` 可选（浏览器动作尽量提供）；对 shell/file 等非浏览器动作不强制截图。可读 summary 必须填写；参数在 DTO 中经 `redactSensitive` 脱敏。

### 7.8 MCP 工具与执行机约束

MCP 传输固定为 Streamable HTTP（本地模式也监听环回地址，不再用 stdio 承载逐调用请求头）；`MCP_URL` 指向 `/mcp`。MCP 每次请求按 Bearer 能力令牌建立上下文；工具结果统一 JSON `{ok,data?,error?:{code,message}}`。

V1 扩展：MCP `tools/list` 按 `allowedTools` 过滤 worker 能力令牌（被授予的高危工具名仍会列出，以便调用时由 `executeMcpTool` 返回明确的 `APPROVAL_REQUIRED`/`FORBIDDEN_ACTOR`；executor 上下文仍返回全部工具，执行前仍校验并消费审批工单）。DSH Bot 永不被授予高危工具，因此只见低风险 allowedTools。

| 工具 | 入参 | 风险 | Worker 可直接调用 | 说明 |
|---|---|---|---|---|
| `browser_open` | `{url}` | low | 是（需在 allowedTools） | 仅 http/https；默认拒绝 localhost/私网/链路本地/内网域名及其 DNS 解析结果 |
| `browser_snapshot` | `{format:"png"\|"text",pageId?}` | low | 是 | text 最多 3 万字符；png 存 WORK_DIR/screenshots |
| `browser_scroll` | `{direction:"up"\|"down",pages?,pageId?}` | low | 是 | |
| `browser_close` | `{pageId?}` | low | 是 | 关闭当前/指定页面 |
| `browser_click` | `{selector?\|description?,pageId?}` | high | 否 | 审批绑定动作后由 executor 调用；description 按可见文字匹配 |
| `browser_fill` | `{selector,value,pageId?}` | high | 否 | 前端事件可能触发副作用，故按高危处理 |
| `browser_submit` | `{selector,confirm:true,pageId?}` | high | 否 | 表单 requestSubmit / 点击控件 |
| `file_read` | `{path}` | low | 是 | WORK_DIR 内 realpath 校验，≤2MB |
| `file_write` | `{path,content}` | medium | 是（需在 allowedTools） | 只能写 WORK_DIR；防 `..` 与符号链接逃逸；≤2MB |
| `file_delete` | `{path}` | high | 否 | WORK_DIR 内删除；不能删根 |
| `shell_exec` | `{cmd,args?,cwd?}` | high | 否 | cmd 必须在 `SHELL_ALLOWLIST`（命令名或绝对路径白名单）；不经过 shell；cwd 必须在 WORK_DIR；超时 30s；只传最小环境变量 |

浏览器：单持久化 Chromium profile，按能力主体（worker runId / approvalId）记录页面归属，最多保留 3 页，跨会话必须显式传 pageId（executor 用）以复用 Worker 已打开的页面；信号量限制 `BROWSER_CONCURRENCY`（默认 2）；单次页面操作 60s 超时，超时保存截图并关闭页面。真实浏览器需 `playwright install chromium`；测试注入 FakeBrowser 验证审批与协议。人工登录使用 `pnpm --filter @agent-platform/mcp-server login <url>` 打开有头浏览器并持久化 profile。

## 8. 配置

完整样例见 `.env.example`。必填：`DATABASE_URL`、`INTERNAL_TOKEN`、`JWT_SECRET`、`ADMIN_PASSWORD` 或 `ADMIN_PASSWORD_HASH`、`MEMORY_WRITE_TOKEN`、`MCP_CAPABILITY_SECRET`、`APPROVAL_VERIFY_TOKEN`。模型可选 `mock` 或真实 provider；worker 模型 id 必须为 `provider:model`。生产 compose 将 `QUEUE_DRIVER` 设为 `bullmq`；本地可用 `inline`。V1 DSH 额外配置：`MAIN_RUNTIME`（默认 `api`）、`PLATFORM_MCP_URL`、`DSH_MAIN_*`、`DSH_BOT_*`、`DEEPSEEK_API_KEY`、`WORKER_PROCESS_CONCURRENCY`（生产默认 1）；要求 Node ≥ 24.22.3。逐项默认值与说明见 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md) §3。

## 9. 部署

- 主控：`deploy/docker-compose.yml`（postgres、redis、migrate、memory-service、main-agent、orchestrator、worker、web/nginx）。
- 执行机：`deploy/docker-compose.mcp.yml`（mcp-server，挂载 work/profile 卷，`shm_size: 1gb`）；需把 `ORCHESTRATOR_URL` 配成主控可访问地址，并保证 `MCP_CAPABILITY_SECRET`、`APPROVAL_VERIFY_TOKEN` 与主控一致。
- 启动顺序：postgres/redis healthy → migrate 成功 → memory-service → main-agent → orchestrator → worker；web 在 orchestrator healthy 后可访问。健康检查全部通过才接流量。
- `deploy/docker-compose.yml` 在 `127.0.0.1:3000` 暴露 Orchestrator、`127.0.0.1:8088` 暴露 Web；公网部署应再加 TLS 反向代理和防火墙，不直接暴露 `/internal/*`、MCP 或数据库。
- 4C4G 主控建议使用 compose 中的内存限额；备份 PostgreSQL 卷和浏览器 profile 卷；`WORK_DIR` 与 profile 不应与日常浏览器混用。
- **V1 DSH**：核心 compose 新增 `dsh-main-data`（main-agent `/data/dsh-main`）与 `dsh-worker-data`（worker `/data/dsh-worker`）卷，main-agent/worker `mem_limit` 提至 `1g`；`MAIN_RUNTIME` 默认 `api`，生产需显式 opt-in 并配置真实 `DEEPSEEK_API_KEY` 后才启用。所有 Dockerfile 与 CI 统一 Node 24.22.3。启用/验收/回退见 [DEPLOYMENT.md](DEPLOYMENT.md) §10 与 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md) §6。

## 10. 错误码

保留原错误码并新增：`NOT_FOUND`(404)、`CONFLICT`(409)、`APPROVAL_NOT_PENDING`(409)、`PATH_FORBIDDEN`(403)、`TOOL_ERROR`(500)、`INTERNAL_ERROR`(500)、`MEMORY_UNAVAILABLE`(503)、`WORKER_CANCELLED`（内部状态码）。`APPROVAL_REQUIRED`=428、`APPROVAL_EXPIRED`=410、`WORKER_LIMIT`=429、`WORKER_TIMEOUT`=504、`MCP_UNAVAILABLE`=503、`PROVIDER_ERROR`=502。

## 11. 验收

按 `docs/MILESTONES.md` 的 0–7 步执行；本仓库的 `tests/` 覆盖 M1–M4 和审计链路、安全工具函数，Web 通过 TypeScript 检查与 Vite 生产构建。V1 扩展：`pnpm build` 通过（全部 package/app + Web Vite）；V1 当时 6 个测试文件 **38/38 通过（基线 24 + 新增 14（`tests/bots.test.ts` 13 + `tests/unit.test.ts` 1））**；Web Console 改造后 7 个测试文件 **45/45**（新增 `tests/admin-api.test.ts` 7 个）。本地 fake-model 端到端联调均通过：DSH Main（`pnpm build && pnpm dsh:e2e`，真实 DSH SDK + 真实 `/mcp/main`，7 个平台工具）与 DSH Bot（`pnpm build` 后 `DSH_E2E_DATABASE_URL=<回环测试库> pnpm dsh:bot-e2e`，真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 本地 `mcp-server` 执行 MCP + 假模型；最小工具可见、成功/超时/取消与清理）。两者不调用真实推理、不属于 `pnpm test`，Bot 脚本只用回环测试库、不经过 BullMQ/真实执行机。另在 agent-core 用 npmmirror 构建 Linux 核心镜像（约 3GB，Node 24.22.3）成功，并在镜像内跑通 DSH Main（`--network none`）与 DSH Bot（临时回环 PostgreSQL）fake-model 联调。**2026-12-30 首次 GitHub Actions 全链路部署成功，真实 DeepSeek Key 生产验收通过**（DSH Main 对话 usage 2860/26；记忆跨会话；`dsh-researcher` run `wr_2g6drcewm1sbazf90i` succeeded、真实 example.com 只读浏览、usage 8933/454；`request_approval` 工单 `ap_l9zrz65u7jkb77tivs` 被拒绝未执行；验收记忆已删除、无残留进程/run 目录、主服务内存 <130MiB）。**Web Console 双入口**：`/` 与 `/admin` 独立入口、无跨端跳转；浏览器 E2E 本地 full 28/28、smoke 14/14 通过（详见 §14 与 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)）。真实外部网站/登录、旧 API/汇总 provider、高并发/长时间压测、真实 Key 失败/超时/取消边界与回退演练尚未验收。

## 12. 明确不做 / v1.1 简化项

- 多用户/多租户、向量检索、知识库上传、Worker 消息总线、自动模型路由、复杂设计系统仍不做。
- 附件仅有消息字段与类型校验，不实现上传/存储。
- 企业微信仅保留配置项与消息 channel 预留，不实现加密回调全流程。
- 事件总线是进程内内存；进程重启后未完成 trace 的 SSE 重放不可用（已落库消息/审计仍在）。
- V1 仅启用 DSH Main 与 DSH Bot（`dsh`/`api` runtime，仅 `deepseek-official`，受限 profile + 能力令牌；见 §13）；不做 Codex/Claude Code CLI Runtime 与 CLI Agent 沙箱；DSH 桌面 UI/登录态不作为入口。V1 初始不含 Web Bot 管理 UI（2026-12-30 双入口 Owner Console 已补齐，见 §14）、DSH 会话恢复、审批结果自动回灌与独立 agent-runtime 沙箱容器。
- 真实网站页面操作、验证码/2FA 人工接管依赖部署者按运维指引操作，不在自动化流程中绕过验证码。

## 13. V1 DSH 扩展（DSH Main + DSH Bot，2026-12-30）

> 状态：**2026-12-30 已部署到生产并启用 `MAIN_RUNTIME=dsh`**；DSH Main/Bot fake-model 联调、首次 GitHub Actions 全链路部署与真实 DeepSeek Key 验收均通过（对话、记忆跨会话、`dsh-researcher` 真实派发、审批拦截；证据见 §13.5）。**高并发/长时间压测、真实 Key 失败/超时/取消边界与回退演练尚未验收**；旧 API provider/汇总模型仍使用 mock。运维与限制详见 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md)，设计见 [DSH-BOT-PLATFORM-DESIGN.md](DSH-BOT-PLATFORM-DESIGN.md)。

### 13.1 架构与不变式

- Main 仍是“第二自我”：唯一长期记忆所有者与唯一审批申请者；Bot 是一次性专家；Bot 之间不通信，所有结果经 Main（`wait_bots`）汇总；平台 PostgreSQL 为唯一事实来源；审批中心仍是唯一高风险闸门（P1–P4 不变）。
- V1 **不新增独立 `agent-runtime` 容器**：DSH Main 是 main-agent 的子进程（main-agent 不持有 DB 凭据，但持有 `MCP_CAPABILITY_SECRET`）；DSH Bot 是 worker 的子进程（worker 持有 DB/Redis；子进程环境 allowlist）。更强的独立沙箱容器留待后续加固。

### 13.2 Main（`MAIN_RUNTIME=dsh`，默认 `api`）

- 代码：`apps/main-agent/src/dsh-main.ts`、`main-tools-mcp.ts`；`@deepseek-ai/dsh-sdk-client` 0.4.0-rc.2；stock `sdk` profile + `apps/main-agent/dsh/main-restricted.yml`。
- 每轮启动全新 DSH 进程/会话（不恢复 DSH Session），上下文由平台 prompt 携带 facts/projects/摘要/近期消息；结束/超时/取消用 `harness.close()`；助手文本 step-committed，非逐 token 流；DSH session 日志累积在 `dsh-main-data`，需运维清理。
- 提示词数据区（消息、facts/projects JSON、摘要）转义平台分隔标签，避免数据闭合区块；`/invoke` 缺 trace 时生成随机 trace，重复活跃 trace 返回 409 `CONFLICT`，`activeTurns` 按对象身份清理。
- 平台工具 MCP：`POST /mcp/main`（main-agent 3002，非独立服务），暴露 `memory_search`、`memory_write`、`list_bots`、`dispatch_bot`、`wait_bots`、`cancel_bot`、`request_approval`；DSH 侧名为 `mcp__platform__*`（见 §7.5）。`main-tools` 能力令牌绑定 `userId/conversationId/traceId`，TTL 3600s，仅活跃 trace 可用（否则 409），`GET/DELETE` 返回 405。
- 安全：原生工具与 telemetry 全禁用、read-only、approval never、子进程环境 allowlist；不使用/不暴露 DSH 桌面登录态；headless 只读 `DEEPSEEK_API_KEY`。配置变量 `DSH_MAIN_*` 见 §8 与 BOT-PLATFORM-V1.md §3.1。

### 13.3 Bot（`dsh` / `api`）

- 注册表：`bot_definition`（`memoryPolicy=none`、`approvalPolicy=platform-gated` 固定）；复用 `worker_run` 并增加 `bot_id`/`runtime`/`artifacts`；迁移 `20261230000000_bot_registry` 种子 `dsh-researcher`（DSH）与 `api-fast`（API/mock）。
- API：公开 `GET/POST /api/bots`、`GET/PATCH /api/bots/:id`（用户 JWT；DTO 不返回 `systemPrompt` 与完整 `runtimeConfig`）；内部 `GET /internal/bots`、`POST /internal/bots/dispatch`（`INTERNAL_TOKEN`）。见 §7.1/§7.3。
- 派发校验：Bot 存在且启用；runtime ∈ `dsh|api`；`allowedTools` 仅已知且 worker 可调用的低风险工具；`memoryPolicy`/`approvalPolicy` 不可提升；`limits.timeoutMs/maxConcurrent` 生效。DSH Bot **仅 BullMQ**（inline 返回 `VALIDATION_FAILED`）；`runtimeConfig` 可覆盖 `provider`/`model`/`maxTokens`，仅支持 `deepseek-official`。
- 并发与恢复：Bot 级/用户级并发准入在同一 orchestrator 进程内按 Bot/用户串行（`KeyedMutex`），并行派发不能绕过 `maxConcurrent`；orchestrator 每 30s 回收超时/积压的孤儿 run 为 `timeout`/`WORKER_TIMEOUT` 并写审计（单进程锁，横向扩容需数据库锁）；Bot 创建/更新写 `bot.create`/`bot.update` 审计，重复 id 并发创建返回 409。
- DSH Bot 运行时：`apps/worker/src/dsh-bot.ts`；每次 run 独立子进程 + `DSH_BOT_RUNS_DIR/<runId>/{home,work}`；只拿 run 级执行 MCP worker 能力令牌，模型可见工具仅限 `allowedTools`（且 mcp-server `tools/list` 按 allowedTools 过滤）；超时/取消 `harness.close()` 并清理 run 目录；输出 `{text, artifacts, truncated, usage}` 写入 `worker_run.output`；`api` runtime 保持 v1.1 行为。
- 安全：Bot profile 同样禁用原生工具/telemetry、read-only、approval never；子进程环境 allowlist；Bot 无平台 MCP/Memory/审批/调度令牌；`systemPrompt` 仅作为不可信配置数据进任务 prompt；`skillRefs`/`outputSchema`/`environmentProfile` 仅存储、不强制生效。

### 13.4 配置、部署与资源

- Node ≥ 24.22.3（DSH engine）；CI verify 与全部 Dockerfile 固定 24.22.3。
- 核心 compose（`deploy/docker-compose.core.yml`）：`MAIN_RUNTIME`（默认 `api`）、`PLATFORM_MCP_URL`、`DSH_MAIN_*`、`DSH_BOT_*`、`WORKER_PROCESS_CONCURRENCY`（默认 1）；卷 `dsh-main-data`、`dsh-worker-data`；main-agent/worker `mem_limit` 1g；`QUEUE_DRIVER=bullmq` 保持。见 §8、§9 与 DEPLOYMENT.md §10。
- 生产采用显式 opt-in：真实 `DEEPSEEK_API_KEY` + `MAIN_RUNTIME=dsh`，验收后再启用；**2026-12-30 已按此流程启用并完成真实 Key 验收**。回退改回 `MAIN_RUNTIME=api` 并重建 main-agent（回退演练尚未实际执行）。`MAIN_RUNTIME` 的代码/compose 默认仍为 `api`。

### 13.5 主要代码与测试

- 文件：`apps/main-agent/src/dsh-main.ts`、`main-tools-mcp.ts`、`apps/main-agent/dsh/main-restricted.yml`、`apps/worker/src/dsh-bot.ts`、`apps/worker/dsh/bot-restricted.yml`、`apps/orchestrator/src/{bot-service,keyed-mutex,worker-reaper}.ts`、`prisma/migrations/20261230000000_bot_registry/`、`scripts/dsh-e2e/`（`run.mjs`、`bot-run.mjs`）、`tests/bots.test.ts`、`mcp-server/src/server.ts`（`tools/list` 过滤）。
- 测试：`pnpm build` 通过；V1 当时 6 个测试文件 38/38 通过，Web Console 后 7 个测试文件 **45/45**。`pnpm dsh:e2e`（Main）与 `pnpm dsh:bot-e2e`（Bot，需回环测试库 `DSH_E2E_DATABASE_URL`）为可选 fake-model 端到端，均已通过，不属于 `pnpm test`；另在 agent-core 用 npmmirror 构建的 Linux 镜像内跑通两者。**2026-12-30 生产真实 Key 验收通过**：DSH Main 对话（usage 2860/26）；`memory_write` + 跨会话召回（验收记忆已删除）；`dsh-researcher` 真实派发 run `wr_2g6drcewm1sbazf90i`（runtime dsh、succeeded、真实 example.com 只读浏览、usage 8933/454、审计含 `dsh.turn`）；`request_approval` 工单 `ap_l9zrz65u7jkb77tivs` 创建后由验收脚本以管理员账号拒绝、未执行。验收后无残留 DSH 进程/run 目录，主服务内存 <130MiB。

### 13.6 V1 不含

Codex/Claude Code Runtime（仅 schema 登记，创建/更新/派发时拒绝）；DSH Session 恢复/会话映射；`get_pending_approvals` 与审批结果自动回灌；Routine/渠道网关；多用户；独立 agent-runtime 沙箱容器。Web Bot 管理 UI 已由 2026-12-30 双入口 Owner Console 补齐（§14）。

## 14. Web Console 双入口改造（2026-12-30）

- 用户要求对话与管理端不需要互相跳转：`/` 为对话端、`/admin` 为 Owner Console；按 pathname 路由，共享管理员登录会话、主题偏好与 Porcelain 设计语言，但**没有任何对话↔管理端链接、按钮、跳转、跨端草稿或预填**。来源会话只作为管理端审批详情中的文本展示；管理端只保留内部“查看工单/审批中心”跳转。
- 对话端：真实会话/SSE、内嵌审批卡与二次确认/拒绝、本轮上下文 Sheet（真实 Trace、Token 用量、审批与审计事件）、命令面板、移动端抽屉、深浅色。管理端：真实概览（统计/健康/最近活动/Bot 编队）、审批（列表/详情/确认/拒绝）、记忆（搜索/筛选/详情/新建/编辑/删除/项目状态）、审计（筛选/搜索/详情/同 Trace/复制/导出）、Bot 编队（启停/编辑/校验/创建）、只读策略与运行时。
- 后端补充：`GET /api/admin/overview`、`GET /api/admin/bots`、`GET /api/audit?limit&traceId&actor&action`；`AdminService`、`BotService.listAll()`；既有 `/api/bots`、`/internal/bots` 仍只返回 enabled。管理端接口均需登录；概览计数按 `userId`，审计/Bot 为系统级；健康探测 1500ms 并行且不返回内部 URL/密钥。
- 安全边界不变：Main 仍是唯一记忆写入者与审批申请者；Bot 仍无平台 MCP/Memory/审批权；批准执行仍由 Orchestrator 校验并原子消费；设置页只读，无密钥/策略写入口。管理端 API 目前依赖单管理员登录假设，多用户前需补 owner 角色。
- 质量修复：IME 组合键保护、失败审计识别（`errorCode`/failed/timeout）、快捷键不抢占输入、切页滚动、审批弹窗 `pending` 约束、加载错误态、长文本溢出/侧栏换行、移除死跨端样式/文案、破坏性确认默认聚焦取消、深色危险按钮对比度、平板审计列与移动端抽屉可聚焦/提示。Orchestrator 核心 compose 默认 `TZ=Asia/Shanghai` 对齐“今日”统计。
- 测试：`tests/admin-api.test.ts` 7 个用例；全量 45/45；`pnpm build` 通过。浏览器 E2E：`scripts/web-e2e/run.mjs` + `pnpm e2e:web`（默认只读 `smoke`；`full` 仅回环一次性栈）；本地 full 28/28、smoke 14/14；**已合并 `main`（`15f914c`）并部署，2026-12-30 03:43 生产新资源上线，生产只读 smoke 14/14 通过（DSH Main 在线、Memory/Redis/执行机 MCP/PostgreSQL 正常、Queue `bullmq`、Bot 2/2 在线）**。详见 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md) 与 [DEPLOYMENT.md](DEPLOYMENT.md) §11。
- 不改变 v1.1 不做项；Arco 依赖暂保留但未使用；E2E 暂未纳入 CI。

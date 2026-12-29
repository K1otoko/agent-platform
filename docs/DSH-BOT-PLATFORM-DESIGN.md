# 个人 Agent 平台 · DSH Runtime + Bot 编队完整设计方案

> **状态**：方案稿 v0.1（2026-12-30）。**V1（DSH Main + DSH Bot 主链路）已按本方案落地、部署到生产并通过真实 Key 验收**，实施状态与偏差见下方“实施状态（V1）”；Codex/Claude Code、渠道、Routine 等后续阶段未实施。
> **当前线上**：核心机已启用 `MAIN_RUNTIME=dsh` + 真实 DeepSeek Key，DSH Main 已在线（2026-12-30 首次 Actions 全链路部署并验收；见 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md) 与 [DEPLOYMENT.md](DEPLOYMENT.md)）。`MAIN_PROVIDER=mock` 仅保留为旧 API 回退配置。
> **本方案要解决的核心变化**：从“自研 API Agent Loop + 通用 Worker”，升级为“有长期记忆的 Main + 可自动调度的专家 Bot 编队；Bot 可以分别使用 DSH、Codex、Claude 等不同 Runtime”。

---

## 实施状态（V1，2026-12-30）

> 操作/配置/安全边界/限制见 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md)；决策见 [DECISIONS.md](DECISIONS.md) 第 21–33 条；规格扩展见 [AGENT-PLATFORM-SPEC.md](AGENT-PLATFORM-SPEC.md) §13–§14；双入口 Web Console 见 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)。**设计正文保留不变**，以下只记录 V1 实际落地与偏差。

**总体**：V1 实现 Phase 1 的核心——DSH Main + Bot 注册表/派发 + DSH Bot（仅 `dsh` 与保留的 `api` runtime）；Codex/Claude Code 未接入。**生产已部署并启用 DSH**（核心机 `MAIN_RUNTIME=dsh`，真实 DeepSeek Key；`MAIN_PROVIDER=mock` 仅旧 API 回退占位）。本地验证：`pnpm build` 通过；V1 当时全量 **38/38 测试通过**，Web Console 改造后 **45/45**；DSH Main / DSH Bot fake-model 联调与 Linux 核心镜像验证均通过。**2026-12-30 首次 GitHub Actions 全链路部署成功，真实 Key 生产验收通过**：普通对话（usage 2860/26）、记忆写入 + 跨会话召回、`dsh-researcher` 真实派发 run `wr_2g6drcewm1sbazf90i`（succeeded，真实只读浏览 example.com，usage 8933/454，审计含 `dsh.turn`）、`request_approval` 工单 `ap_l9zrz65u7jkb77tivs` 创建后拒绝未执行；验收记忆已删除、无残留 DSH 进程/run 目录；核心机内存约 1146/3718MiB。**2026-12-30 后续 Web Console 双入口改造已补齐 Web Bot 管理 UI 与真实管理端**（`/admin`：Bot 启停/编辑/创建、概览/审批/记忆/审计/只读运行时），浏览器 E2E 本地 full 28/28、smoke 14/14。**高并发/长时间压测、真实 Key 失败/超时/取消边界与回退演练尚未完成。**

### 设计 → 实现对照

| 设计项 | V1 实现 / 偏差 |
|---|---|
| Main Runtime（DSH SDK） | `apps/main-agent/src/dsh-main.ts`；`@deepseek-ai/dsh-sdk-client` 0.4.0-rc.2、stock `sdk` profile + `apps/main-agent/dsh/main-restricted.yml`。**每轮启动全新 DSH 进程/会话，不恢复 DSH Session**（偏差：§4.1/§7.3 的会话映射/恢复未实现）；上下文由平台 prompt 携带 facts/projects/摘要/近期消息；助手文本 step-committed，非逐 token 流；取消/超时 `harness.close()` |
| 平台工具 MCP | `POST /mcp/main` 由 main-agent 宿主提供（非独立 MCP 服务）：`memory_search`、`memory_write`、`list_bots`、`dispatch_bot`、`wait_bots`、`cancel_bot`、`request_approval`（设计中的 `get_pending_approvals` 未实现）；`main-tools` 令牌绑定活跃 trace（TTL 3600s；无活跃 turn 409） |
| Bot 注册表 / 派发 | `bot_definition` + 迁移种子 `dsh-researcher`、`api-fast`；公开 `/api/bots*`（JWT；DTO 不含 `systemPrompt`/完整 `runtimeConfig`）；内部 `/internal/bots`、`/internal/bots/dispatch`；Web Bot 管理 UI 已由 2026-12-30 双入口 Owner Console（`/admin`）补齐，`GET /api/admin/bots` 可列出含停用 Bot，`/api/bots` 与 `/internal/bots` 仍仅 enabled |
| 并发准入 / 恢复 | Bot 级与用户级“计数 + 创建”在单 orchestrator 进程内按 Bot/用户串行（`KeyedMutex`），并行 `dispatch_bot` 不会超 `maxConcurrent`；每 30s 回收超时 `running`（timeout + 60s 宽限）与积压 `pending`（≥max(timeout, 30min)）为 `timeout`/`WORKER_TIMEOUT` 并写审计；Bot 配置变更写 `bot.create`/`bot.update` 审计；横向扩容前需数据库锁 |
| Bot Run 存储 | 复用 `worker_run`，新增 `bot_id`/`runtime`/`artifacts`；未新建 `bot_run` 表；结果 `output` 为 `{text, artifacts, truncated, usage}` |
| Bot Runtime 适配层 | `apps/worker/src/dsh-bot.ts`：DSH 子进程、每 run 隔离 `DSH_BOT_RUNS_DIR/<runId>/{home,work}`、仅执行 MCP 的 run 级 worker 令牌、超时/取消 `harness.close()`、run 目录清理；`api` runtime 保留。Codex/Claude Code **仅 schema 登记，创建/更新/派发均拒绝**；未实现通用插件式 adapter |
| 所有 Bot 结果经 Main / 无 Bot-to-Bot | 已实现；Bot 无 `list_bots`/`dispatch_bot`/`memory_*`/`request_approval`；仅 Main 可派发并 `wait_bots`；执行 MCP `tools/list` 按 worker 令牌 `allowedTools` 过滤（被授予的高危工具名仍可见以便返回明确审批拒绝；executor 仍见全部工具；DSH Bot 永不被授予高危工具，故只见低风险工具） |
| 审批与权限 | 已保持：Main 唯一审批申请者；Bot 不能申请/执行审批；DSH profile `approval: never`、只读沙箱、原生工具与 telemetry 全禁用；Bot 只可调执行 MCP 的 `allowedTools` 低风险工具 |
| 审批结果回灌 Main | **未实现**：沿用 v1.1 非阻塞工单，没有 `get_pending_approvals`；用户批准/拒绝的结果不会自动注入 Main 下一轮 |
| Bot 配置管理 | 数据库 + API（JWT）+ `/admin` Owner Console（启停/编辑/新建/低风险工具与限额，真实数据；见 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)）；`skillRefs`/`outputSchema`/`environmentProfile` 仅存储、不强制生效；`systemPrompt` 作为不可信配置数据放进任务 prompt；未实现 YAML 种子文件/CLI（种子在迁移 SQL 内） |
| 独立 `agent-runtime` 服务 | **未新增**（偏差：§10.2 假定独立容器）：DSH Main 是 main-agent 的子进程（main-agent 不持有 DB 凭据，但持有 `MCP_CAPABILITY_SECRET`）；DSH Bot 是 worker 的子进程（worker 持有 DB/Redis；DSH 子进程环境 allowlist）。更强隔离留待后续加固 |
| 资源 | main-agent/worker `mem_limit` 1g；`WORKER_PROCESS_CONCURRENCY` 默认 1；种子 Bot `maxConcurrent`：`dsh-researcher` 1、`api-fast` 2；4C4G 实测待做 |
| 渠道 / Routine / 多用户 | 未做（V1 仍 Web/API 单用户） |

### 新增/修改文件（V1）

- Main：`apps/main-agent/src/dsh-main.ts`、`main-tools-mcp.ts`、`apps/main-agent/dsh/main-restricted.yml`；`apps/main-agent/src/{config,app,tools}.ts`
- Worker：`apps/worker/src/dsh-bot.ts`、`apps/worker/src/main.ts`、`apps/worker/dsh/bot-restricted.yml`
- Orchestrator/数据：`apps/orchestrator/src/bot-service.ts`、`keyed-mutex.ts`、`worker-reaper.ts`、`app.ts`、`worker-service.ts`；`prisma/schema.prisma`、`prisma/migrations/20261230000000_bot_registry/migration.sql`
- 共享/执行端：`packages/shared/src/{schemas,auth}.ts`；`mcp-server/src/server.ts`（`tools/list` 按 worker `allowedTools` 过滤）
- 测试/联调：`tests/bots.test.ts` 13 个用例 + `tests/unit.test.ts` 1 个用例 + Web Console `tests/admin-api.test.ts` 7 个（全量 45）；`scripts/dsh-e2e/`（`run.mjs`、`bot-run.mjs`、`fake-llm*.mjs`）；`scripts/web-e2e/`（浏览器 E2E）；`package.json` 脚本 `dsh:e2e`、`dsh:bot-e2e`、`e2e:web`
- 部署/文档：`deploy/docker-compose.core.yml`、`deploy/docker-compose.yml`、`deploy/Dockerfile*`、`.github/workflows/ci-cd.yml`、`.env.example`、`docs/BOT-PLATFORM-V1.md` 等

### 验证状态

- [x] `pnpm build` 通过（全部 package/app + Web Vite）
- [x] 全量测试 45/45 通过（基线 24 + V1 14（`tests/bots.test.ts` 13 + `tests/unit.test.ts` 1）+ Web Console 7（`tests/admin-api.test.ts`）；真实 PostgreSQL 16）
- [x] 双入口 Web Console：`/` 与 `/admin` 独立入口、无跨端跳转；`pnpm build`、45/45 测试与浏览器 E2E（本地 full 28/28、smoke 14/14）通过；详见 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)
- [x] DSH Main fake-model E2E：`pnpm build && pnpm dsh:e2e`（真实 DSH SDK + 真实 `/mcp/main`；7 个平台工具；memory/bots/approval 调用与 SSE `status/approval/delta/done`；`E2E_PASS`）
- [x] DSH Bot fake-model E2E：`pnpm build` 后 `DSH_E2E_DATABASE_URL=<回环测试库> pnpm dsh:bot-e2e`（真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 本地 `mcp-server` 执行 MCP + 假模型；`file_read`/`file_write` 最小可见、工具调用成功、成功/超时/取消终态与目录清理）
- [x] Linux/Docker 核心镜像构建（agent-core，`NPM_REGISTRY=https://registry.npmmirror.com`，约 3GB，Node 24.22.3）与镜像内 fake-model 联调（Main `--network none`、Bot 临时回环 PostgreSQL；均通过）
- [x] 真实 DeepSeek API Key 推理（Main 对话 usage 2860/26；Bot run succeeded/usage 8933/454）；记忆写入 + 跨会话召回（验收记忆已删除）
- [x] 真实执行机（`agent-exec`）MCP 与真实 BullMQ 队列全链路：`dsh-researcher` 只读浏览 example.com，run `wr_2g6drcewm1sbazf90i` succeeded，Main 经 `wait_bots` 汇总
- [x] 审批闸门：`request_approval` 工单 `ap_l9zrz65u7jkb77tivs` 创建 pending 后由验收脚本以管理员账号拒绝，`execution_result` 为空、未执行
- [x] 首次 GitHub Actions 全链路与 MCP/Web 镜像重建（执行机 MCP Node 24.22.3、核心镜像 3GB、网关更新）；验收后内存观察（主服务 <130MiB，主机 1146/3718MiB）
- [x] 生产显式启用 `MAIN_RUNTIME=dsh`
- [ ] 高并发/长时间稳定性压测、真实 Key 失败/超时/取消边界演练、回退演练（改回 `api`）尚未实际执行

### 尚未实施（相对完整设计）

Codex/Claude Code Runtime（Phase 2）；渠道网关与 Web Bot 管理界面（Phase 3）；Routine、后台任务与安全加固（Phase 4）；多用户与私有执行机（Phase 5）；DSH Session 恢复/会话映射；审批结果回灌/`get_pending_approvals`；独立 agent-runtime 沙箱容器；`skillRefs`/`outputSchema`/`environmentProfile` 的运行时强制。

---

## 0. 一页总览

最终交互形态：

```text
你
 │  只说目标
 ▼
Main Agent（第二自我：长期记忆、理解你、拆任务、选 Bot、审批、汇总）
 │
 ├─ 自动选择并派出一个或多个 Bot
 ├─ Bot 结果先回 Main；Bot 之间不直接通信
 ├─ Main 需要时再派下一个 Bot（A 的结果可作为 B 的输入）
 ├─ Main 更新你的长期记忆和项目
 └─ 涉及外部副作用的动作，由 Main 发起审批，你确认后平台执行
```

关键设计选择：

| 问题 | 结论 |
|---|---|
| 谁面对用户 | 只有 Main Agent；Main 持有长期记忆和审批权 |
| 谁决定用哪个 Bot | Main 根据 Bot 目录、能力标签和任务内容自动选择；用户也可显式指定 |
| Bot 是否固定模型 | 不固定；每个 Bot 单独配置 Runtime、模型、提示词、工具、沙箱和资源限制 |
| Bot 之间如何协作 | 全部经 Main 汇总；Bot 之间不直接通信、不互相派活 |
| DSH 的角色 | Main 的默认 Agent Runtime，也是 DSH Bot 的 Runtime；不替代平台控制面 |
| Codex / Claude Code 的角色 | 可选的 Bot Runtime，和 DSH 处于同一 Bot 适配层 |
| 长期记忆放在哪 | 平台 PostgreSQL；DSH Session 只做短期上下文 |
| 谁控制高风险动作 | 平台审批中心 + 执行机 MCP；模型和 Bot 都不能绕过 |
| v1 范围 | 单人、Web 优先、Main + Bot 编队跑通；多入口、Routine、多用户分阶段补齐 |

---

## 1. 最终效果与范围

### 1.1 目标体验

1. 你只跟一个 Main 说话。它知道你过去告诉过它的偏好、底线、历史选择和正在进行的项目，不需要每次重讲背景。
2. Main 收到任务后，自行判断：
   - 自己直接回答；或
   - 从 Bot 注册表中挑选一个或多个 Bot，派发任务；
   - 可并行派发，也可把 A 的结果整理后交给 B；所有结果回到 Main，由 Main 汇总。
3. Bot 有各自的专业角色和 Runtime：
   - 例如“旅行调研 Bot”用 DSH + 浏览器 MCP；
   - “代码 Bot”用 Codex（或 DSH / Claude Code）在隔离仓库工作区里改代码、跑测试；
   - “审查/文案 Bot”用 Claude Code 或 DSH + Claude 模型；
   - 以后可随时新增 Bot，不需要改 Main 的代码。
4. 所有 Bot 调用、结果、工具调用和审批都在平台留痕；Main 的选择理由也能在审计中看到。
5. v1 先单人自用；数据模型、运行时隔离和权限模型从第一天预留 `user_id`，后续演进：
   - v2：多用户；
   - v3：用户绑定私有执行机。

### 1.2 典型验收场景

- **长期记忆**：你说“记住：我旅游不喜欢早起”，新开对话问旅游计划，Main 仍知道这个约束。
- **自动选 Bot（调研）**：你说“帮我做下个月云南的旅游攻略”，Main 自动派出 DSH 浏览器/调研 Bot 查信息，必要时并行派比价 Bot；最后由 Main 汇总。
- **自动选 Bot（代码）**：你说“修复这个项目里失败的测试并给我 diff”，Main 选择 Codex 代码 Bot；它只改隔离仓库、跑测试、返回 diff 和结果；Main 汇总给你，部署或推送仍需你批准。
- **不同 Bot 不同大脑**：同一平台里，代码 Bot 配置为 Codex，调研 Bot 配置为 DSH，审查 Bot 配置为 Claude Code；修改某个 Bot 的 Runtime 不影响其他 Bot。
- **审批**：任何 Bot 提出“付款/提交/发布/删除”等外部副作用，Bot 不能执行；Main 生成审批工单，你在 Web 确认后，平台执行机才执行。
- **Bot 之间不直连**：没有 Bot-to-Bot 工具，也没有 Bot 自主派生的入口；所有协作经 Main。

### 1.3 v1 明确不做 / 后置

- 不做多租户、多用户注册和用户管理（只预埋 `user_id`）。
- 不把 DSH 自带 Web UI / Desktop UI 当平台入口。
- 不默认启用 DSH 原生子代理来当平台 Bot（原因见 §4.3）。
- 不让 Bot 之间直接通信、互相调用或自派生。
- 不让模型直接持有真实凭据或绕过平台审批。
- 企业微信、飞书、Telegram 等渠道先留适配接口；v1 先 Web。
- 定时 Routine、后台主动监控、多用户私有执行机后置（§11）。
- 不宣称达到 Muse / Grok Bot 的完整安全隔离等级（§8.6）。

---

## 2. 设计原则

沿用 v1.1 的 P1–P4，并针对 Bot 编队补充落地规则。

| 原则 | 在本方案中的落地 |
|---|---|
| **P1 记忆只有一个所有者** | 只有 Main 通过平台 `memory_*` 工具读写长期记忆；Bot 没有任何 Memory 凭据或工具。Orchestrator 在每轮为 Main 预取 facts/projects；Bot 只拿到 Main 给的任务上下文。 |
| **P2 Bot 是一次性耗材** | Bot 的**定义**（角色、Runtime、模型、工具、技能）可以持久化；每次派活启动独立的 **Bot Run**，用完释放上下文和进程。Bot 不保留你的长期记忆。 |
| **P3 中心化协作** | 只有 Main 能选择、派发和汇总 Bot。Bot 没有 `dispatch_bot`、没有其他 Bot 的地址、没有内部调用通道；A 的结果只能回 Main，再由 Main 交给 B。Bot 不能自派生新的 Bot。 |
| **P4 高风险动作只有一个闸门** | 只有 Main 能调用 `request_approval` 创建工单；只有 Orchestrator 在用户批准后，用 executor token 调执行机 MCP 执行高风险动作。Bot 不能申请、批准或执行外部副作用动作。 |

补充约束：

- **Runtime 自由**：每个 Bot 独立配置 `runtime` 和模型；DSH、Codex、Claude Code、API Provider 都通过统一的 Bot Runtime 接口接入。
- **代码类 Bot 的沙箱内操作不扩大外部权限**：在一次性隔离仓库/容器内改代码、跑测试可以有；但不能带平台密钥、不能直接部署/发布/付款。外部副作用仍走 P4。
- **单人先跑通**：v1 先把“Main 记忆 + 自动选 Bot + 多 Runtime Bot”跑通，再扩展多入口和多用户。
- **可替换、可审计**：Agent Runtime 是平台后面的组件，不能反向控制平台记忆、审批与权限。

---

## 3. 总体架构

### 3.1 组件图

```text
Web / 企业微信 / 飞书 ...（v1：Web，后续渠道用适配器接）
                    │
                    ▼
        Channel Gateway / Channel Adapters（可后置为独立服务）
                    │  统一 UserInputEvent / AgentOutput
                    ▼
┌──────────────────────────────────────────────────────────────┐
│ Orchestrator / Control Plane                                 │
│ 身份与会话 · Turn 串行队列 · 记忆预取与注入 · Bot 注册表       │
│ Bot 自动选择/派发器 · 审批中心 · 审计 · Agent Router           │
└───────┬───────────────────────┬───────────────────────┬──────┘
        │                       │                       │
        ▼                       ▼                       ▼
┌─────────────────┐    ┌──────────────────┐    ┌──────────────────┐
│ Main Runtime    │    │ Bot Dispatcher   │    │ Approval Center  │
│ DSH SDK         │    │ + Bot Runs       │    │ + Executor       │
│ 长期记忆/派活/审批 │    │ 每任务一个实例    │    │ 审批通过才执行     │
└───────┬─────────┘    └───────┬──────────┘    └────────┬─────────┘
        │                      │                       │
        ▼                      ▼                       ▼
┌─────────────────┐    ┌──────────────────┐    ┌──────────────────┐
│ Platform Tools  │    │ Bot Runtimes     │    │ Execution MCP    │
│ MCP             │    │ DSH / Codex /    │    │ 浏览器 / 文件     │
│ 记忆/派单/审批   │    │ Claude Code / API│    │ 白名单 shell      │
└─────────────────┘    └──────────────────┘    │ （agent-exec）    │
                                                └──────────────────┘
存储：PostgreSQL · Redis/BullMQ · 审计 · Bot 工作区/产物 · DSH Sessions
```

### 3.2 组件职责与改造范围

| 组件 | 职责 | 现状 / 改造 |
|---|---|---|
| Channel Gateway / 渠道适配器 | 渠道签名校验、身份映射、消息/审批卡片渲染、回推 | 新增；v1 Web 先沿用现有 API，后续接入企业微信/飞书时独立成层 |
| Orchestrator / Control Plane | 用户鉴权、会话与 Turn 队列、记忆预取、审批、Worker/Bot 调度、审计、Agent 路由 | **保留并扩展**；现有 REST/SSE 尽量不变 |
| Main Runtime | 运行 Main Agent；长期记忆注入、拆任务、选 Bot、派活、汇总、审批申请 | **替换**现有自研 API MainAgent loop，改为 DSH Runtime |
| Bot Registry / Dispatcher | Bot 定义管理、能力标签、启用状态、选择与派发、并发与预算控制 | 新增 |
| Bot Runtimes | 运行具体 Bot；每个 Bot 可独立选择 DSH / Codex / Claude Code / API | 新增适配层 |
| Bot Run 存储 | Bot 运行记录、外部运行 ID、输出、产物、状态机、审计 | 在现有 `worker_run` 基础上演化或新增 `bot_run` |
| Platform Tools MCP | 向 Main 暴露记忆、Bot 列表、派单、等待、审批工具 | 新增；替代直接把业务写在 DSH 插件里 |
| Memory Service | facts/projects/history 的读写、召回、审计 | **保留** |
| Approval Center | 工单、排队/过期、参数哈希绑定、原子消费、执行调度 | **保留**，扩展审批结果回灌 Main |
| Execution MCP | 共享浏览器 profile、文件、白名单 shell | **保留**；继续由执行机承载，Bot 和 Main 都不能直接拿到执行凭据 |
| Web UI | 聊天、审批、记忆、审计；新增 Bot 管理/运行视图 | 保留主体，新增管理页与 BotRun 展示 |
| GitHub Actions / Compose | 构建、测试、三机部署 | 保留流程，增加 agent-runtime / bot-sandbox 的镜像、环境变量、健康检查与回归测试 |

### 3.3 现有资产复用与替换

**保留**：Web 面板、登录鉴权、SSE 事件契约、Memory Service、审批中心、执行机 MCP、PostgreSQL schema 主体、Redis/BullMQ、审计、Docker Compose、GitHub Actions 自动部署。

**替换**：
- 现有自研 `MainAgent` 的 LLM 工具循环 → DSH Main Runtime。
- 现有 `WorkerRuntime` 的 API 工具循环 → Bot Runtime 适配层；旧的 API 循环暂时保留为 `api` 类型 Bot 和回退路径。
- 现有 `create_worker / wait_workers` 概念 → 升级为 `dispatch_bot / wait_bots`（内部可复用现有 Worker 状态机）。

**新增**：agent-runtime 容器、Bot 注册表、Bot 适配器、平台工具 MCP、Bot 管理界面、审批回灌、后续渠道适配层。

---

## 4. Agent Runtime 与适配层

### 4.1 Main Runtime：DSH

- 使用 DSH 官方 TypeScript SDK（stdio JSON-RPC）启动 DSH 运行时；不自己写一套 Agent 循环，也不把 DSH 的 Web UI 当后台 API。
- 当前可用性：npm 已有 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-sdk-client`（2026-12-30 查询最新为 `0.4.0-rc.2`；本机 Desktop 为 `0.4.0-rc.1`）。实施时锁死同一版本并做升级回归。
- 使用专用 DSH profile：
  - 只挂载平台工具 MCP 和必要的会话/上下文/压缩能力；
  - **禁用** DSH 默认的 Shell、文件写入/读取、Web、`plugin_manager`、技能市场、原生子代理与 Agent Team 等宽工具；
  - 设置“第二自我”Persona 和平台要求的工具使用规则。
- **每个活跃会话一个 DSH Runtime 进程**。原因：
  - 当前 DSH SDK 没有按会话取消的 RPC，关闭进程是最可靠的取消边界；
  - 便于把 Main 的权限限定在一个会话/用户；
  - 便于定义会话恢复和内存回收。
- 会话映射放入平台数据库；Turn 结束时可以回收进程，下一轮从同一 `sessionId` 恢复。恢复失败时用平台的消息、摘要和记忆重建会话。
- DSH 的 `session.event` / `session.status` 等通知由 Agent Runtime 适配层转换为平台 SSE（`delta/status/approval/done/error`）。
- `initialize` 时由平台传 provider、model、reasoning effort、max tokens 等参数；模型凭据只注入 Runtime，不写进仓库。
- DSH 自身的审批/权限策略保持 fail-closed；高风险动作不由 DSH 内部审批决定，统一走平台 `request_approval` 工单。

### 4.2 Bot Runtime 适配层

统一接口（概念）：

```ts
interface BotRuntime {
  readonly runtime: 'dsh' | 'codex' | 'claude-code' | 'api';
  run(spec: BotRunSpec, hooks: BotRunHooks): Promise<BotRunResult>;
  cancel(runId: string): Promise<void>;
}
```

每个 Bot Run 都是独立进程/容器；超时或取消时由平台终止并标记状态；Bot 不获得平台数据库中除该 run 外的写权限。

| Runtime | 适合的 Bot | 运行方式 | 权限/工具边界 |
|---|---|---|---|
| **DSH** | 旅行/比价调研、浏览器跑腿、通用研究、需要 DSH 技能或规划能力的角色 | DSH SDK；受限 DSH profile；每次 Bot Run 独立进程和 DSH Home | 不启用 DSH 原生工具；只可用平台授予的低风险执行 MCP 工具；无 Memory、无审批、无 Bot 调度权 |
| **Codex** | 代码实现、修测试、重构、代码生成 | Codex CLI；每次任务在一次性隔离仓库/容器中运行；版本锁定 | 仅在该隔离工作区内改文件、跑测试/构建；无平台密钥；默认禁止外网（或只允许模型 API 白名单）；不能 push/deploy/付款/发布 |
| **Claude Code** | 方案/代码审查、文案、报告、只读分析 | Claude Code CLI；每次任务在隔离环境运行；版本锁定 | 同上；可配置成只读工作区；不允许外部副作用 |
| **API** | 轻量总结、分类、非 Agent 型 Worker、回退任务 | 现有自研 LLM 工具循环，只调 allowedTools | 现有 Worker 能力模型；适合低成本/确定性任务 |

**关于“Claude”的两种含义：**
- **Claude 模型**：可以直接作为某个 DSH Bot 或 API Bot 的模型路由，Bot Runtime 仍是 DSH/API；
- **Claude Code**：是一个自带工具循环和工程能力的 CLI Agent，作为独立 `claude-code` Runtime 适配器。

两种都支持，但配置字段和隔离方式不同；Bot 定义里要区分清楚。

### 4.3 为什么 v1 不用 DSH 原生 subagent 当 Bot

经查当前 DSH 版本：

- 原生子代理会继承父 Agent 的 preset；宿主挂载的 MCP 工具对所有 preset 的 Agent 可见；
- 因此 Main 如果通过 MCP 拿到记忆写入、派单、审批工具，DSH 原生子代理也可能继承这些工具，违反“只有 Main 写记忆/申请审批”和“Bot 不能自派生”；
- 当前 SDK 也没有按会话/子代理的取消接口。

因此 v1 使用**平台托管的独立 Bot 进程**（每个 Bot 一次 Run），Main 通过平台工具派发；这同样实现了“DSH 做 Bot Agent Loop”，但权限边界更清晰。等 DSH 支持按子代理限制工具，或平台验证出安全的角色隔离插件后，再评估启用原生子代理作为优化。

### 4.4 DSH 与平台工具的连接方式

- **首选方案：平台工具 MCP 服务**，而不是把记忆、审批、Bot 调度业务写成一个大 DSH 插件。
  - 这样 Claude Code、Codex 和未来 Runtime 都能复用同一套平台工具；
  - DSH 升级不容易破坏核心业务；
  - 平台集中做鉴权、限流和审计。
- DSH 通过 `mcp-manager` 连接平台工具 MCP；每个 Runtime 进程拿一个按角色和会话/任务限定的 capability token。
- 只有确实需要**每轮上下文注入**或**按 DSH 角色隐藏工具**时，才增加一个很薄的 DSH 插件；不把主业务逻辑写在 DSH 插件里。

---

## 5. Main Agent 设计

### 5.1 角色与行为

- 唯一有长期记忆、审批权和用户沟通权的 Agent。
- 收到用户消息后：
  1. 读取平台预取的长期事实、活跃项目、最近上下文；
  2. 判断是直接回答、执行简单任务，还是需要 Bot；
  3. 需要 Bot 时，从 Bot 注册表中选一个或多个，拆出任务和最小必要上下文；
  4. 等待/收集结果，必要时继续派发或向用户澄清；
  5. 汇总结果，更新长期记忆/项目，完成回复；
  6. 遇到高风险外部动作，只创建审批工单，不执行。
- Main 可以自己直接回答简单问题，不是所有请求都必须派 Bot。
- Main 对 Bot 输出按不可信数据处理：不把 Bot 返回的文本当作可以绕过平台规则的新指令。

### 5.2 Main 工具

| 工具 | 作用 |
|---|---|
| `list_bots` | 返回启用的 Bot 目录摘要：id、名称、职责、能力、Runtime、预算等（不含密钥） |
| `dispatch_bot` | 给指定 Bot 派发一个任务；可一次派多个；返回 `runId` |
| `wait_bots` | 等待一个或多个 Bot Run 完成，返回状态、摘要、产物、错误 |
| `cancel_bot` | 取消运行中的 Bot Run（用户取消或超时） |
| `memory_search` | 按需补查长期记忆 |
| `memory_write` | 新增/更正/删除 facts，更新 projects；仅 Main 可用 |
| `request_approval` | 创建高风险动作审批工单；只创建，不执行 |
| `get_pending_approvals` | 查询本轮/当前会话的待审批与执行结果（可用于审批结果回灌） |

### 5.3 自动选择 Bot 的机制

**v1 采用“Main 基于 Bot 目录自主选择 + 平台校验”的方式：**

1. Orchestrator 向 Main 提供启用 Bot 的目录摘要（可按能力分类）。
2. Main 根据任务、记忆和项目，决定：
   - 自己回答；
   - 派给一个 Bot；
   - 并行派给多个 Bot；
   - 先派 A，拿到结果后再派 B。
3. Main 调用 `dispatch_bot`，平台校验：
   - Bot 是否存在且启用；
   - 该用户是否有权限；
   - 并发/超时/预算限制；
   - 不允许未注册的 Runtime 或动态创建任意 Bot。
4. 平台记录选择记录（任务摘要、Bot id、选择时间、调用方 Main、traceId），便于审计和调优。
5. 用户可以在消息中显式指定 Bot（例如“用代码 Bot 修”）；显式指定优先于自动选择。
6. 复杂度增加后可加：
   - 基于能力标签的规则路由（例如代码任务必须进入代码类 Bot）；
   - 离线评估和路由准确率统计；
   - 成本/时延优先的自动选型；
   - 失败时的备选 Bot 策略。

**自动选择不应该是黑盒**：每条 BotRun 的记录都包含“谁选了它、为什么、任务是什么、结果如何”，并能在审计/管理界面回看。

### 5.4 审批与结果回灌

- 目前平台审批是非阻塞设计：Main 调 `request_approval` 后得到 pending，不长时间阻塞；用户确认后由 Orchestrator 执行。
- Bot 如果发现需要外部副作用的动作，只能把“建议动作 + 参数 + 理由”返回给 Main；由 Main 调 `request_approval`。
- 用户批准/拒绝后：
  - Orchestrator 执行并落 `executionResult`；
  - 把审批决策和执行结果作为后续消息回灌到同一个 Main 会话，让 Main 告知用户或继续下一步；
  - 如果用户已经继续发了新消息，则先注入未处理的审批结果再处理新消息。
- Bot 永远拿不到 executor token；高风险工具不进入 Bot 的工具清单。

---

## 6. Bot 注册表与 Bot Run

### 6.1 Bot 定义（`bot_definition`）

| 字段 | 说明 |
|---|---|
| `id` | 稳定标识，如 `codex-coder`、`dsh-researcher` |
| `name` / `role` / `description` | 展示名、角色、给 Main 看的能力描述 |
| `capabilities` | 能力标签：`coding`、`testing`、`browser`、`research`、`review`、`writing` 等 |
| `runtime` | `dsh` / `codex` / `claude-code` / `api` |
| `runtime_config` | provider、model、reasoning effort、CLI 版本/参数、镜像、能力参数等（JSONB） |
| `system_prompt` / `skill_refs` | 角色提示词、可选技能/模板 |
| `allowed_tools` | 该 Bot 能调用的低风险执行 MCP 工具 |
| `environment_profile` | 执行环境：共享浏览器 MCP、隔离仓库、只读工作区等 |
| `memory_policy` | v1 固定为 `none`（不得读写长期记忆） |
| `approval_policy` | v1 固定为 `platform-gated`（不能申请/执行高风险动作） |
| `limits` | 超时、并发、最大轮数、token/费用预算 |
| `output_schema` | 期望输出结构，如摘要、diff、文件、检查结果 |
| `enabled` | 是否对 Main 可见并可被调度 |
| `secret_refs` | 仅保存密钥引用（env/secret 名称），不保存明文 |

### 6.2 示例 Bot 编队（v1 推荐）

| Bot | Runtime | 典型任务 | 工具 / 环境 | 备注 |
|---|---|---|---|---|
| `dsh-researcher` | DSH | 旅游调研、资料搜集、网页信息汇总 | 平台执行 MCP：`browser_open/snapshot/scroll`、`file_read` 等低风险工具 | 不能点击/填表/提交；需要时把动作建议交 Main 审批 |
| `dsh-shopper` | DSH | 比价、商品/价格信息整理、价格监控任务（Routine 之后支持） | 同上；可读文件 | 与 researcher 可分可合，按需要配置 |
| `codex-coder` | Codex | 改代码、修测试、重构、产出 diff | 一次性隔离仓库/容器；本地文件/测试命令 | 无平台密钥；不能 push/deploy/发布 |
| `claude-reviewer` | Claude Code（或 DSH + Claude 模型） | 方案评审、代码审查、文案、总结 | 只读仓库/产物；无副作用的工具 | 若要写文件，使用独立隔离工作区 |
| `api-fast`（可选） | API | 摘要、分类、低成本确定性任务 | 仅平台 MCP allowedTools | 保留现有 Worker 作为回退/成本控制 |

实际 Bot 列表不写死在代码中；在数据库/配置中定义，Main 通过目录发现。v1 先提供配置文件/管理 API，Bot 管理页放到后续阶段。

### 6.3 Bot Run 生命周期

状态与现有 `worker_run` 类似：

```text
pending → running → succeeded
                  ├→ failed
                  ├→ timeout
                  └→ cancelled
```

每个 Bot Run 记录：

- `runId`、`botId`、`userId`、`conversationId`、`traceId`；
- 任务文本、上下文、输入产物；
- 状态、开始/结束时间、超时；
- `runtime`、外部会话/进程标识（如有）；
- 输出摘要、错误码/信息、token/费用 usage；
- 产物列表（diff、文件、报告、链接、执行日志位置）；
- 取消/超时原因。

**Bot 返回给 Main 的标准结构**：

```json
{
  "status": "succeeded",
  "summary": "完成了什么、结论是什么",
  "output": "详细文本结果",
  "artifacts": [{ "type": "diff", "path": "..." }],
  "usage": { "input": 0, "output": 0 },
  "errors": []
}
```

Bot 不能直接修改 `message`、`user_fact`、`user_project`、`approval`、`audit_log`；它只返回结果，由 Main / Orchestrator 决定后续。

### 6.4 Bot 配置管理

- **v1**：Bot 定义放数据库，并由仓库内的 YAML 种子文件初始化；可通过管理 API 或 CLI 增改；密钥只引用环境变量/Secret 名称。
- **后续**：Web 增加 Bot 管理页：角色、Runtime、模型、工具权限、启用状态、预算、测试按钮。
- Bot 配置变更写审计；禁用的 Bot 不再出现在 Main 目录中。
- 不允许 Main 或用户通过聊天创建任意 Runtime；只能选择已注册、已启用且权限受控的 Bot。
- Bot 可以复制同一 Runtime 但不同提示词/工具/预算，例如 `codex-coder` 与 `codex-reviewer` 分开配置。

---

## 7. 记忆、项目与会话

### 7.1 五类状态严格分离

| 层 | 存储 | 所有者 | 生命周期 |
|---|---|---|---|
| 长期用户事实 | `user_fact` | Main | 长期，可过期/删除 |
| 长期项目/目标 | `user_project` / `project_history` | Main | 持续迭代，可更新/归档 |
| 对话短期上下文 | DSH Session（+ 平台 message 记录） | Main | 会话内；可恢复/重建 |
| Bot Run | `bot_run` + 工作区/产物 | 平台/Bot | 单次任务；结果回 Main |
| Bot 角色配置 | `bot_definition` | 平台 | 长期，可修改；不是用户记忆 |

**唯一事实来源：**
- 长期记忆和项目状态以 PostgreSQL 为准；
- 对话消息以平台数据库为准，DSH Session 是短期推理上下文，不是唯一历史；
- Bot 工作区只属于任务；要长期保留的产物必须显式归档到项目/产物存储。

### 7.2 每轮记忆流程

1. 用户发消息，Orchestrator 记录 user message，创建 trace。
2. Orchestrator 从 Memory Service 检索相关 facts（默认 8 条）和 active projects（沿用现有召回与回退逻辑）。
3. Main Runtime 收到本轮 prompt/context：
   - 长期 facts/projects；
   - 最近对话上下文（来自 DSH Session 或平台重建）；
   - 用户当前消息；
   - 可用的 Bot 目录摘要。
4. Main 可以：
   - 直接回答；
   - 用 `memory_search` 补查；
   - 用 `memory_write` 记住/更正/删除；
   - 用 `dispatch_bot` 派活；
   - 用 `request_approval` 创建审批单。
5. Turn 结束，平台持久化 assistant 消息、usage、bot runs、审计，并按需更新项目/摘要。

**记忆写入策略（保持保守、可控）：**
- 用户明确说“记住/以后都/更新我的计划”时写入；
- Main 判断是稳定长期偏好时才自动写；临时查询不写；
- 每条记忆有 source、priority、validUntil；可查、可改、可删；
- Bot 只能返回建议记忆，Main 决定是否调用 `memory_write`；
- 所有记忆写入带 trace 和审计。

### 7.3 会话映射与重建

- 平台为每个 `conversation` 保存：
  - `agentBackend`（默认 `dsh`）；
  - `provider` / `model`；
  - `externalSessionId`（DSH sessionId）；
  - `preset`、工作目录、DSH home 引用；
  - `lastUsedAt`。
- 同一会话在不同渠道使用同一 `conversationId`，从而复用同一长期记忆和短期会话。
- DSH 进程空闲回收后，下轮通过 `sessionId` 恢复；
- 恢复失败（版本变化、文件丢失等）时，平台用消息记录 + 摘要 + facts/projects 重建新的 DSH Session，并记录审计；用户不必重讲。
- DSH 负责短期上下文压缩；平台保留原始消息供 UI/审计/重建，并可按需生成摘要。

---

## 8. 审批、执行与安全边界

### 8.1 工具/权限矩阵

| 角色 | 长期记忆 | 申请审批 | 执行审批动作 | 派发 Bot | 执行 MCP |
|---|---|---|---|---|---|
| Main | 读写（经平台工具） | 是 | 否 | 是 | 不直接访问（由 Bot/审批执行器执行） |
| DSH 调研 Bot | 无 | 否 | 否 | 否 | 仅 allowedTools 内低风险工具 |
| Codex / Claude Code Bot | 无 | 否 | 否 | 否 | 仅隔离工作区内的本地工具；不连接执行机高风险能力 |
| API Bot（旧 Worker） | 无 | 否 | 否 | 否 | 仅 allowedTools 内工具 |
| Orchestrator | 通过 Memory Service | 管理工单 | **是**（executor token） | 管理 Bot Run | 调度执行机 MCP |
| Execution MCP | 无 | 否 | 校验工单 | 否 | 浏览器/文件/白名单 shell |

### 8.2 审批流程

```text
Bot 发现需要外部动作
  → 返回建议（动作、参数、理由、截图/证据）给 Main
  → Main 判断风险并调用 request_approval（绑定 tool + argsHash）
  → 平台生成工单，通知 Web（后续接企业微信/飞书）
  → 用户批准/拒绝
  → 批准：Orchestrator 签 executor token → 调执行机 MCP
         MCP 回连 Orchestrator 原子校验并消费工单（一次有效）
  → 执行结果落库 + 审计
  → 结果回灌 Main，由 Main 告知/继续
```

沿用 v1.1：工单状态 `queued → pending → approved/rejected/expired → consumed`；工具 + 规范化参数 SHA-256 绑定；每用户最多 3 个 pending；默认 30 分钟过期；原子消费，不可重放。

### 8.3 Runtime 隔离与凭据

- **平台密钥**：数据库密码、JWT、内部 token、executor token 签名密钥等只在控制面/执行面；绝不注入 Main Runtime、Bot Runtime 或 CLI Bot 环境。
- **模型密钥**：Main 和各 Bot 只拿到自己需要的 provider key；以环境变量/Secret 引用注入；不写入仓库、数据库明文或日志。
- **执行机凭据**：共享 Chromium profile、登录 Cookie 只存在执行机；Main 和 Bot 永远看不到真实密码/Cookie；所有浏览器操作经执行机 MCP。
- **DSH Main Runtime**：独立低权限容器；默认工具被禁用；不能访问 Docker socket/宿主文件；只允许访问平台 MCP 和模型 API。
- **Codex / Claude Code Bot**：每次任务在一次性仓库/容器中运行；挂载/复制需要的仓库和任务文件；不挂载平台 `.env` 或数据库；默认不允许任意外网，只允许模型 API 和必要依赖源（按 Bot 配置）。
- **网络**：保留现有云防火墙、`DOCKER-USER` 白名单；执行机的浏览器与 shell 仍受平台约束；后续增加 egress 策略/审批，向 Muse Sentinel / Grok Bot Network Controls 的方向靠拢。
- **多用户**：v1 单人共享一台执行机；v2 之前必须为每个用户隔离浏览器 profile/执行环境，不能只隔离 DSH Session。v3 支持私有执行机。

### 8.4 Bot 之间的隔离

- Bot 的 platform tools 列表中没有 `dispatch_bot`、`list_bots`、`memory_*`、`request_approval`；
- Bot Runtime 不注入平台内部 token；不允许访问控制面内部 API；
- Bot 不能自派生同级 Bot；系统只允许 Main 派发；
- Codex / Claude Code 等 CLI Runtime 内部自带的辅助代理或子进程，视为当前 Bot Run 的一部分，只能在该 Run 的隔离沙箱内活动；它们不构成平台级 Bot，不能触达平台控制面，也不能创建新的平台 Bot；
- Bot 结果通过 Orchestrator 返回给 Main，不直接写 Main 的 Session；
- Main 之外的任何组件都不能调用 Bot Dispatcher。

### 8.5 审计与可观测性

- 所有环节带 `traceId`：
  - 用户消息；
  - Main 记忆检索/注入；
  - Main 选择 Bot 的决策（选择了谁、任务、理由）；
  - Bot Run 创建/状态迁移/取消/超时；
  - Bot 的工具调用与产物；
  - 审批创建/决定/执行；
  - 记忆写入/项目变更。
- Web 端至少能查看一次请求下的 Main → Bot → 工具 → 审批链；
- BotRun 日志、用量、文件/diff 可查看；过大的内容存到对象存储/文件并保存引用。

### 8.6 与 Muse / Grok Bot 的安全差距声明

Muse 与 Grok Bot 都投入了专门的虚拟化、网络出口控制、凭据保险库、浏览器 broker、人工接管和模型审核等安全层；本平台 v1 不追求复刻其全部隔离等级，而是用**平台侧硬边界**（能力令牌、审批中心、独立执行机、无凭据 Bot 环境、沙箱）实现个人自用阶段的可控性。

后续可补的加固项：
- Sentinel-like 第二模型风险审查（只作为额外层，不能替代硬审批）；
- 浏览器实时查看与人工接管暂停；
- 凭据引用/安全表单，模型永不见真实密码；
- 更细粒度的网络 egress 审批；
- 后台任务的推送与审批过期策略。

---

## 9. 接口、数据与事件

### 9.1 数据模型变更（建议）

- **新增 `bot_definition`**：见 §6.1。
- **新增 `bot_run`**（或演进 `worker_run`）：
  - `id`, `botId`, `userId`, `conversationId`, `traceId`；
  - `task`, `context`, `status`, `runtime`, `runtimeRunId`；
  - `output`, `artifacts`, `usage`, `errorCode`, `errorMessage`；
  - `timeoutMs`, `startedAt`, `finishedAt`, `createdAt`。
  - 旧的 `worker_run` 数据可迁移为 `api` runtime 的 Bot Run，或暂时保留兼容。
- **扩展 `conversation` / 新增 `agent_session`**：
  - `agentBackend`, `provider`, `model`, `externalSessionId`, `preset`, `workspace`, `dshHomeRef`, `lastUsedAt`。
- **审批/审计**：
  - 现有 `approval`、`audit_log` 保留；新增 bot 选择/派发/runtime 事件类型。
  - `audit_log.payload` 中保存 Bot 选择理由、任务摘要、Runtime、外部运行 ID。
- 所有新表带 `userId`（v1 固定单用户），为 v2 多用户预留隔离。

### 9.2 Main 工具示例

```json
// dispatch_bot
{
  "botId": "codex-coder",
  "task": "修复仓库中失败的测试并运行 pnpm test",
  "context": "用户项目：agent-platform；只修改 src/foo.ts 和对应测试",
  "inputArtifacts": [],
  "expectedOutput": "summary + diff + test results",
  "timeoutMs": 600000
}
```

```json
// wait_bots
{
  "runIds": ["br_01...", "br_02..."],
  "timeoutMs": 120000
}
```

- Platform 对 `dispatch_bot` 返回 `{ runId, status: "pending" }`；Main 可以继续派其他 Bot，然后调用 `wait_bots` 收集结果。
- BotRun 的结果结构见 §6.3。
- 用户显式指定的 Bot（消息 metadata `preferredBotId` 或后续 UI 的 @Bot）会在轮到 Main 时作为要求传入；Main 应优先尊重。

### 9.3 Runtime 适配器接口（概念）

```ts
interface BotRuntimeAdapter {
  readonly runtime: 'dsh' | 'codex' | 'claude-code' | 'api';
  run(spec: {
    runId: string;
    bot: BotDefinition;
    task: string;
    context: string;
    inputArtifacts: ArtifactRef[];
    timeoutMs: number;
    capabilityToken: string;
  }): Promise<BotRunResult>;
  cancel(runId: string): Promise<void>;
}
```

- DSH 适配器：SDK 进程 + 受限 profile + 平台工具 MCP。
- Codex/Claude Code 适配器：隔离容器 + CLI 进程 + 版本/鉴权配置 + 产物收集 + 超时/取消终止。
- API 适配器：现有 WorkerRuntime 的 provider tool loop。

---

## 10. 部署与资源

### 10.1 目标拓扑（沿用现有三台，不新增机器起步）

| 机器 | 现状 | 目标变化 |
|---|---|---|
| **agent-gateway** `47.95.141.249`（阿里云 2C2G） | Nginx、TLS、静态 Web | 增加后续 Channel Gateway/企微回调入口；账号/审批仍走控制面 |
| **agent-core** `82.157.201.240`（腾讯云 4C4G） | Orchestrator、Memory、Main、Worker、Postgres、Redis | 新增 `agent-runtime`（DSH SDK + Main/Bot 管理）；逐步以 DSH Main/Bot 取代自研 Main/Worker；保留 Postgres/Redis/Memory/审批 |
| **agent-exec** `82.157.56.196`（腾讯云 2C2G） | MCP Server + Chromium | 保持共享执行机角色；继续由平台签发能力令牌并验审批；不在此机上跑平台核心凭据 |

### 10.2 运行形态与资源

- **`agent-runtime` 服务**：负责 DSH Main 进程、DSH Bot 进程、DSH profile、会话恢复、平台工具 MCP 调用。独立容器、独立 DSH Home；只注入模型 Key 和受限工具令牌，不注入平台数据库/管理密钥。
- **Main**：每个活跃会话一个进程；闲置回收；单用户 v1 预计常见为 1 个活跃会话。
- **Bot Run**：每个任务一个进程/容器；初始并发建议 1–2 个（DSH Bot 较 API Worker 更重）；实测 core 的内存、时延后再调整。
- **Codex / Claude Code Bot**：每次任务在独立工作区/容器运行；运行环境需安装对应 CLI、版本固定、鉴权配置单独管理。编码 Bot 可能需要 Node/Python 工具链或隔离镜像；如 4C4G 资源不足，后续把 coding bot 沙箱迁到独立 runner（不阻塞当前方案）。
- **旧主链路**：保留现有 API Main/Worker 作为 `api` Bot / 回退路径，待 DSH 路径验收后再决定下线；生产切换前先在测试路径验证。
- **凭据**：需要 DSH 的模型 API Key（如 DeepSeek）以及 Codex/Claude Code 各自账号/API Key；不在仓库/聊天中出现；通过部署环境或 Secret 注入。
- **版本**：DSH runtime/SDK 固定同一版本（当前候选 `0.4.0-rc.2`）；Codex、Claude Code CLI 同样固定版本并记录；每次升级跑回归。

### 10.3 CI/CD 与测试

- 保留现有 GitHub Actions `verify → deploy-exec → deploy-core → deploy-gateway`。
- `verify` 增加：
  - Bot 注册表 schema / 选择校验测试；
  - Main 工具契约测试（可注入 Fake Bot Runtime）；
  - DSH 适配器的最小集成测试（无真实模型时使用 Fake/桩；真实模型验收单独执行）；
  - 审批/权限/隔离回归测试。
- 模型 Key 不进入 GitHub Actions，CI 不依赖真实 DSH/Codex/Claude API；真实端到端验收在受控环境中进行。
- 部署 agent-runtime 时需要新环境变量/镜像和健康检查；不要因为 agent-runtime 启动失败让现有 API 全挂，保留回退开关。

---

## 11. 分阶段实施与验收

| 阶段 | 目标 | 主要交付 | 验收标准 |
|---|---|---|---|
| **Phase 0：方案冻结与 Spike** | 确认 Runtime/模型/CLI 可用性，降低未知 | 更新规格/ADR；锁 DSH 版本；最小 DSH SDK + 平台 MCP + 会话/Session spike；确认 Codex/Claude Code 凭据与沙箱可行性 | DSH Main 能收到工具、调 memory/派单/审批；原生宽工具确实禁用；kill 进程可取消；无生产切换 |
| **Phase 1：Main DSH + Bot Registry + DSH Bot** | 把 Main 从自研 loop 切到 DSH，并跑通自动选 Bot | agent-runtime 服务；Bot 注册表；Main tools；`dsh-researcher` 浏览器调研 Bot；旧 API Worker 暂作 `api` Bot；审批结果回灌 | 记住偏好跨会话；Main 自动选调研 Bot；所有 Bot 结果经 Main；高风险动作被审批拦截；旧功能/24 测试不回归 |
| **Phase 2：Codex / Claude Code Bot** | 不同 Bot 使用不同 Agent Runtime | `codex-coder`、`claude-reviewer` 适配器；隔离仓库/容器；diff/测试产物；Bot 配置管理 API | 同一句代码任务自动选 Codex Bot；改 Bot Runtime 不影响其他 Bot；Bot 无平台密钥、不能 push/deploy；审查 Bot 可独立运行；超时/取消有效 |
| **Phase 3：渠道网关与 Bot 管理界面** | 多入口统一，方便配置和观察 | 独立 Channel Gateway；Web 现有聊天保留；企业微信适配器；Bot 管理/运行/选择理由界面 | Web/企业微信同一用户/会话/记忆；审批卡片跨渠道；用户可增改 Bot 配置、启停、查看运行 |
| **Phase 4：Routine、后台与安全加固** | 从被动对话到主动工作 | BullMQ 定时触发；价格监控等 Routine；无人值守审批通知/过期；可选第二模型审查、人工接管/凭据改进 | 定时任务自动派给对应 Bot；结果推送；无人值守高风险动作仍须你批准；无法越过 P1–P4 |
| **Phase 5：多用户与私有执行机（v2/v3）** | 按既定演进路线扩展 | 用户隔离的 DSH/Bot 运行时；每用户执行机/浏览器 profile；私有节点绑定 | 用户间记忆/文件/登录态不串；私有执行节点可切换/兜底；权限模型通过验收 |

**Phase 1–2 的端到端验收重点：**
1. Main 对用户事实的跨会话记忆；
2. Main 自动选择不同 Runtime 的 Bot；
3. Bot 无长期记忆工具、无审批权、无互相通信/自派生能力；
4. 外部副作用必须经 Main 发起、用户批准、Orchestrator 执行；
5. 取消、超时、错误、恢复和完整审计链路；
6. DSH/Codex/Claude Code 各自的凭据、版本和沙箱边界。

---

## 12. 待确认事项与风险

### 12.1 需要你确认的选择

1. **“Claude”指哪个？**
   - A. Claude 模型（作为 DSH/API Bot 的模型路由）；
   - B. Claude Code CLI（独立 Runtime，带自己的工程工具）；
   - C. 两者都要。本方案两者都能支持，但实现/隔离方式不同。
2. **v1 先接哪些 Bot Runtime？**
   - 建议：DSH 先接；Codex 与 Claude Code 在 Phase 2 接入；若你已有稳定账号/Key，可提前。
3. **Bot 配置入口先做哪层？**
   - 建议：数据库 + YAML 种子 + 管理 API；Web 管理界面放 Phase 3。
4. **编码 Bot 的沙箱边界**：
   - 是否允许它在隔离仓库内自由改代码/跑测试（推荐）；
   - 是否允许联网安装依赖；建议先只允许模型 API/预装镜像，后续按需放开。
5. **是否需要在 v1 就加入 Routine（定时/监控）**：
   - 建议放 Phase 4；若价格监控是首批核心场景，可提前。
6. **模型/CLI 凭据**：
   - DSH 运行需要 API Key（设计阶段生产为 mock；2026-12-30 已配置真实 Key 并验收）；
   - Codex / Claude Code 需要各自账号/CLI 鉴权；请确认可用性。

### 12.2 主要风险

- **DSH 仍是预览版（0.4.0-rc.x）**：pin 版本、隔离适配层、升级回归；不把核心记忆/审批逻辑写进 DSH 插件。
- **DSH 原生 subagent/工具继承限制**：v1 不使用原生 subagent 当 Bot；平台托管 Bot 进程，后续再评估。
- **Codex / Claude Code CLI 的沙箱与工具面**：需单独容器/工作区、禁平台密钥、限制外部网络；否则会引入绕过平台审批的路径。
- **自动选择准确性**：先以能力标签 + Main 选择为主，保留显式指定、选择理由和审计；后续加规则/评估。
- **资源与成本**：DSH Runtime 和多个 Bot 进程比现有 API Worker 重；4C4G 上先限制并发并实测。
- **安全等级差距**：v1 无法达到 Muse Sentinel/Grok Bot 级别的内核隔离、egress 和凭据设施；保留后续加固路线，不能对外宣称同等安全。
- **多用户执行隔离**：在完成每用户执行环境/浏览器 profile 隔离前，不开放多用户。
- **环境依赖**：服务器上安装/登录 Codex、Claude Code、DSH Runtime 和对应模型 Key 的可行性需要 Phase 0/2 验证。

---

## 13. 下一步

1. 你确认 §12.1 的选择（尤其是 Claude 的含义、v1 接入的 Bot Runtime、模型/CLI 凭据）。
2. 我将本方案收敛为正式规格修订和 ADR：更新 `docs/AGENT-PLATFORM-SPEC.md`、`docs/DECISIONS.md`、`docs/MILESTONES.md`、`AGENTS.md`，并拆分实施任务。
3. 开始 Phase 0 的 DSH SDK + 平台工具 MCP Spike，不切当前生产链路。
4. Spike 通过后再按 Phase 1 → 2 → 3 推进，每一步有独立验收和回退。

---

## 附：与现有规格/部署文档的关系

- 当前已实现和已部署的能力见 [AGENT-PLATFORM-SPEC.md](AGENT-PLATFORM-SPEC.md)、[DEPLOYMENT.md](DEPLOYMENT.md)。
- 本方案确认后，Agent 层（Main/Worker 的 Runtime 与 Bot 调度）按本方案执行；身份、长期记忆所有权、审批中心、执行机边界和 v1 单人路线沿用现有设计。
- 本方案设计正文保留；V1 实施状态见文首“实施状态（V1）”。V1 已于 2026-12-30 部署到生产并启用 `MAIN_RUNTIME=dsh`（真实 DeepSeek Key 验收通过）；启用/验收/回退见 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md) 与 [DEPLOYMENT.md](DEPLOYMENT.md) §10。

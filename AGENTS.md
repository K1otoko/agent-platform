# AGENTS.md — 开发与运维约定

> 面向后续开发/运维 Agent。动手前先读本文件，再读 `docs/AGENT-PLATFORM-SPEC.md`、`docs/DECISIONS.md`、`docs/MILESTONES.md`。
> 最近更新：2026-12-30

## 0. 当前状态

- 需求基线已从原始 v1.0 修订为 **v1.1**；原桌面 `DOC` 文件夹的两份文档保留未改。
- 代码、测试、文档已复制到桌面 `C:\Users\73689\Desktop\agent-platform`，工作区 `C:\Users\73689\Documents\deepseek-harness\default-workspace\agent-platform` 保留开发副本。**改代码时确认当前在改哪一份，并同步另一份。Git 仓库目前在工作区副本，桌面交付副本因 Windows 拒绝 `git.exe` 写入 `.git` 锁文件而不含 `.git`；提交前把桌面副本的改动同步到工作区。**
- 本地 Mock 模式已跑通；**全量 7 个测试文件 45/45 通过（基线 24 + V1 14 + Web Console 7），`pnpm build` 通过（全部 package/app + Web Vite）**。
- **V1 DSH Main + DSH Bot 已在本地实现（2026-12-30）**：`MAIN_RUNTIME=dsh` 的 DSH Main、平台工具 MCP（7 个工具）、Bot 注册表/派发 API、DSH Bot 运行时（仅 BullMQ）与两个受限 DSH profile 已落地。**本地 fake-model 端到端联调通过**：DSH Main（`pnpm build && pnpm dsh:e2e`：真实 DSH SDK + 真实 `/mcp/main`，7 个平台工具与记忆/Bot/审批调用）与 DSH Bot（`pnpm build` 后 `DSH_E2E_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/agent_test pnpm dsh:bot-e2e`：真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 本地 `mcp-server` 执行 MCP + 假模型；仅见 `file_read`/`file_write`，成功/超时/取消终态与目录清理）。两者均为可选联调、不属于 `pnpm test`；DSH Bot 脚本只用回环测试库、不经过 BullMQ/真实执行机。测试文件由 5 个增至 6 个，**全量 38/38 通过（基线 24 + 新增 14：`tests/bots.test.ts` 13、`tests/unit.test.ts` 1）**；`pnpm build` 通过。**Linux/Docker 镜像已在 agent-core 上用 npmmirror 构建成功（3GB，Node 24.22.3），镜像内 DSH Main / DSH Bot fake-model 联调均通过**；**真实 DeepSeek API Key 推理、真实执行机 MCP、真实 BullMQ 队列全链路与真实模型验证已于 2026-12-30 在生产通过（见下条）；高并发/长时间压测与 Codex/Claude 等仍未验收**；详见 [docs/BOT-PLATFORM-V1.md](docs/BOT-PLATFORM-V1.md)。
- **V1 已部署到生产并完成真实 Key 验收（2026-12-30）**：`main` `9ec3e28` 经首次 GitHub Actions 全链路部署（执行机 MCP、核心机新镜像/迁移/种子、网关均更新）；核心机 `.env` 显式 `MAIN_RUNTIME=dsh` 并配置真实 `DEEPSEEK_API_KEY`，`main-agent /health` 返回 `runtime:"dsh"`。真实验收通过：① 普通对话返回“DSH Main 真实模型验收通过。”（usage 2860/26）；② `memory_write` 写入后新会话召回成功，验收记忆已删除（剩余 0）；③ `dsh-researcher` 真实派发 run `wr_2g6drcewm1sbazf90i`：runtime `dsh`、`succeeded`、真实 example.com 只读浏览、usage 8933/454，审计含 `dsh.turn`；④ `request_approval` 工单 `ap_l9zrz65u7jkb77tivs`（`shell.exec`）创建后由验收脚本以管理员账号拒绝，`execution_result` 为空、未执行。验收后无残留 DSH 子进程、worker run 目录 0、各主服务内存 <130MiB（主机约 1146/3718MiB），main-agent 无 error 日志。验收对话标题为 `V1验收-*`，已拒绝工单与运行审计保留作证据。
- **生产三机已部署并验收（2026-12-29；2026-12-30 升级并启用 V1 DSH）**：<https://xpeach.top>，核心机当前 `MAIN_RUNTIME=dsh`，真实 DSH Main 在线；`MAIN_PROVIDER=mock` 仅为旧 API 路径保留的配置（DSH 不使用）。入口、拓扑、防火墙、账号凭据位置、运维命令和验收记录见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。
- **GitHub 私有仓库与 CI/CD 已建立**：<https://github.com/K1otoko/agent-platform>，`main` 分支推送触发 `.github/workflows/ci-cd.yml`（校验通过后执行机 → 核心机 → 网关）。Actions 唯一 Secret 为 `DEPLOY_SSH_PRIVATE_KEY`，CI 中只用于 SSH 到三台服务器；同一密钥对也注册为写权限 Deploy key 供工作区推送。PR 不部署。
- **Web Console 双入口改造（2026-12-30）**：`/` 对话端与 `/admin` Owner Console 为两个独立入口，共用登录会话/主题，**不提供对话↔管理端链接、按钮或跳转**；对话内嵌审批卡、本轮上下文、管理端真实概览/审批/记忆/审计/Bot 编队/只读运行时已落地；新增 `/api/admin/overview`、`/api/admin/bots`、`/api/audit` 查询。浏览器 E2E 本地 `full` 28/28、`smoke` 14/14 通过；**已合并 `main`（`15f914c`）并完成生产部署**——执行机 MCP 镜像 03:35:40、核心镜像 03:39:55（容器 03:42 重建 healthy）、网关新资源 03:43 上线（`index-UYID6l5-.js` / `index-BY8OxVfS.css`）；orchestrator 容器时区 `CST +0800`。**生产只读 smoke 14/14 通过**；生产概览显示 DSH Main 在线，Memory Service / Redis / 执行机 MCP / PostgreSQL 正常，Queue `bullmq`，Bot 2/2 在线。详见 [docs/WEB-CONSOLE-UI.md](docs/WEB-CONSOLE-UI.md) 与 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) §11。

## 1. 不可违反的设计约束

改任何代码前先确认没有破坏以下规则，配套测试见 `tests/approval-mcp.test.ts`、`tests/memory.test.ts` 与 `tests/bots.test.ts`：

1. **记忆只有一个所有者（P1）**
   - 只有 Main 能写 `user_fact` / `user_project`；Memory Service 写接口要求独立 `X-Main-Token`（`MEMORY_WRITE_TOKEN`）。
   - Worker 没有任何 Memory 凭证，不能读写记忆。
   - Web 记忆管理页的写操作由 Orchestrator 转发给 Main，再由 Main 写 Memory。
2. **Worker 是一次性耗材（P2）**
   - Worker 无身份、无历史、无长期记忆；终态后只保留 `worker_run` 审计字段。
   - v1.1 只允许 Main 创建 Worker；Worker 不能自派生，`parentRunId` 仅保留给 Main 受控分组。
   - 每用户 `pending + running` 并发上限默认 6；最大深度 2（根为 1）。
3. **中心化协作（P3）**
   - Worker 之间禁止直接通信；所有结果必须由 Main 汇总。
4. **高风险动作唯一的闸门（P4）**
   - `browser_click`、`browser_fill`、`browser_submit`、`file_delete`、`shell_exec` 均为高风险，风险矩阵在 `packages/shared/src/tools.ts`。
   - 只有 Main 可以申请审批；Worker 不能调用高危工具，也不能创建审批。
   - 工单绑定 `tool + 规范化参数 SHA-256`；批准后由 Orchestrator 调度执行，MCP 执行前回调 Orchestrator 校验并**原子消费**工单（`approved → consumed`）；同一工单只能执行一次。
   - 审批状态：`queued → pending → approved/rejected/expired → consumed`；每用户最多 3 个 `pending`，超出排队；默认 30 分钟过期。
5. **凭证分离**
   - `INTERNAL_TOKEN`：服务间调用；`JWT_SECRET`：Web 用户；`MEMORY_WRITE_TOKEN`：仅 Main 写记忆；`MCP_CAPABILITY_SECRET`：MCP 能力令牌；`APPROVAL_VERIFY_TOKEN`：MCP 校验工单；用户密码用 `ADMIN_PASSWORD_HASH`（scrypt）。
   - 不要再使用可伪造的 `X-Actor: main`；不要把 `MEMORY_WRITE_TOKEN`、`JWT_SECRET`、`ADMIN_PASSWORD` 给 Worker。
   - 密钥只能放 `.env` 或部署环境，不要写进仓库、日志、聊天回复。`.env` 已在 `.gitignore` 中。
6. **记忆写入协议**
   - 只通过 Main tool `memory_write`（支持带 id 更正/删除）写入；禁止恢复文本 `MEMORY_WRITE` 块协议。
7. **流式契约**
   - `POST /api/messages` 返回 `{ traceId, streamUrl }`，真正的流通过 `GET /api/stream/:traceId` 订阅；支持 `Last-Event-ID` 重放。
   - SSE 事件：`delta`、`status`、`approval`、`error`、`done`（`error` 为额外终态事件）。
   - **Express SSE 必须监听 `res.on('close')` 并用 `res.writableEnded` 判断，不能用 `req.on('close')`**；否则请求体读完就会误触发 abort（M2 曾踩过）。
8. **Bot 无平台权限（V1）**
   - 只有 Main 能读写长期记忆、申请审批、调度 Bot；Bot（`worker_run`）只能拿到按 run 签发、仅含 `allowedTools` 的短期**执行 MCP** worker 能力令牌，不得注入平台工具 MCP、Memory、审批、Bot 调度或 executor 令牌。
   - 只有 Main 可通过平台工具调用 `list_bots` / `dispatch_bot` / `wait_bots` / `cancel_bot`（Orchestrator `/internal/bots*`，需 `INTERNAL_TOKEN`）；Bot 之间、Bot→Main 直连均禁止，所有结果经 Main `wait_bots` 汇总。
   - Bot 定义固定 `memoryPolicy=none`、`approvalPolicy=platform-gated`（PATCH schema 不暴露，派发时再校验）；`allowedTools` 只能含已知且 worker 可调用的低风险工具，高危/未知工具在创建、更新、派发时拒绝。
   - 执行 MCP 的 `tools/list` 按 `allowedTools` 过滤 worker 能力令牌（含被授予的高危工具名，以便调用时返回明确的 `APPROVAL_REQUIRED`/`FORBIDDEN_ACTOR`；executor 上下文仍返回全部工具，执行前仍校验并消费审批工单）。DSH Bot 永不被授予高危工具，因此只见低风险 allowedTools；不要改回全量暴露。
9. **DSH 受限 profile 不可放宽**
   - `apps/main-agent/dsh/main-restricted.yml` 与 `apps/worker/dsh/bot-restricted.yml` 必须保持：DSH 原生工具（bash/pwsh/fs/fs-search/jobs/web/skills/ask-user/present/document/subagent/agent-team/schedules/plugin/cordis/todo/goal/plan-mode/commands/mcp-resources 等）全部禁用、telemetry 与 session-log 上传关闭、`approval.policy=never`、`sandbox-policy` 只读。Main 只挂平台工具 MCP；Bot 只挂执行 MCP。
   - **绝不使用/暴露 DSH 桌面登录态或桌面凭据**；headless DSH SDK 只读取 `DEEPSEEK_API_KEY`。子进程环境必须走 allowlist：不得把 `INTERNAL_TOKEN`、`JWT_SECRET`、`MEMORY_WRITE_TOKEN`、`APPROVAL_VERIFY_TOKEN`、数据库/Redis 连接或平台 MCP 令牌传给 DSH 子进程。Main 平台 MCP 使用绑定活跃 trace 的 `main-tools` 能力令牌（TTL 3600s，无活跃 turn 返回 409），端点仅 `POST /mcp/main`、不对外发布。
10. **DSH 运行时契约（V1）**
   - `MAIN_RUNTIME` 支持 `api|dsh`，**默认 `api`**（保持旧链路）。DSH Main 每轮启动一个全新 DSH 子进程/会话，不恢复 DSH Session，上下文由平台 prompt 携带；助手文本 step-committed，非逐 token 流；每轮结束/超时/取消用 `harness.close()`。
   - DSH Bot **必须 `QUEUE_DRIVER=bullmq`**；`inline` 模式拒绝 `dsh` 派发。每个 DSH Bot run 启动独立子进程与隔离的 `DSH_HOME`/工作目录（位于 `DSH_BOT_RUNS_DIR` 下），结束后清理；超时/取消同样用 `harness.close()`。
   - 环境变量名是固定契约。Main：`MAIN_RUNTIME`、`MCP_CAPABILITY_SECRET`、`PLATFORM_MCP_URL`、`DSH_MAIN_HOME`、`DSH_MAIN_WORKSPACE`、`DSH_MAIN_PATCH`、`DSH_MAIN_PROVIDER`、`DSH_MAIN_MODEL`、`DSH_MAIN_MAX_TOKENS`、`DSH_MAIN_INITIALIZE_TIMEOUT_MS`、`DSH_MAIN_TIME_ZONE`。Worker：`DSH_BOT_PATCH`、`DSH_BOT_RUNS_DIR`（本地默认 `.tmp/dsh-bots`，Compose 为 `/data/dsh-worker/runs`）、`DSH_BOT_PROVIDER`、`DSH_BOT_MODEL`、`DSH_BOT_MAX_TOKENS`、`DSH_BOT_INITIALIZE_TIMEOUT_MS`、`DSH_BOT_TIME_ZONE`，以及 `WORKER_PROCESS_CONCURRENCY`（生产默认 1）、`MCP_URL`、`MCP_CAPABILITY_SECRET`、`DEEPSEEK_API_KEY`。
   - V1 只启用 `dsh` 与 `api` 两种 Bot runtime，只支持 `deepseek-official`；Codex/Claude Code 仅在 schema 登记，创建/更新/派发时拒绝；DSH 包锁定 `0.4.0-rc.2`，Node ≥ 24.22.3。V1 没有独立 `agent-runtime` 容器：DSH Main 是 main-agent 的子进程（main-agent 不持有 DB 凭据但持有 `MCP_CAPABILITY_SECRET`），DSH Bot 是 worker 的子进程（worker 持有 DB/Redis，子进程环境 allowlist）。更强隔离留待后续加固。

## 2. 需求与文档

- 规格：`docs/AGENT-PLATFORM-SPEC.md`（v1.1 基线；V1 DSH 扩展见其 §13）
- 决策/评审处置：`docs/DECISIONS.md`
- 里程碑与当前完成状态：`docs/MILESTONES.md`
- 生产部署、运维与验收：`docs/DEPLOYMENT.md`
- V1 DSH 开发/配置/安全边界/启用与回退：`docs/BOT-PLATFORM-V1.md`
- 双入口 Web Console（路由、页面、管理 API、E2E、边界）：`docs/WEB-CONSOLE-UI.md`
- DSH + Bot 编队完整设计（含“实施状态（V1）”）：`docs/DSH-BOT-PLATFORM-DESIGN.md`
- 使用/部署/模型配置：`README.md`
- 新增架构决策时：同时改 `AGENTS.md`（如影响长期约束）、规格对应章节和必要的测试；不要只口头约定。

v1.1 明确不做/暂缓：多租户、向量库、知识库上传、Worker 消息总线、自动模型路由、附件上传、完整企业微信回调。**V1 已接入 DSH Main 与 DSH Bot**（受限 profile + 执行 MCP allowlist + BullMQ，见 §1 第 8–10 条）；**Web 管理端已落地**（`/admin` Owner Console：概览/审批/记忆/审计/Bot 编队/只读运行时，见 [docs/WEB-CONSOLE-UI.md](docs/WEB-CONSOLE-UI.md)）；Codex/Claude Code CLI Runtime、DSH 会话恢复、审批结果自动回灌、独立 agent-runtime 沙箱容器仍暂缓。

## 3. 技术栈与目录

- TypeScript 5.9.3 strict + ESM、Node ≥ 24.22.3（DSH engine `^24.22.3 || >=26.13.1`）、pnpm 11 workspace、Turborepo
- Express 5、Zod 4、Prisma 7.10.1（`@prisma/adapter-pg`）、PostgreSQL 16
- Redis 7 + BullMQ 6（生产）；`QUEUE_DRIVER=inline`（本地/测试）
- AI SDK 6.0.355（OpenAI/Anthropic/DeepSeek 适配）+ Mock/Scripted provider
- DSH `@deepseek-ai/dsh` / `@deepseek-ai/dsh-sdk-client` `0.4.0-rc.2`（V1 Main/Bot Runtime；受限 `sdk` profile）
- MCP 官方 SDK 1.32.3，Streamable HTTP 无状态服务端
- React 19 + Vite 8 + TanStack Query（Arco 依赖保留但已不使用）
- Playwright 1.66；真实浏览器需另行 `playwright install chromium`，测试用注入的 FakeBrowser

关键文件：

- `packages/shared/src/tools.ts`：工具 schema、风险等级、工具/审批动作映射（改工具先改这里）
- `packages/shared/src/auth.ts`：用户/Worker/Executor JWT
- `packages/shared/src/events.ts`：SSE 事件 schema 与解析
- `apps/memory-service/src/service.ts`：召回 SQL、项目/历史写入、审计
- `apps/orchestrator/src/approval-service.ts`：审批状态机、排队/过期、校验消费、执行
- `apps/orchestrator/src/turn-runner.ts`：取记忆 → 调 Main → 落库 → 发事件
- `apps/orchestrator/src/event-bus.ts`：可重放 SSE 事件总线（进程内）
- `apps/main-agent/src/prompt.ts`、`tools.ts`：Main 提示词、工具循环与工具实现
- `apps/main-agent/src/dsh-main.ts`、`main-tools-mcp.ts`、`apps/main-agent/dsh/main-restricted.yml`：DSH Main、平台工具 MCP（`/mcp/main`）与受限 profile
- `apps/orchestrator/src/bot-service.ts`、`prisma/migrations/20261230000000_bot_registry/migration.sql`：Bot 注册表/派发校验、种子 Bot（`dsh-researcher`、`api-fast`）与 `worker_run` 新列
- `apps/orchestrator/src/admin-service.ts`、`app.ts`：管理端概览/健康探测、Bot 管理列表、审计查询 API
- `apps/worker/src/main.ts`、`packages/worker-runtime/src/index.ts`：BullMQ Worker 与一次性 Worker 运行时
- `apps/worker/src/**`、`apps/worker/dsh/bot-restricted.yml`：DSH Bot 执行（按 `runtime` 路由、隔离 run 目录）与受限 profile
- `apps/web/src/`：双入口界面。`App.tsx` 按 pathname 路由；`chat/ChatSurface.tsx`；`admin/{AdminSurface,OverviewPage,ApprovalsPage,MemoryPage,AuditPage,BotsPage,SettingsPage}.tsx`；`ui/`（登录、Overlay、Toast、CommandPalette、控件、图标）；`styles/{base,chat,admin,app}.css`。**对话↔管理端不得新增链接/跳转**
- `scripts/dsh-e2e/`：fake-model 端到端联调（`pnpm build && pnpm dsh:e2e`；`pnpm build` 后 `DSH_E2E_DATABASE_URL=<回环测试库> pnpm dsh:bot-e2e`；不调用真实推理，不属于 `pnpm test`，DSH Bot 脚本仅用回环测试库）
- `scripts/web-e2e/`：真实浏览器 E2E（`pnpm e2e:web`；默认只读 `smoke`，`WEB_E2E_MODE=full` 仅用于一次性本地栈；说明见 `scripts/web-e2e/README.md`）
- `mcp-server/src/server.ts`、`http.ts`、`browser.ts`、`files.ts`、`shell.ts`：执行机工具与安全边界
- `prisma/schema.prisma`、`prisma/migrations/20261229000000_init/migration.sql`：数据库与 pg_trgm/GIN 索引
- `tests/`：7 个测试文件，**45 个用例全部通过（基线 24 + V1 14（`tests/bots.test.ts` 13 + `tests/unit.test.ts` 1）+ Web Console 7（`tests/admin-api.test.ts`））**

## 4. 本地开发/验证

环境提示（本 Windows 机器）：`node`、`pnpm`、`git` 不在系统 PATH，DSH 自带运行时可这样调用：

```powershell
$node = 'C:\Users\73689\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$pnpm = 'C:\Users\73689\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs'
& $node --version
& $node $pnpm install
& $node $pnpm build          # 若 pnpm 子进程被沙箱限制，改用下面的直接 tsc 方式
```

Git 使用便携版 `C:\Users\73689\Documents\deepseek-harness\default-workspace\.tools\git\cmd\git.exe`；仓库的用户名/邮箱已配置为 `Kotoko` / `151961235+K1otoko@users.noreply.github.com`。工作区仓库已配置仓库级 `core.sshCommand`，使用 `.tools/deploy-keys/agent-platform-github-actions` 和 `.tools/github_known_hosts`，可直接 `git push`。该私钥与 Actions Secret 是同一把（仓库写权限 Deploy key + 服务器 SSH），不要提交或外传 `.tools`。

常规环境直接：

```bash
pnpm install
pnpm db:generate
pnpm build
pnpm test
```

- 如果 `pnpm build` / 生命周期脚本在受限沙箱里报 `spawn EPERM`，直接调用 Node CLI：
  - Prisma：`node node_modules/prisma/build/index.js generate`
  - tsc：对 `packages/shared`、`packages/db`、`packages/llm`、`packages/memory-client`、`packages/mcp-client`、`packages/worker-runtime`、各 `apps/*`、`mcp-server` 按依赖顺序 `node node_modules/typescript/bin/tsc -p <dir>/tsconfig.json`
  - Web：`node node_modules/typescript/bin/tsc -p apps/web/tsconfig.json --noEmit`，再在 `apps/web` 下 `node ../../node_modules/vite/bin/vite.js build`
- 测试默认 `tests/global-setup.ts` 会自动启动 `embedded-postgres` 16.16。若 Node 子进程被禁止或你想用已有 PostgreSQL：
  1. 启动 PostgreSQL 16（端口 55432，库 `agent_test`，执行 `prisma/migrations/.../migration.sql`）
  2. 设置 `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/agent_test`
  3. `pnpm test`（或 `node node_modules/vitest/vitest.mjs run`）
- 测试会清空 `agent_test` 表，绝不能指向生产库。
- 本机可能已有 `.tmp/pgdata-dev` 占用 55432；此时不要再启动内嵌测试库，设置 `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/agent_test` 后跑测试，避免 “database already exists”/端口冲突。
- 本地无 Docker 时用 `QUEUE_DRIVER=inline`，不要启动 `apps/worker`（它需要 Redis）。本地 Mock 全链路冒烟：启动 memory/main/orchestrator 后 `pnpm smoke`（读取 `.env` 的管理员账号，调用 `/api/auth/login` 与消息流，校验“记住偏好→召回”）。
- V1 DSH fake-model 端到端（均通过）：① `pnpm build && pnpm dsh:e2e`（DSH Main：假模型 + 桩 Orchestrator/Memory + 真实 DSH Main 与真实 `/mcp/main`，输出 `E2E_PASS`）；② `pnpm build` 后 `DSH_E2E_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/agent_test pnpm dsh:bot-e2e`（DSH Bot：仅回环测试库，脚本 `scripts/dsh-e2e/bot-run.mjs`；真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 本地 `mcp-server` 执行 MCP + 假模型，验证最小工具可见、工具调用、成功/超时/取消与目录清理）。两者均为可选联调，不是 CI 阻塞步骤，也不属于 `pnpm test`；不覆盖真实推理、真实执行机或 BullMQ。另在 agent-core 上以 npmmirror 构建的 Linux 镜像内验证：`--network none` 跑通 DSH Main E2E，临时回环 PostgreSQL + `--network host` 跑通 DSH Bot E2E（镜像构建与验证见 docs/BOT-PLATFORM-V1.md §7）。生产真实 Key/真实执行机/BullMQ 已于 2026-12-30 验收通过（见 §0）；高并发/长时间稳定性压测未做。
- 真实模型 provider：DSH Main/Bot 已用真实 DeepSeek Key 于 2026-12-30 在生产验收（见 §0）；旧 API provider 与汇总模型仍只做构建/单测验证，不应假定已真实验收；`MAIN_PROVIDER=mock` 保留为旧 API 回退路径。
- 本机未安装真实 Chromium；自动化测试的浏览器链路用 FakeBrowser。生产执行机已实际安装 Chromium，并通过 MCP `browser_open`/`browser_close` 验收真实页面操作。
- 浏览器 E2E（Web Console）：`pnpm e2e:web`（默认为只读 `smoke`，可对生产运行；`WEB_E2E_MODE=full` 会创建/修改/删除数据，脚本只允许回环地址，除非显式 `WEB_E2E_ALLOW_REMOTE_WRITES=1`）。需要运行中的 Web 构建与栈、`WEB_E2E_PASSWORD`（或 `ADMIN_PASSWORD`/`WEB_E2E_PASSWORD_FILE`）与本地 Edge/Chrome 或 Playwright Chromium；说明见 `scripts/web-e2e/README.md`。2026-12-30 本地结果：full **28/28**、smoke **14/14**；生产只读 smoke（`https://xpeach.top`）**14/14** 通过。生产凭据与本地 `.env` 不一定相同，运行生产 smoke 时使用桌面生产凭据文件或核心机 `.env`，不要回显密码。

## 5. 三台云服务器（2026-12-29 已部署并验收）

| 角色 | 主机名 | 公网 IP | 系统 | 当前状态 |
|---|---|---|---|---|
| 阿里云 2C2G，域名/公网 Web 入口 | `agent-gateway` | `47.95.141.249` | Ubuntu 24.04.5 LTS | host nginx + Let's Encrypt + 静态 Web；22/80/443 公网 |
| 腾讯云 4C4G，生产核心 | `agent-core` | `82.157.201.240` | Ubuntu 26.04 LTS | Docker 7 服务；DB/Redis 不发布；3000 仅白名单 |
| 腾讯云 2C2G，MCP 执行机 | `agent-exec` | `82.157.56.196` | Ubuntu 26.04 LTS | MCP + Chromium 容器；8080 仅核心机白名单 |

- SSH：三台都只允许密钥登录（`PasswordAuthentication no`）。本机部署密钥在 workspace-hub 存储中（不要复制到仓库）；阿里云 `root`，腾讯云 `ubuntu`（NOPASSWD sudo，docker 组）。云助手/OrcaTerm 可用于急救。Docker 29.1.3、Compose v2.40.3，日志轮转 10 MB × 3。
- 生产入口：<https://xpeach.top>、<https://www.xpeach.top>；Let's Encrypt 证书自动续期（当前到期 2027-03-29）。只改了 DNS `@`/`www` A 记录指向 `47.95.141.249`。管理员账号 `owner`，密码不写入仓库；本机桌面 `agent-platform-ADMIN-LOGIN.txt` 与 `agent-core:/opt/agent-platform/.env`（600）各存一份。当前 `MAIN_RUNTIME=dsh`、`MAIN_PROVIDER=mock`（DSH 不使用 `MAIN_PROVIDER`；`mock` 仅保留给旧 API 回退路径）。
- 服务器源码/配置：`/opt/agent-platform`；核心机 `deploy/docker-compose.core.yml`，执行机 `deploy/docker-compose.mcp.yml`；网关 Web 在 `/var/www/agent-platform`，nginx 配置 `/etc/nginx/sites-available/agent-platform.conf`。完整拓扑、构建与运维命令见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。
- `agent-core` 运行 postgres、redis、migrate、memory-service、main-agent、orchestrator、worker；PostgreSQL/Redis 不发布 host 端口，除 orchestrator 3000 外不发布端口。`agent-exec` 只运行 mcp-server + Chromium。`deploy/docker-compose.yml` 仍是单机演示版，不能用于三机生产。
- **防火墙是双层控制**：云控制台防火墙 + `/usr/local/sbin/agent-platform-docker-firewall` 写入 `DOCKER-USER` 链（systemd 模板 `agent-platform-docker-firewall@.service`，`PartOf=docker.service`）。核心机 3000 仅放行网关/执行机公网与云内网来源；执行机 8080 仅放行核心机公网与云内网来源。Docker 发布端口绕过 UFW，所以不能删掉 `DOCKER-USER` 保护；Docker 重启后要确认两个 unit 仍为 active 且 `iptables -S DOCKER-USER` 有规则。
- 云防火墙本次在腾讯轻量控制台新增了核心机 TCP 3000 的四条来源规则、执行机 TCP 8080 的两条来源规则；阿里云安全组原有 22/80/443 未改。执行机原有“TCP 5432 对 0.0.0.0/0 允许”的规则**保留未删**（UFW 拦截且无监听器，建议确认后清理）；核心机原有 80/443 放行也建议复核。
- 两台腾讯云主机已配置 Docker Hub 内网镜像 `https://mirror.ccs.tencentyun.com`；npm 使用 npmmirror。Playwright 镜像大文件易在 30 秒读超时处重试，执行机已缓存三个官方压缩包于 `/opt/agent-platform/playwright-mirror`（约 342 MB）；镜像重建时临时本地源方法见部署手册，构建后必须停掉临时源并删除 UFW 临时放行。
- 内部网关→核心→MCP 的链路是公网 IP 上 HTTP + 来源白名单，未启用 TLS/mTLS；在加私有网络或链路加密前不要扩大白名单。事件总线在进程内，orchestrator 重启会丢失未完成的 SSE trace。
- **自动部署**：push 到 `main` 或手动运行 Actions workflow `CI and deploy`。流水线顺序固定为 verify（Node 24.22.3、安装、全量构建、全量 45 项测试（基线 24 + V1 14 + Web Console 7）、上传 Web artifact）→ deploy-exec（更新源码、构建并启动 MCP、真实浏览器自检）→ deploy-core（更新源码、迁移/启动并检查内部健康）→ deploy-gateway（下载 Web artifact、校验/更新 nginx、原子切换静态目录、公网 HTTPS 检查）。PR 只运行 verify；只有 main 才可部署。改动服务器 IP 时同时更新 `.github/ssh_known_hosts` 和三个 deploy 脚本以及云防火墙。
- **V1 DSH 与生产**：核心 compose 新增 `DSH_MAIN_*` / `DSH_BOT_*` 默认值、`dsh-main-data` / `dsh-worker-data` 卷，`main-agent` 与 `worker` 的 `mem_limit` 提到 `1g`、`WORKER_PROCESS_CONCURRENCY` 默认 1；`MAIN_RUNTIME` 的代码/compose 默认值仍为 `api`。**2026-12-30 已显式启用**：核心机 `.env` 设 `MAIN_RUNTIME=dsh` 并配置真实 `DEEPSEEK_API_KEY`，完成首次 Actions 全链路部署与真实 Key 验收（详见 §0）。回退仍改回 `api` 并重建 main-agent；启用、验收、回退与清理见 [docs/BOT-PLATFORM-V1.md](docs/BOT-PLATFORM-V1.md) §6。核心镜像已在 agent-core 用 npmmirror 实测构建（约 3GB，含 DSH 原生依赖）；首次 Actions、MCP/Web 镜像重建与真实 Key 验收均已完成。

## 6. 开发注意事项（踩过的坑）

- Prisma 生成器是 `prisma-client`（ESM），输出在 `packages/db/src/generated/prisma`；schema 修改后必须重新 `prisma generate` 并重建 `packages/db`。任何列名变化都要同步 `migration.sql`；当前代码强依赖列映射：`worker_run.allowed_tools`、`approval.risk_level`、`approval.execution_result`，缺 `@map` 会运行时报列不存在。
- 已手写的初始迁移包含 `pg_trgm` 扩展与 GIN 索引；Prisma migrate diff 在受限环境可能卡住，改用直接 SQL 执行也可以，但最终要保证迁移可重复部署。
- 记忆召回在 `apps/memory-service/src/service.ts`；`topic` 是精确过滤，`q` 用 Node `Intl.Segmenter('zh')` 分词 + `pg_trgm` similarity。Orchestrator 召回为空时会回退到高优先级 live facts，别删掉此回退，否则泛问题（“我有什么偏好”）会丢上下文。
- Main 系统提示词里不要写裸的 `<facts>` / `<projects>` 字样（会干扰 MockProvider 的正则提取）；实际事实/项目 JSON 仍由 `buildSystemPrompt` 放在这两个标签内。
- Mock/真实 provider 的 Worker model id 必须是 `provider:model`；`SUMMARIZER_MODEL` 空字符串会回退到 Main（`packages/llm/src/factory.ts`）。
- 审批相关改动必须同时跑 `tests/approval-mcp.test.ts`（无审批拒绝、一次执行、重放拒绝、参数绑定、排队/过期、路径逃逸、shell 白名单）。审批执行通过 `McpApprovalExecutor`，MCP 的 `verifyApproval` 会向 Orchestrator `/internal/approvals/:id/verify` 发请求。
- 浏览器工具隔离：`BrowserManager` 按 auth subject 存页面；executor 必须显式 `pageId` 才能操作 Worker 打开的页面。`assertUrlAllowed` 默认拒绝 localhost/私网/本地链路地址；只在明确测试时设 `BROWSER_ALLOW_PRIVATE_NETWORK=true`。
- `file_read/write/delete` 都在 `WORK_DIR` 内做 realpath 限制；`shell_exec` 不经过 shell，按 `SHELL_ALLOWLIST` 精确匹配命令名/路径。不要把 shell 白名单放宽成任意命令。
- Worker 运行输出截断按估算 token；SSE 事件 `error` 是终态；不要恢复 `req.on('close')` SSE 写法。
- 目前事件总线在进程内；重启后未完成的 trace 不能重放，消息/审计已落库。这是 v1.1 已知边界。
- 测试 fake/scripted provider 不要改成真实网络调用；真实 provider 需要 API Key，不作为单测依赖。
- **Compose 必须为每个多入口镜像显式写 `command`**：`deploy/Dockerfile` 的默认命令是 orchestrator；memory-service、main-agent、worker 必须在 compose 中分别指定 `apps/memory-service/dist/server.js`、`apps/main-agent/dist/server.js`、`apps/worker/dist/main.js`，否则会以错误配置反复重启。单机与核心 compose 已修复，新增服务时照此检查。
- **BullMQ 6 队列名不能包含冒号**：共享常量 `WORKER_QUEUE_NAME` 已改为 `agent-platform-workers`；改队列名时 orchestrator 与 worker 必须同时用同一常量，测试有回归断言。
- **MCP 健康检查地址**：`MCP_URL` 是 `...:8080/mcp`，探针必须用 `new URL('/health', config.mcpUrl)` 取同源 `/health`，不能简单拼 `/mcp/health`（会 404 导致内部健康恒为 error）。
- **浏览器 URL 防护的 IPv6 判断**：只应拒绝私网/本地链路/特殊用途地址；不要把 `::/`、`fc00::/7`、`fe80::/10` 之外的所有 IPv6 一律判为私网，否则百度等双栈公网域名在默认 `BROWSER_ALLOW_PRIVATE_NETWORK=false` 下会被误拒。`mcp-server/src/browser.ts` 已按 `2000::/3` 全局单播处理并拒绝 Teredo/6to4/文档地址，`tests/unit.test.ts` 有覆盖。
- **pnpm 11 构建配置**：`pnpm-workspace.yaml` 必须使用 `allowBuilds` 映射（旧的 `onlyBuiltDependencies` 在 pnpm 11 被忽略）；Linux Docker 额外需要 `'@embedded-postgres/linux-x64': true`，否则 `pnpm install --frozen-lockfile` 报 `ERR_PNPM_IGNORED_BUILDS`。Dockerfile 显式传 `--registry`，不要只依赖大写 npm 环境变量。
- **lockfile 与 npmmirror 的 embedded-postgres 平台包**：`pnpm-lock.yaml` 中不要包含 `@embedded-postgres/darwin-arm64@16.16.0-beta.19` / `darwin-x64@16.16.0-beta.19`；npmmirror 缺少这两个版本，Docker 构建在 `--frozen-lockfile` 的 supply-chain 校验会失败（本机 npmjs 安装可能自动把它们写回）。提交前检查 `grep 'embedded-postgres/darwin' pnpm-lock.yaml` 应为空；生产 Docker 构建必须实际用 npmmirror 验证通过。
- **Node 与 DSH**：DSH engine 要求 `^24.22.3 || >=26.13.1`；根 `package.json` 的 `engines.node` 已改为 `>=24.22.3`，CI verify 固定 Node 24.22.3，所有 Dockerfile（核心、MCP、Web 构建阶段）统一 `node:24.22.3-bookworm-slim`。不要再改回 Node 22，也不要把 `.env.example` 的占位值/真实密钥提交到仓库。
- **DSH patch 路径与 cwd**：`DSH_MAIN_PATCH` / `DSH_BOT_PATCH` 相对**进程 cwd** 解析；本地应用从 `apps/main-agent` / `apps/worker` 启动（并加载 `../.env`），所以在本地 `.env` 中把值写成 `apps/main-agent/dsh/...` 会解析失败。本地留空用代码内模块相对默认路径；Docker Compose 容器 cwd 为 `/app`，因此 compose 默认值 `apps/...` 是正确的。不要为了“统一”把本地 `.env` 改成仓库根相对路径。
- **DSH 运行边界**：DSH Main 每轮、DSH Bot 每次 run 都是全新子进程/会话（不恢复 DSH Session），取消/超时依赖 `harness.close()`；代码/compose 的 `MAIN_RUNTIME` 默认 `api`，生产已显式设为 `dsh`（2026-12-30）；mock provider 无法运行 DSH（DSH 需要真实 `DEEPSEEK_API_KEY`）。DSH Bot 必须 BullMQ；inline 会拒绝 `dsh` 派发。不要往 DSH profile 加回原生工具、不要关闭受限 patch、不要把桌面 DSH home 挂进容器、不要把平台/Memory/审批令牌传进 DSH 子进程。DSH session 日志会累积在 `dsh-main-data`，Bot 崩溃残留在 `dsh-worker-data` 的 run 目录，按 [docs/BOT-PLATFORM-V1.md](docs/BOT-PLATFORM-V1.md) §6 清理。
- **Bot 并发准入与孤儿回收**：`BotService.dispatch` 按 Bot、`WorkerService.create` 按用户使用进程内 `KeyedMutex` 串行化“计数 + 创建”，防止并行 `dispatch_bot` 绕过 `maxConcurrent`；该锁只在单 orchestrator 进程生效，横向扩容前需改为数据库 advisory lock/队列。orchestrator 每 30s 回收超时 `running`（`timeoutMs + 60s` 宽限）与积压 `pending`（≥`max(timeoutMs, 30min)`）为 `timeout`/`WORKER_TIMEOUT`（actor `system:worker-reaper`）；不要把它误当成正常超时路径。Bot 创建/更新写 `bot.create`/`bot.update` 审计（不记录 prompt 内容）；`/invoke` 对重复活跃 trace 返回 409，`activeTurns` 按对象身份清理；DSH Main 数据区会转义平台分隔标签。
- **Main 平台 MCP**：`/mcp/main` 由 main-agent 宿主提供（非独立服务），使用 `main-tools` capability token，绑定活跃 trace；`MCP_CAPABILITY_SECRET` 现在是 main-agent 的必需环境变量（核心 compose 必填）。平台 MCP 端口 3002 不发布到 host；不要把 `/mcp/main` 暴露到网关或公网。
- **云主机 NAT 与 Docker 发布**：腾讯云主机的公网 IP 不在本机网卡上，`ports: "${CORE_BIND_IP}:..."` 不能填公网 IP（会 bind 失败）；当前用 `0.0.0.0` 发布并靠云防火墙 + `DOCKER-USER` 限制。内网地址随实例可能变化（当前核心 `10.2.0.16`、执行 `10.2.4.9`），换实例/重建后要同步更新防火墙脚本与云规则。
- **构建下载**：Docker Hub 在腾讯云直连超时，需配置 registry mirror；Playwright 的官方 CDN 与公共镜像可能在大文件中途 30 秒读超时，执行机上的 `/opt/agent-platform/playwright-mirror` 缓存与临时本地源是当前已验证的可靠重建方式（见部署手册）。Prisma 需要 `openssl`，核心 Dockerfile 已显式安装。
- **Actions 约定**：`DEPLOY_SSH_PRIVATE_KEY` 是 CI 部署用的无口令 ed25519 私钥，CI 只把它用于 SSH 到三台服务器，不要把私钥写进仓库/日志/回复。同一密钥对同时作为仓库写权限 Deploy key 供工作区推送（本地副本在 `.tools/deploy-keys/`）；轮换时需同时更新 Actions Secret、GitHub Deploy key 和三台服务器的 `authorized_keys`。三个 job 的部署用户分别是 `root@47.95.141.249`、`ubuntu@82.157.201.240`、`ubuntu@82.157.56.196`。修改 `.github/workflows/ci-cd.yml` 或部署脚本后要观察一次真实 Actions 运行结果。Google/GitHub 等外部下载失败时优先检查 workflow 日志和服务器本地缓存，不要在 workflow 中回退成把服务器明文密码/长期 PAT 放进去。
- **Web 双入口不可互跳**：`/` 对话端与 `/admin` Owner Console 共享登录/主题，但**不得新增任何对话↔管理端链接、按钮、`window.location` 跳转或跨端预填/草稿**；审批来源会话只显示文本，管理端只保留内部“查看工单/审批中心”跳转（仍在 `/admin`）。不要恢复“返回对话/去审批/查看来源对话/在对话中更正/打开对话”等文案或 `.c-admin-entry` 类入口。E2E 在每页断言无跨端 `<a>`/按钮与路径不变。
- **管理端数据与时间边界**：`GET /api/admin/overview`、`GET /api/admin/bots`、`GET /api/audit` 均需登录；`/api/bots`、`/internal/bots` 仍只返回 enabled，`AdminService.listAll()` 才含停用。概览计数按 `userId`；“今日”按 Orchestrator 本地日界（核心 compose 默认 `TZ=Asia/Shanghai`，可用 `.env` 覆盖）；健康探测 1500ms 并行且不返回内部 URL/密钥。不要给管理端加真实密钥/策略写入口；设置页保持只读。
- **Web 交互细节**：输入法组合期间（`isComposing`/`keyCode 229`）不得因 Escape/Enter 关闭弹窗、触发命令面板或提交；全局快捷键不得抢占输入框（`Ctrl/⌘ K` 例外）；破坏性确认/审批弹窗默认聚焦“取消”，且仅在工单 `pending` 时保持可操作；管理端切页重置滚动位置。失败审计可能用 `result.errorCode` 或 `worker.transition` 的 `payload.to=failed|timeout`，不要只判 `result.error`。修改 UI 后跑 `apps/web` tsc + Vite 构建与浏览器 E2E。
- 仓库已初始化 Git 并关联 `origin`（`git@github.com:K1otoko/agent-platform.git`）；不要随意 `git reset` 或强推 `main`，它会直接触发三机部署。改动前确认当前工作目录是桌面副本还是工作区副本，改后必要时同步。

## 7. 完成标准

每次改动至少做到：

1. 不破坏第 1 节硬约束；改动涉及协议/权限/数据模型时先更新规格/决策文档。
   - 涉及 DSH/Bot 时额外确认：两个受限 profile 的禁用项与 telemetry 开关未被放宽；Bot 仍无平台 MCP/Memory/审批令牌；`memoryPolicy`/`approvalPolicy` 未被提升；`allowedTools` 仍是 worker 可调用低风险工具；`MAIN_RUNTIME` 默认仍为 `api`。
2. 新增或修改行为补对应测试（至少覆盖一个失败路径）。
3. 运行构建与全量测试：

```bash
pnpm build
pnpm test
```

   涉及 DSH 时建议再跑可选的 `pnpm dsh:e2e`（Main）与 `DSH_E2E_DATABASE_URL=<回环测试库> pnpm dsh:bot-e2e`（Bot；仅回环测试库、不经过 BullMQ/真实执行机，不属于 `pnpm test`）；真实 Key/真实执行机验收为准，不把 fake 通过当作真实推理验收。

4. 涉及 Web 时 `pnpm --filter @agent-platform/web build`（或直接 Vite 构建）并跑浏览器 E2E（`pnpm e2e:web` 只读 smoke；本机一次性栈跑 `WEB_E2E_MODE=full`，生产只跑只读 smoke）；确认没有新增对话↔管理端跳转/入口，管理端改动需覆盖对应页面与失败路径。
5. 涉及部署时先检查安全组/防火墙，不把 `/internal/*`、PostgreSQL、Redis、MCP 暴露给公网；不在回复/日志里打印真实密钥或密码。
6. 完成后更新 `docs/MILESTONES.md` 的勾选项和本文件的状态描述（如果状态发生实质变化）；部署变化还要同步 `docs/DEPLOYMENT.md` 与 `README.md`，并清理验收测试数据和构建用临时源/防火墙临时规则。提交并在 `main` 上推送后，到 GitHub Actions 确认 CI/CD 运行成功。

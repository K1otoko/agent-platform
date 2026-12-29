# agent-platform v1.1

按桌面上的《个人 Agent 平台 · 开发规格说明书 v1.0》与评审意见落地后的可运行实现。

- **当前生产已部署并启用 DSH Main**：<https://xpeach.top>（`agent-gateway` → `agent-core` → `agent-exec`，核心机 `MAIN_RUNTIME=dsh`，真实 DeepSeek Key 已配置；`MAIN_PROVIDER=mock` 仅保留为旧 API 回退配置）。生产拓扑、入口凭据位置、防火墙、运维命令、验收记录与已知限制见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。
- **V1 DSH Main + DSH Bot 已部署到生产并完成真实 Key 验收（2026-12-30）**：`main` `9ec3e28` 经首次 GitHub Actions 全链路部署；真实 DSH 对话、记忆跨会话、`dsh-researcher` 真实浏览器调研（BullMQ + 执行 MCP）与审批拦截均通过。配置、安全边界、验收记录与回退见 [docs/BOT-PLATFORM-V1.md](docs/BOT-PLATFORM-V1.md)；高并发/长时间压测与 Codex/Claude Runtime 尚未完成。
- **双入口 Web Console 改造（2026-12-30，已发布）**：`/` 对话端与 `/admin` Owner Console 管理后台成为两个独立入口，共用登录会话与主题，**不提供对话↔管理端链接、按钮或跳转**。管理端接入真实概览、审批、记忆、审计、Bot 编队与只读运行时页面；全量 45/45 测试、`pnpm build` 与浏览器 E2E（本地 full 28/28、smoke 14/14）通过。已合并 `main`（`15f914c`）并部署到生产；生产只读 smoke 14/14 通过（DSH Main 在线、Memory/Redis/执行机 MCP/PostgreSQL 正常）。详见 [docs/WEB-CONSOLE-UI.md](docs/WEB-CONSOLE-UI.md)。
- **GitHub 私有仓库**：<https://github.com/K1otoko/agent-platform>。`main` 分支推送后由 GitHub Actions 自动完成校验与三机部署；PR 只运行校验，不部署。
- 原始文档未改动；修订后的规格在 [docs/AGENT-PLATFORM-SPEC.md](docs/AGENT-PLATFORM-SPEC.md)。
- 评审问题逐条处置见 [docs/DECISIONS.md](docs/DECISIONS.md)。
- 分步里程碑与验收见 [docs/MILESTONES.md](docs/MILESTONES.md)。
- 后续开发/运维 Agent 请先读 [AGENTS.md](AGENTS.md)：硬约束、本地验证、三台服务器现状、踩坑记录与完成标准都在那里。

## 已实现

- **M1 Memory Service**：facts/projects CRUD、仅 Main 写 token、中文关键词 + `pg_trgm` 召回、过期过滤、项目历史独立表、审计。
- **M2 Main 单轮闭环**：登录/JWT、会话/消息、`POST /api/messages` → `streamUrl`、可重放 SSE、Main 工具循环、`memory_write` 工具、40 条/12k token 摘要滚动、Mock/OpenAI/Anthropic/DeepSeek AI SDK provider 适配。
- **M3 Worker**：状态机、每用户并发 6、深度 2、超时/取消、inline 与 BullMQ 两种队列驱动、独立 `apps/worker`、有限工具循环、输出截断、Main 并行派生 2 个 Worker 后汇总。
- **M4 审批与执行机**：queued/pending/approved/rejected/expired/consumed 状态机、最多 3 个活跃工单、单次使用、`tool + argsHash` 绑定、原子校验消费、executor/worker 能力令牌、MCP Streamable HTTP 服务端、文件路径防逃逸、shell 白名单、Playwright 共享 profile 实现（可注入 FakeBrowser 测试）。
- **M5 Web 与审计**：React 19 + Vite + TanStack Query 双入口界面（`/` 对话、`/admin` Owner Console）、`traceId` 全链路审计查询、Dockerfile/compose/nginx、人工登录浏览器脚本；Arco 依赖保留但已不再使用。
- **V1 DSH（已部署到生产，2026-12-30）**：`MAIN_RUNTIME=dsh` 的 DSH Main（stock `sdk` profile + 受限 patch，每轮独立 DSH 子进程）、平台工具 MCP（`memory_search/memory_write/list_bots/dispatch_bot/wait_bots/cancel_bot/request_approval`）、Bot 注册表与派发 API（种子 Bot `dsh-researcher`、`api-fast`）、DSH Bot 运行时（仅 BullMQ；每次 run 隔离 DSH home/work，仅执行 MCP 能力令牌）。详见 [docs/BOT-PLATFORM-V1.md](docs/BOT-PLATFORM-V1.md)。

## Web 界面：双入口

按 2026-12-30 的 UI 改造，**对话与管理端不再互相跳转**，而是两个独立入口：

| 入口 | 用途 | 主要页面 |
|---|---|---|
| <http://127.0.0.1:8088/>（生产 <https://xpeach.top/>） | 对话端：专注会话与执行 | 欢迎/会话、流式回复、内嵌审批卡、本轮上下文 Sheet |
| <http://127.0.0.1:8088/admin>（生产 <https://xpeach.top/admin>） | Owner Console：治理与追溯 | 概览、审批、记忆、审计、Bot 编队、策略与运行时 |

- 共用管理员登录会话与深浅色主题；退出登录或 401 后两端会话一并清除。
- 对话端没有“管理后台/审批中心”等入口；管理端没有“返回对话/查看来源对话”等链接；审批详情中的来源会话只显示标题文本。
- 管理端使用真实 API：`GET /api/admin/overview`、`GET /api/admin/bots`、`GET /api/audit?limit&traceId&actor&action`，以及既有审批、记忆/项目与 Bot 接口。Bot 仍只能由 Main 派发，记忆仍只由 Main 写入，审批仍由 Orchestrator 校验并一次性消费。
- 设计语言：瓷白环境光 + 磨砂玻璃；对话端更沉浸，管理端“Porcelain Console”更密、更扁平；支持深色主题、命令面板（`Ctrl/⌘ K`）、管理端 `Ctrl/⌘ 1–6` 与 390px 移动端抽屉。
- 详细页面/接口/质量修复/已知边界见 [docs/WEB-CONSOLE-UI.md](docs/WEB-CONSOLE-UI.md)。
- 浏览器 E2E：`pnpm e2e:web`（默认只读 `smoke`；`WEB_E2E_MODE=full` 仅用于一次性本地栈）。说明见 [scripts/web-e2e/README.md](scripts/web-e2e/README.md)。

## GitHub Actions（CI/CD）

- Workflow：`.github/workflows/ci-cd.yml`，支持 `main` 推送和手动 `workflow_dispatch`。
- `verify`：Node **24.22.3** + pnpm 11，执行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm test`，并上传 Web 构建产物。DSH engine 要求 `^24.22.3 || >=26.13.1`；所有 Dockerfile 也统一为 `node:24.22.3-bookworm-slim`。
- 部署按 `deploy-exec` → `deploy-core` → `deploy-gateway` 顺序执行，任何一步失败会阻断后续步骤；部署完成后校验 MCP 真实浏览器、Orchestrator 内部健康和公网 HTTPS。
- 仓库 Secrets 只需一个：`DEPLOY_SSH_PRIVATE_KEY`（无口令 ed25519 私钥）。CI 只把它用于 SSH 到三台服务器；对应公钥已加入三台服务器的 `authorized_keys`。同一密钥对也以允许写权限的仓库 Deploy key 注册，供工作区本地 `git push`；本地私钥位于仓库外的 `.tools/deploy-keys/`，不提交。主机公钥固定在 `.github/ssh_known_hosts`。
- 部署脚本在 `.github/scripts/`。它们使用 `git archive` 同步仓库文件，不覆盖服务器 `.env`；执行机重建时会自动复用本地 Playwright 缓存。当前生产远端仍是独立 IP 白名单 + `DOCKER-USER`，不要把数据库/Redis/MCP 端口对外开放。
- 私有仓库的 Git 工作副本位于工作区 `C:\Users\73689\Documents\deepseek-harness\default-workspace\agent-platform`，已配置仓库级 `core.sshCommand`，可直接 `git push`；开发改动需要同步到桌面交付副本。

## 环境要求

- Node.js ≥ **24.22.3**（DSH engine 要求 `^24.22.3 || >=26.13.1`；本机验证用 24.22.3）
- pnpm 11（lockfile 锁定依赖）
- PostgreSQL 16（测试/开发可用 `embedded-postgres` 自动启动，生产用 Docker）
- Redis 7 仅 `QUEUE_DRIVER=bullmq` 时需要；本地默认 `inline`
- 真实浏览器自动化需要 Playwright Chromium；不装 Chromium 时用 mock/FakeBrowser 仍可跑通核心逻辑

## 快速开始（Docker Compose，推荐）

1. 复制配置并改掉所有密钥：

   ```bash
   cp .env.example .env
   node scripts/hash-password.mjs '你的新密码'   # 把输出填到 ADMIN_PASSWORD_HASH，并清空 ADMIN_PASSWORD
   ```

2. 主控机启动：

   ```bash
   docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
   ```

   - Web：<http://127.0.0.1:8088>
   - Orchestrator：<http://127.0.0.1:3000>（默认只绑定本机；公网请加 TLS 反向代理）
   - 默认 `MAIN_PROVIDER=mock`，无需模型密钥即可演示。真实模型见下文。

   本机单机演示使用 `deploy/docker-compose.yml`；当前三台云服务器的生产部署使用独立的
   `deploy/docker-compose.core.yml`、`deploy/docker-compose.mcp.yml` 与网关 nginx，
   不要混淆，详见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

3. 执行机（另一台 2C2G）启动 MCP：

   - 让主控 `.env` 中的 `MCP_URL` 指向执行机，例如 `http://执行机IP:8080/mcp`。
   - 让执行机 `.env` 的 `ORCHESTRATOR_URL` 指向主控可访问地址，例如 `http://主控IP:3000`；确保 `MCP_CAPABILITY_SECRET`、`APPROVAL_VERIFY_TOKEN` 与主控一致。
   - 执行机执行：

     ```bash
     docker compose --env-file .env -f deploy/docker-compose.mcp.yml up -d --build
     ```

   - 首次浏览器登录（扫码/验证码）用有头模式：

     ```bash
     pnpm --filter @agent-platform/mcp-server playwright:install
     pnpm --filter @agent-platform/mcp-server login https://你要登录的网站
     ```

     完成后 Enter 关闭，profile 持久化在 `BROWSER_PROFILE_DIR`（Docker 中是 `chrome-profile` 卷）。不要把执行机 MCP 端口裸露给公网。

## 本地开发（不用 Docker）

```bash
cp .env.example .env
# 1) 修改 DATABASE_URL/密钥；本地无 Redis 时保持 QUEUE_DRIVER=inline，并且不启动 apps/worker
# 2) 准备 PostgreSQL 16 数据库 agent 后：
pnpm install
pnpm db:generate
pnpm build
pnpm db:deploy

# 终端 A：Memory
pnpm --filter @agent-platform/memory-service dev
# 终端 B：Main Agent（需要 MEMORY_SERVICE_URL、ORCHESTRATOR_URL 等已在 .env）
pnpm --filter @agent-platform/main-agent dev
# 终端 C：Orchestrator（inline 队列模式无需 Redis）
pnpm --filter @agent-platform/orchestrator dev
# 终端 D：执行机（可选；没有它时浏览器/文件工具不可用，纯对话与 Worker-Mock 仍可运行）
pnpm --filter @agent-platform/mcp-server dev
# 终端 E：Web
pnpm --filter @agent-platform/web dev
```

如需使用 BullMQ：启动 Redis，`.env` 设 `QUEUE_DRIVER=bullmq`、`REDIS_URL=redis://127.0.0.1:6379`，再启动 `pnpm --filter @agent-platform/worker dev`；Orchestrator 不要再跑 inline 消费。

> 应用启动脚本已带 `--env-file-if-exists`，会从仓库根目录读取 `.env`。

## 配置真实模型

`MAIN_PROVIDER` 支持 `mock | openai | anthropic | deepseek | openai-compatible`；Worker 的 `WORKER_MODEL` 必须是 `provider:model`：

```ini
# DeepSeek 示例
MAIN_PROVIDER=deepseek
MAIN_MODEL=deepseek-chat
DEEPSEEK_API_KEY=sk-...
WORKER_MODEL=deepseek:deepseek-chat
SUMMARIZER_MODEL=          # 留空=沿用 Main

# OpenAI 兼容端点示例
MAIN_PROVIDER=openai-compatible
MAIN_MODEL=你的模型名
OPENAI_API_KEY=sk-...
OPENAI_BASE_URL=https://你的端点/v1
WORKER_MODEL=openai-compatible:你的模型名
```

> 所有 provider 适配通过 TypeScript 检查并共用 `LlmProvider` 接口；本交付环境没有模型 API Key，因此真实模型调用需在你配置 Key 后验证。Mock provider 与测试用 provider 已做端到端验证。

## V1 DSH Main + DSH Bot（可选，默认关闭）

DSH 是 v1 的 Agent Runtime 扩展：Main 仍是唯一长期记忆所有者与审批申请者，Bot 是一次性专家，所有 Bot 结果经 Main 汇总；Bot 之间不直接通信。**2026-12-30 已部署到生产并启用 `MAIN_RUNTIME=dsh`，真实 Key 验收通过**；V1 代码、本地测试（全量 45/45）、`pnpm build`、DSH Main / DSH Bot fake-model 联调、Linux 核心镜像构建与镜像内联调、首次 Actions 三机部署与真实 DeepSeek 验收均已完成；高并发/长时间压测仍待做。

- **DSH Main**：`.env` 设 `MAIN_RUNTIME=dsh`。DSH 经平台工具 MCP（7 个工具）使用记忆、Bot 调度与审批；每轮启动新的 DSH 子进程，上下文由平台 prompt（预取 facts/projects/摘要 + 近期消息）携带，不恢复 DSH Session；助手文本按步骤提交，非逐 token 流。
- **DSH Bot**：`bot_definition` + `worker_run.bot_id/runtime/artifacts`，种子 Bot `dsh-researcher`（DSH，浏览器只读调研）与 `api-fast`（API/mock 回退）；DSH Bot **必须 `QUEUE_DRIVER=bullmq`**（inline 拒绝派发），每次 run 使用隔离 DSH home/work 与仅限 `allowedTools` 的执行 MCP 令牌。
- **前置条件**：`DEEPSEEK_API_KEY`（headless DSH SDK 使用 API Key，**不使用 DSH 桌面登录态**）、`MCP_CAPABILITY_SECRET`、`PLATFORM_MCP_URL`、Node ≥ 24.22.3；生产 compose 已带 `DSH_MAIN_*` / `DSH_BOT_*` 默认值，`.env.example` 有完整说明。仅支持 `deepseek-official`，Codex/Claude Code Runtime 留待 V2。
- **安全**：两个受限 profile 禁用 DSH 原生 bash/fs/web/skills/subagent/schedule/plugin 等工具并关闭 telemetry；Bot 无平台 MCP/记忆/审批令牌；Main 平台 MCP 令牌绑定活跃 trace。详见 [docs/BOT-PLATFORM-V1.md](docs/BOT-PLATFORM-V1.md) 与 [docs/DSH-BOT-PLATFORM-DESIGN.md](docs/DSH-BOT-PLATFORM-DESIGN.md)。
- **本地 fake-model 端到端（已通过）**：
  - DSH Main：`pnpm build && pnpm dsh:e2e` 启动真实 DSH Main + 真实平台 `/mcp/main`（假模型/桩服务），验证 7 个工具与记忆/Bot/审批流程并输出 `E2E_PASS`。
  - DSH Bot：`pnpm build` 后 `DSH_E2E_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/agent_test pnpm dsh:bot-e2e`（仅回环测试库；脚本 `scripts/dsh-e2e/bot-run.mjs`）运行真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 本地 `mcp-server` 执行 MCP + 假模型；模型仅见 `mcp__execution__file_read`/`file_write`，工具调用成功，成功/超时/取消终态与 per-run 目录清理均通过。
  - 两者都是可选联调脚本，**不属于 `pnpm test`**、不是 CI 阻塞步骤；不覆盖真实推理、真实执行机，DSH Bot 脚本也不经过 BullMQ。说明见 `scripts/dsh-e2e/` 与 [docs/BOT-PLATFORM-V1.md](docs/BOT-PLATFORM-V1.md) §5/§7。
- **Linux/Docker 验证（已通过）**：在 agent-core 上用 `NPM_REGISTRY=https://registry.npmmirror.com` 构建核心镜像成功（约 3GB，Node v24.22.3，含 DSH 原生依赖）；镜像内 `--network none` 跑通 DSH Main fake-model E2E，使用临时回环 PostgreSQL 跑通 DSH Bot fake-model E2E（成功/超时/取消）。首次 GitHub Actions 全链路（含 MCP/Web 镜像重建）已于 2026-12-30 完成并上线。
- **真实 Key 生产验收（2026-12-30 已通过）**：普通对话返回“DSH Main 真实模型验收通过。”（usage 2860/26）；`memory_write` 写入的验收记忆在新会话成功召回并已删除；`dsh-researcher` 真实派发（run `wr_2g6drcewm1sbazf90i`，runtime `dsh`）成功只读浏览 example.com（usage 8933/454，审计含 `dsh.turn`）；`request_approval` 工单 `ap_l9zrz65u7jkb77tivs`（`shell.exec`）创建后由验收脚本以管理员账号拒绝，未执行。验收后无残留 DSH 子进程与 Bot run 目录，主服务内存均 <130MiB（主机约 1146/3718MiB）。

## Mock 演示

默认配置下可用以下消息体验（Web 或 API）：

- `记住我不爱早起`：Main 调用 `memory_write`，随后 `我有什么偏好？`、甚至新建会话后再问都能召回。
- `帮我做一份云南旅游攻略`：Main 派生 2 个 Worker 并行执行，`wait_workers` 汇总输出。
- `提交表单`：Main 通过 `request_approval` 创建 `web.submit` 工单，审批卡直接出现在当前对话；可在对话内或 Owner Console 的审批页拒绝/通过（mock 下没有真实页面，批准会执行为失败并记录，不会假装成功）。

服务启动后可执行 `pnpm smoke`（读取 `.env` 的 `ADMIN_USER_ID/ADMIN_PASSWORD`，默认请求 `http://127.0.0.1:3000`）自动验证“记住偏好 → 新问题召回”并检查最终回答包含该偏好。

## 测试

```bash
pnpm test
```

- 默认由 `tests/global-setup.ts` 用 `embedded-postgres@16.16.0-beta.19` 自动启动真实 PostgreSQL 16 并执行迁移。
- 如果已有可用的测试库，可设置 `TEST_DATABASE_URL=postgresql://.../agent_test`，全局 setup 会跳过内嵌启动。
- 测试会清空测试库表数据，切勿指向生产库。
- 覆盖：M1 记忆鉴权/召回/过期/项目历史；M2 工具写记忆、跨会话召回、SSE、摘要滚动、审计 API；M3 双 Worker 并行汇总、并发上限、深度限制、超时；M4 未审批拦截、审批一次性执行、重放拒绝、参数绑定、排队/过期、路径约束、shell 白名单；以及协议/令牌/URL/密码等单测。
- V1 新增 `tests/bots.test.ts` 13 个用例（Bot 注册表 CRUD/鉴权/校验、派发、并发准入、孤儿回收、inline 模式 DSH 拒绝、Main 工具与 `/mcp/main` 等）与 `tests/unit.test.ts` 1 个 DSH Main prompt 边界用例；Web Console 改造新增 `tests/admin-api.test.ts` 7 个用例（管理端概览/权限/健康降级、Bot 管理列表、审计查询/筛选/参数校验）。**全量 7 个测试文件 45/45 通过**；`pnpm build` 通过（全部 package/app + Web Vite）。
- 自动化测试中的审批/执行路径仍用注入的 `FakeBrowser`，不依赖网络/Chromium；生产执行机已实际安装 Chromium 并验收了 MCP 的 `browser_open`/`browser_close`，本地首次使用仍可按上面的登录步骤操作。

## 常用检查

```bash
pnpm build          # prisma generate + 全部 workspace 构建（含 Web Vite 生产包）
pnpm typecheck      # 各 package/app tsc --noEmit（Web 也包含）
pnpm db:deploy      # 应用 prisma/migrations
```

## 安全与运维要点

- `.env.example` 中所有 `change-me*` 必须更换；生产优先用 `ADMIN_PASSWORD_HASH`。
- 内部服务端口不要对公网开放：Orchestrator 公开 `/api/*`，`/internal/*` 只允许服务网络；Memory/Main/Worker 不应发布端口。
- 审批不是摆设：MCP 会在执行 `browser_click/browser_fill/browser_submit/file_delete/shell_exec` 前回连 Orchestrator 消费工单；Worker 令牌没有高危执行权限。
- `WORK_DIR` 与浏览器 profile 不要和日常个人文件混用；`SHELL_ALLOWLIST` 为空时 shell 工具完全禁用，只放你确实需要且可控的可执行文件。
- 默认 `BROWSER_ALLOW_PRIVATE_NETWORK=false`，会拒绝 localhost/私网/链路本地地址及解析到这些地址的域名；仅内网测试明确设为 `true`。
- 审计和日志可能包含用户内容，请限制数据库与日志访问并做好备份/清理策略；审批 DTO 与服务日志层对密码类字段做了脱敏，但执行所需参数仍保存在数据库。

## 已知边界

详见规格 §12、[docs/BOT-PLATFORM-V1.md](docs/BOT-PLATFORM-V1.md) §5 与 [docs/WEB-CONSOLE-UI.md](docs/WEB-CONSOLE-UI.md)：无附件上传、无企业微信完整回调、事件总线在进程内、无多租户/向量库；DSH V1 仅支持 DSH/API 两种 Bot Runtime，Codex/Claude Code、DSH 会话恢复、审批结果自动回灌仍未完成；高并发/长时间压测与真实 Key 失败/超时边界演练未做。本地默认 Mock provider；生产已通过 Docker Compose 部署为三机架构，核心机 `MAIN_RUNTIME=dsh` 并配置真实 DeepSeek Key（2026-12-30 完成真实 Key、真实执行机与 BullMQ 验收）。部署状态与验收证据见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

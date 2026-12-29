# agent-platform v1.1

按桌面上的《个人 Agent 平台 · 开发规格说明书 v1.0》与评审意见落地后的可运行实现。

- **当前生产已部署**：<https://xpeach.top>（`agent-gateway` → `agent-core` → `agent-exec`，模型为 mock）。生产拓扑、入口凭据位置、防火墙、运维命令、验收记录与已知限制见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。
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
- **M5 Web 与审计**：React 19 + Vite + Arco 面板（对话/审批/记忆/审计）、`traceId` 全链路审计查询、Dockerfile/compose/nginx、人工登录浏览器脚本。

## GitHub Actions（CI/CD）

- Workflow：`.github/workflows/ci-cd.yml`，支持 `main` 推送和手动 `workflow_dispatch`。
- `verify`：Node 24 + pnpm 11，执行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm test`，并上传 Web 构建产物。
- 部署按 `deploy-exec` → `deploy-core` → `deploy-gateway` 顺序执行，任何一步失败会阻断后续步骤；部署完成后校验 MCP 真实浏览器、Orchestrator 内部健康和公网 HTTPS。
- 仓库 Secrets 只需一个：`DEPLOY_SSH_PRIVATE_KEY`（无口令 ed25519 私钥）。CI 只把它用于 SSH 到三台服务器；对应公钥已加入三台服务器的 `authorized_keys`。同一密钥对也以允许写权限的仓库 Deploy key 注册，供工作区本地 `git push`；本地私钥位于仓库外的 `.tools/deploy-keys/`，不提交。主机公钥固定在 `.github/ssh_known_hosts`。
- 部署脚本在 `.github/scripts/`。它们使用 `git archive` 同步仓库文件，不覆盖服务器 `.env`；执行机重建时会自动复用本地 Playwright 缓存。当前生产远端仍是独立 IP 白名单 + `DOCKER-USER`，不要把数据库/Redis/MCP 端口对外开放。
- 私有仓库的 Git 工作副本位于工作区 `C:\Users\73689\Documents\deepseek-harness\default-workspace\agent-platform`，已配置仓库级 `core.sshCommand`，可直接 `git push`；开发改动需要同步到桌面交付副本。

## 环境要求

- Node.js ≥ 22.12（本机验证用 24.22.3）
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

## Mock 演示

默认配置下可用以下消息体验（Web 或 API）：

- `记住我不爱早起`：Main 调用 `memory_write`，随后 `我有什么偏好？`、甚至新建会话后再问都能召回。
- `帮我做一份云南旅游攻略`：Main 派生 2 个 Worker 并行执行，`wait_workers` 汇总输出。
- `提交表单`：Main 通过 `request_approval` 创建 `web.submit` 工单；到“审批”页拒绝/通过（mock 下没有真实页面，批准会执行为失败并记录，不会假装成功）。

服务启动后可执行 `pnpm smoke`（读取 `.env` 的 `ADMIN_USER_ID/ADMIN_PASSWORD`，默认请求 `http://127.0.0.1:3000`）自动验证“记住偏好 → 新问题召回”并检查最终回答包含该偏好。

## 测试

```bash
pnpm test
```

- 默认由 `tests/global-setup.ts` 用 `embedded-postgres@16.16.0-beta.19` 自动启动真实 PostgreSQL 16 并执行迁移。
- 如果已有可用的测试库，可设置 `TEST_DATABASE_URL=postgresql://.../agent_test`，全局 setup 会跳过内嵌启动。
- 测试会清空测试库表数据，切勿指向生产库。
- 覆盖：M1 记忆鉴权/召回/过期/项目历史；M2 工具写记忆、跨会话召回、SSE、摘要滚动、审计 API；M3 双 Worker 并行汇总、并发上限、深度限制、超时；M4 未审批拦截、审批一次性执行、重放拒绝、参数绑定、排队/过期、路径约束、shell 白名单；以及协议/令牌/URL/密码等单测。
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

详见规格 §12：无附件上传、无企业微信完整回调、无 DSH/CLI Worker、事件总线在进程内、无多租户/向量库。生产环境已实际通过 Docker Compose 部署为三机架构并完成联调；当前只配置了 Mock provider，真实模型 Key 仍需你提供。部署状态与验收证据见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

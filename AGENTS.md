# AGENTS.md — 开发与运维约定

> 面向后续开发/运维 Agent。动手前先读本文件，再读 `docs/AGENT-PLATFORM-SPEC.md`、`docs/DECISIONS.md`、`docs/MILESTONES.md`。
> 最近更新：2026-12-29

## 0. 当前状态

- 需求基线已从原始 v1.0 修订为 **v1.1**；原桌面 `DOC` 文件夹的两份文档保留未改。
- 代码、测试、文档已复制到桌面 `C:\Users\73689\Desktop\agent-platform`，工作区 `C:\Users\73689\Documents\deepseek-harness\default-workspace\agent-platform` 保留开发副本。**改代码时确认当前在改哪一份，并同步另一份。Git 仓库目前在工作区副本，桌面交付副本因 Windows 拒绝 `git.exe` 写入 `.git` 锁文件而不含 `.git`；提交前把桌面副本的改动同步到工作区。**
- 本地 Mock 模式已跑通；**24 个测试在真实 PostgreSQL 16.16 上全部通过**；所有 package/app 的 TypeScript 构建和 Web Vite 构建通过。
- **生产三机已部署并验收（2026-12-29）**：<https://xpeach.top>，当前为 mock provider；入口、拓扑、防火墙、账号凭据位置、运维命令和验收记录见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。
- **GitHub 私有仓库与 CI/CD 已建立**：<https://github.com/K1otoko/agent-platform>，`main` 分支推送触发 `.github/workflows/ci-cd.yml`（校验通过后执行机 → 核心机 → 网关）。Actions 唯一 Secret 为 `DEPLOY_SSH_PRIVATE_KEY`，CI 中只用于 SSH 到三台服务器；同一密钥对也注册为写权限 Deploy key 供工作区推送。PR 不部署。

## 1. 不可违反的设计约束

改任何代码前先确认没有破坏以下规则，配套测试见 `tests/approval-mcp.test.ts` 和 `tests/memory.test.ts`：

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

## 2. 需求与文档

- 规格：`docs/AGENT-PLATFORM-SPEC.md`（v1.1，实施基线）
- 决策/评审处置：`docs/DECISIONS.md`
- 里程碑与当前完成状态：`docs/MILESTONES.md`
- 生产部署、运维与验收：`docs/DEPLOYMENT.md`
- 使用/部署/模型配置：`README.md`
- 新增架构决策时：同时改 `AGENTS.md`（如影响长期约束）、规格对应章节和必要的测试；不要只口头约定。

v1.1 明确不做/暂缓：多租户、向量库、知识库上传、Worker 消息总线、自动模型路由、附件上传、完整企业微信回调、DSH/CLI Worker（沙箱方案明确前禁止开放）。

## 3. 技术栈与目录

- TypeScript 5.9.3 strict + ESM、Node ≥22.12、pnpm 11 workspace、Turborepo
- Express 5、Zod 4、Prisma 7.10.1（`@prisma/adapter-pg`）、PostgreSQL 16
- Redis 7 + BullMQ 6（生产）；`QUEUE_DRIVER=inline`（本地/测试）
- AI SDK 6.0.355（OpenAI/Anthropic/DeepSeek 适配）+ Mock/Scripted provider
- MCP 官方 SDK 1.32.3，Streamable HTTP 无状态服务端
- React 19 + Vite 8 + Arco + TanStack Query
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
- `apps/worker/src/main.ts`、`packages/worker-runtime/src/index.ts`：BullMQ Worker 与一次性 Worker 运行时
- `mcp-server/src/server.ts`、`http.ts`、`browser.ts`、`files.ts`、`shell.ts`：执行机工具与安全边界
- `prisma/schema.prisma`、`prisma/migrations/20261229000000_init/migration.sql`：数据库与 pg_trgm/GIN 索引
- `tests/`：5 个测试文件，24 个用例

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
- 真实模型 provider 只用 TypeScript 构建验证过，无 API Key 时未做真实调用；不要假定真实 provider 已经端到端验收。
- 本机未安装真实 Chromium；自动化测试的浏览器链路用 FakeBrowser。生产执行机已实际安装 Chromium，并通过 MCP `browser_open`/`browser_close` 验收真实页面操作。

## 5. 三台云服务器（2026-12-29 已部署并验收）

| 角色 | 主机名 | 公网 IP | 系统 | 当前状态 |
|---|---|---|---|---|
| 阿里云 2C2G，域名/公网 Web 入口 | `agent-gateway` | `47.95.141.249` | Ubuntu 24.04.5 LTS | host nginx + Let's Encrypt + 静态 Web；22/80/443 公网 |
| 腾讯云 4C4G，生产核心 | `agent-core` | `82.157.201.240` | Ubuntu 26.04 LTS | Docker 7 服务；DB/Redis 不发布；3000 仅白名单 |
| 腾讯云 2C2G，MCP 执行机 | `agent-exec` | `82.157.56.196` | Ubuntu 26.04 LTS | MCP + Chromium 容器；8080 仅核心机白名单 |

- SSH：三台都只允许密钥登录（`PasswordAuthentication no`）。本机部署密钥在 workspace-hub 存储中（不要复制到仓库）；阿里云 `root`，腾讯云 `ubuntu`（NOPASSWD sudo，docker 组）。云助手/OrcaTerm 可用于急救。Docker 29.1.3、Compose v2.40.3，日志轮转 10 MB × 3。
- 生产入口：<https://xpeach.top>、<https://www.xpeach.top>；Let's Encrypt 证书自动续期（当前到期 2027-03-29）。只改了 DNS `@`/`www` A 记录指向 `47.95.141.249`。管理员账号 `owner`，密码不写入仓库；本机桌面 `agent-platform-ADMIN-LOGIN.txt` 与 `agent-core:/opt/agent-platform/.env`（600）各存一份。当前 `MAIN_PROVIDER=mock`。
- 服务器源码/配置：`/opt/agent-platform`；核心机 `deploy/docker-compose.core.yml`，执行机 `deploy/docker-compose.mcp.yml`；网关 Web 在 `/var/www/agent-platform`，nginx 配置 `/etc/nginx/sites-available/agent-platform.conf`。完整拓扑、构建与运维命令见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。
- `agent-core` 运行 postgres、redis、migrate、memory-service、main-agent、orchestrator、worker；PostgreSQL/Redis 不发布 host 端口，除 orchestrator 3000 外不发布端口。`agent-exec` 只运行 mcp-server + Chromium。`deploy/docker-compose.yml` 仍是单机演示版，不能用于三机生产。
- **防火墙是双层控制**：云控制台防火墙 + `/usr/local/sbin/agent-platform-docker-firewall` 写入 `DOCKER-USER` 链（systemd 模板 `agent-platform-docker-firewall@.service`，`PartOf=docker.service`）。核心机 3000 仅放行网关/执行机公网与云内网来源；执行机 8080 仅放行核心机公网与云内网来源。Docker 发布端口绕过 UFW，所以不能删掉 `DOCKER-USER` 保护；Docker 重启后要确认两个 unit 仍为 active 且 `iptables -S DOCKER-USER` 有规则。
- 云防火墙本次在腾讯轻量控制台新增了核心机 TCP 3000 的四条来源规则、执行机 TCP 8080 的两条来源规则；阿里云安全组原有 22/80/443 未改。执行机原有“TCP 5432 对 0.0.0.0/0 允许”的规则**保留未删**（UFW 拦截且无监听器，建议确认后清理）；核心机原有 80/443 放行也建议复核。
- 两台腾讯云主机已配置 Docker Hub 内网镜像 `https://mirror.ccs.tencentyun.com`；npm 使用 npmmirror。Playwright 镜像大文件易在 30 秒读超时处重试，执行机已缓存三个官方压缩包于 `/opt/agent-platform/playwright-mirror`（约 342 MB）；镜像重建时临时本地源方法见部署手册，构建后必须停掉临时源并删除 UFW 临时放行。
- 内部网关→核心→MCP 的链路是公网 IP 上 HTTP + 来源白名单，未启用 TLS/mTLS；在加私有网络或链路加密前不要扩大白名单。事件总线在进程内，orchestrator 重启会丢失未完成的 SSE trace。
- **自动部署**：push 到 `main` 或手动运行 Actions workflow `CI and deploy`。流水线顺序固定为 verify（安装、全量构建、24 项测试、上传 Web artifact）→ deploy-exec（更新源码、构建并启动 MCP、真实浏览器自检）→ deploy-core（更新源码、迁移/启动并检查内部健康）→ deploy-gateway（下载 Web artifact、校验/更新 nginx、原子切换静态目录、公网 HTTPS 检查）。PR 只运行 verify；只有 main 才可部署。改动服务器 IP 时同时更新 `.github/ssh_known_hosts` 和三个 deploy 脚本以及云防火墙。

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
- **云主机 NAT 与 Docker 发布**：腾讯云主机的公网 IP 不在本机网卡上，`ports: "${CORE_BIND_IP}:..."` 不能填公网 IP（会 bind 失败）；当前用 `0.0.0.0` 发布并靠云防火墙 + `DOCKER-USER` 限制。内网地址随实例可能变化（当前核心 `10.2.0.16`、执行 `10.2.4.9`），换实例/重建后要同步更新防火墙脚本与云规则。
- **构建下载**：Docker Hub 在腾讯云直连超时，需配置 registry mirror；Playwright 的官方 CDN 与公共镜像可能在大文件中途 30 秒读超时，执行机上的 `/opt/agent-platform/playwright-mirror` 缓存与临时本地源是当前已验证的可靠重建方式（见部署手册）。Prisma 需要 `openssl`，核心 Dockerfile 已显式安装。
- **Actions 约定**：`DEPLOY_SSH_PRIVATE_KEY` 是 CI 部署用的无口令 ed25519 私钥，CI 只把它用于 SSH 到三台服务器，不要把私钥写进仓库/日志/回复。同一密钥对同时作为仓库写权限 Deploy key 供工作区推送（本地副本在 `.tools/deploy-keys/`）；轮换时需同时更新 Actions Secret、GitHub Deploy key 和三台服务器的 `authorized_keys`。三个 job 的部署用户分别是 `root@47.95.141.249`、`ubuntu@82.157.201.240`、`ubuntu@82.157.56.196`。修改 `.github/workflows/ci-cd.yml` 或部署脚本后要观察一次真实 Actions 运行结果。Google/GitHub 等外部下载失败时优先检查 workflow 日志和服务器本地缓存，不要在 workflow 中回退成把服务器明文密码/长期 PAT 放进去。
- 仓库已初始化 Git 并关联 `origin`（`git@github.com:K1otoko/agent-platform.git`）；不要随意 `git reset` 或强推 `main`，它会直接触发三机部署。改动前确认当前工作目录是桌面副本还是工作区副本，改后必要时同步。

## 7. 完成标准

每次改动至少做到：

1. 不破坏第 1 节硬约束；改动涉及协议/权限/数据模型时先更新规格/决策文档。
2. 新增或修改行为补对应测试（至少覆盖一个失败路径）。
3. 运行构建与全量测试：

```bash
pnpm build
pnpm test
```

4. 涉及 Web 时 `pnpm --filter @agent-platform/web build`（或直接 Vite 构建）。
5. 涉及部署时先检查安全组/防火墙，不把 `/internal/*`、PostgreSQL、Redis、MCP 暴露给公网；不在回复/日志里打印真实密钥或密码。
6. 完成后更新 `docs/MILESTONES.md` 的勾选项和本文件的状态描述（如果状态发生实质变化）；部署变化还要同步 `docs/DEPLOYMENT.md` 与 `README.md`，并清理验收测试数据和构建用临时源/防火墙临时规则。提交并在 `main` 上推送后，到 GitHub Actions 确认 CI/CD 运行成功。

# 生产部署与运维手册

> 最近部署并验收：2026-12-29。当前模型为 `mock`，用于验收平台功能，不调用真实大模型。
> 修改代码/配置前先读根目录 [AGENTS.md](../AGENTS.md) 中的硬约束。

## 1. 访问入口与账号

- Web：<https://xpeach.top>，`https://www.xpeach.top` 同样可用；HTTP 自动跳转 HTTPS。
- 管理员账号：`owner`。生产密码不写入仓库或本文档；本机保存在桌面
  `agent-platform-ADMIN-LOGIN.txt`（仅当前用户可读），服务器上保存在
  `agent-core` 的 `/opt/agent-platform/.env`（权限 600）。
- TLS：Let's Encrypt，证书名 `xpeach.top`，同时覆盖 `www.xpeach.top`，到期日
  2027-03-29；`certbot.timer` 自动续期。
- 模型：`MAIN_PROVIDER=mock`、`WORKER_MODEL=mock:worker`。真实模型与密钥的配置见
  [README](../README.md)，修改 `agent-core` 的 `.env` 后重建或重启对应服务即可。

## 2. GitHub 仓库与自动部署

- 私有仓库：<https://github.com/K1otoko/agent-platform>，默认分支 `main`；Actions 运行记录：
  <https://github.com/K1otoko/agent-platform/actions>。
- Git 工作副本目前在 workspace 的 `agent-platform` 目录；桌面 `agent-platform` 是不含
  `.git` 的交付镜像（Windows 拒绝 `git.exe` 写入桌面目录下的 `.git` 锁文件）。
- 工作区仓库已配置仓库级 `core.sshCommand`，使用 `.tools/deploy-keys/` 中的密钥和
  `.tools/github_known_hosts`，可直接 `git push`。
- Workflow 在 `.github/workflows/ci-cd.yml`。push 到 `main` 或手动运行
  `CI and deploy` 会触发流水线；Pull Request 只执行 `verify`，不持有部署密钥。
  流水线顺序：

  1. `verify`：Node 24 + pnpm 11，执行安装、全量构建、24 项测试，并上传 `web-dist` artifact。
  2. `deploy-exec`：`git archive` 同步源码到执行机，重建 MCP 镜像，启动后校验真实 Chromium。
  3. `deploy-core`：同步源码，Docker Compose 构建并应用迁移，等待健康检查，再检查
     Orchestrator 内部 db/memory/mcp/redis 探针。
  4. `deploy-gateway`：上传 Web artifact，校验并安装 nginx 站点配置（失败自动回滚配置），
     切换静态根目录并 reload，最后从 GitHub runner 验证公网 HTTPS。
- GitHub Actions 唯一必需的 Secret：`DEPLOY_SSH_PRIVATE_KEY`，无口令 ed25519 私钥。CI 只把它
  用于 SSH 到三台服务器；对应公钥已加入三台服务器的 `authorized_keys`。同一密钥对同时以
  允许写权限的仓库 Deploy key（`agent-platform GitHub Actions deploy`）注册，供工作区本地
  `git push` 使用；本地私钥在 `.tools/deploy-keys/`（仓库外、不提交）。轮换时需同时更新
  Actions Secret、GitHub Deploy key 和三台服务器的 `authorized_keys`。仓库提交的
  `.github/ssh_known_hosts` 固定了三台服务器的 SSH 主机公钥（非机密）；如果重装系统或更换
  实例，必须同时更新该文件、云防火墙白名单和部署脚本中的地址。
- 服务器前置条件：核心机/执行机已有 `/opt/agent-platform/.env`（600），网关已有
  Let's Encrypt 证书和 nginx。流水线只更新源码、镜像、站点文件和静态 Web，不会创建云资源、
  修改云安全组或服务器 `.env`。首次空白服务器初始化仍需按本文后续章节手工完成。
- 执行机若保留 `/opt/agent-platform/playwright-mirror`，workflow 会在构建期间自动临时启动仅
  Docker 网桥可访问的本地源并在结束后（包括失败）关闭、撤销 UFW 临时规则；缓存不存在时
  回退到服务器 `.env` 中的 Playwright 镜像。脚本见 `.github/scripts/`。
- 回滚：推荐 `git revert <bad-commit>` 后 push 到 `main` 重新走流水线；或使用修复提交。
  当前 Compose 是单机替换容器，不是蓝绿/零停机部署，发布期间 API 和 MCP 会短暂中断。

## 3. 三机拓扑

| 角色 | 主机名 | 公网 IP | 系统 | 运行内容 |
|---|---|---|---|---|
| 入口/网关 | `agent-gateway` | `47.95.141.249` | Ubuntu 24.04.5 LTS | host nginx + 静态 Web + TLS |
| 核心 | `agent-core` | `82.157.201.240` | Ubuntu 26.04 LTS | postgres、redis、migrate、memory-service、main-agent、orchestrator、worker |
| 执行机 | `agent-exec` | `82.157.56.196` | Ubuntu 26.04 LTS | mcp-server（含 Playwright Chromium） |

调用链：

```text
浏览器 → HTTPS/443 agent-gateway (nginx/Web)
           └─ /api/ → http://82.157.201.240:3000 (agent-core orchestrator)
                          ├─ memory-service / main-agent（Docker 内网）
                          ├─ postgres / redis（仅 Docker 内网）
                          ├─ worker → BullMQ/redis
                          └─ MCP → http://82.157.56.196:8080/mcp
                                     └─ 高风险工具执行前回调 orchestrator 校验审批
```

- 只有网关的 22/80/443 面向公众；Orchestrator 的 3000 只接受网关、执行机来源；
  MCP 的 8080 只接受核心机来源。PostgreSQL、Redis、Memory、Main 均未发布到 host。
- DNS 只改了 `@` 和 `www` 两条 A 记录，指向 `47.95.141.249`；原有 `api`、`admin`、
  `sso` 和 `_dnsauth` 记录未动。
- 核心机与执行机的公网 IP 是云上 NAT 映射，不是网卡本机地址；因此容器发布端口使用
  `0.0.0.0`，由云防火墙 + `DOCKER-USER` 链做来源限制。不要改成绑定公网 IP。

## 4. 网络访问控制

### 云防火墙

- 阿里云安全组（网关）：入方向 22/80/443；本次未改动，原本已存在。
- 腾讯云轻量核心机：本次新增 TCP 3000，来源为核心机的四个受控地址：
  `47.95.141.249`、`172.21.250.211`（网关公/私网）、`82.157.56.196`、
  `10.2.4.9`（执行机公/私网）。
- 腾讯云轻量执行机：本次新增 TCP 8080，来源为 `82.157.201.240`、`10.2.0.16`
  （核心机公/私网）。
- **既有规则风险（未擅自删除）**：执行机防火墙原本就有一条允许 `0.0.0.0/0`
  访问 TCP 5432 的规则；执行机没有 PostgreSQL 监听器，且 host UFW 不允许 5432，
  当前不会暴露数据库。请确认业务不需要该规则后在控制台删除。核心机防火墙原有的
  80/443 也在控制台保留，但核心机 UFW 未放行 80/443，且没有对应监听器。

### 主机 UFW

- 网关：22、80、443；核心机：22、以及来自网关/执行机公网的 3000；执行机：22、
  以及来自核心机公网的 8080。
- Docker 发布的端口会绕过 UFW 的 INPUT 规则，所以下面的 `DOCKER-USER` 限制是必需的。

### Docker 发布端口限制

- 已安装 `/usr/local/sbin/agent-platform-docker-firewall` 和
  `/etc/systemd/system/agent-platform-docker-firewall@.service`。
- 核心机实例 `agent-platform-docker-firewall@core.service`：仅放行四个来源访问
  Docker 转发端口 3000，其余 DROP。
- 执行机实例 `agent-platform-docker-firewall@exec.service`：仅放行核心机公/私网
  来源访问 Docker 转发端口 8080，其余 DROP。
- 服务 `PartOf=docker.service`，Docker 重启时会重新应用规则。检查：

```bash
systemctl is-active agent-platform-docker-firewall@core.service   # 核心机
systemctl is-active agent-platform-docker-firewall@exec.service   # 执行机
sudo iptables -S DOCKER-USER
```

- 已验证：未在允许列表中的网关主机访问执行机 8080 超时；核心机和执行机的
  3000/8080 从当前本机无法取得 HTTP 响应（本机网络可能拦截 TCP，因此以云规则、
  `DOCKER-USER` 链和网关→执行机的负向测试为准）。不要让 MCP 或 `/internal/*` 出现在
  网关的 `location` 中。
- **传输加密边界**：网关到核心、核心到 MCP 的内部调用是公网 IP 上的 HTTP，仅靠云
  防火墙 + `DOCKER-USER` 来源白名单保护，链路本身未做 TLS/mTLS。后续建议改为云内网/
  WireGuard/TLS；在此之前不要放开来源白名单。

## 5. 服务器上的文件

- 核心机与执行机：源码和 `.env` 在 `/opt/agent-platform`，`.env` 权限 600；
  `.env` 不进入源码包，也不能提交到仓库。
- 核心机 compose：`deploy/docker-compose.core.yml`；执行机：
  `deploy/docker-compose.mcp.yml`。所有命令在 `/opt/agent-platform` 下执行，并显式传
  `--env-file .env`。
- 网关：静态 Web 在 `/var/www/agent-platform`；站点配置在
  `/etc/nginx/sites-available/agent-platform.conf`，已链接到 `sites-enabled`，默认站点
  已移除；TLS 由 Certbot 管理同一文件。
- 执行机保留构建缓存 `/opt/agent-platform/playwright-mirror`（约 342 MB），其中是
  Playwright 1.66 对应版本的 Chrome for Testing、Headless Shell 和 FFmpeg 压缩包。
  它们不是运行依赖；运行依赖已打进镜像。
- 两机 `/opt/agent-platform/run-core-deploy.sh`、`run-exec-deploy.sh` 是异步构建
  辅助脚本，成功/失败分别留下 `deploy-core.ok|failed`、`deploy-exec.ok|failed`。

## 6. 常用运维

### 状态与日志

```bash
# 核心机
cd /opt/agent-platform
docker compose --env-file .env -f deploy/docker-compose.core.yml ps
docker compose --env-file .env -f deploy/docker-compose.core.yml logs --tail=100 worker

# 执行机
cd /opt/agent-platform
docker compose --env-file .env -f deploy/docker-compose.mcp.yml ps
docker compose --env-file .env -f deploy/docker-compose.mcp.yml logs --tail=100 mcp-server
```

期望核心机 postgres、redis、memory-service、main-agent、orchestrator 为 healthy，
worker 为 Up；执行机 mcp-server 为 healthy。

核心机内部健康探针（需在 orchestrator 容器内提供 `INTERNAL_TOKEN`）：

```bash
cd /opt/agent-platform
docker compose --env-file .env -f deploy/docker-compose.core.yml exec -T orchestrator \
  node --input-type=module < scripts/verify-orchestrator.mjs
```

期望 `probes` 中 db、memory、mcp、redis 全为 `ok`，`queueDriver` 为 `bullmq`。

其它手动验证脚本（不写入业务数据）：

```bash
# 执行机：确认 Headless Shell 与完整 Chrome 都能启动
cd /opt/agent-platform
docker compose --env-file .env -f deploy/docker-compose.mcp.yml exec -T mcp-server \
  node --input-type=module < scripts/verify-browser.mjs

# 核心机：确认 MCP 拒绝无令牌请求、列出工具，并用 Worker capability 打开/关闭一个公网页面
cd /opt/agent-platform
docker compose --env-file .env -f deploy/docker-compose.core.yml exec -T orchestrator \
  node --input-type=module < scripts/verify-mcp.mjs
```

### 修改配置并重启

```bash
cd /opt/agent-platform
# 编辑 .env 后（不要在聊天或日志中打印其内容）
docker compose --env-file .env -f deploy/docker-compose.core.yml up -d --no-build
# 执行机用 docker-compose.mcp.yml；网关修改 nginx 后：
nginx -t && systemctl reload nginx
```

### 管理员密码与真实模型

- 登录密码来源是核心机 `.env` 的 `ADMIN_PASSWORD`。修改后执行上面的 `up -d --no-build`
  让 orchestrator 重新创建。仓库同时保留了 `ADMIN_PASSWORD_HASH` 支持，但 Compose
  会对 `$` 做变量展开；如改用 scrypt hash，需要把 hash 中的 `$` 写成 `$$` 并先用
  `docker compose config` 验证。
- 切换真实模型：编辑核心机 `.env` 的 `MAIN_PROVIDER`、`MAIN_MODEL`、`WORKER_MODEL`
  （必须为 `provider:model`）以及对应 API Key，然后 `up -d --no-build`。没有配置过真实
  Key，因此真实模型调用仍需你配置后自行验收。

### 数据库备份与恢复

- 数据卷：`agent-platform-core_postgres-data`、`agent-platform-core_redis-data`。
- PostgreSQL 逻辑备份（尚未配置自动备份或异地备份）：

```bash
cd /opt/agent-platform
docker compose --env-file .env -f deploy/docker-compose.core.yml exec -T postgres \
  pg_dump -U postgres -d agent -Fc > /home/ubuntu/agent-$(date +%F-%H%M).dump
```

- 恢复前先停掉写服务并验证备份文件；不要直接删除生产数据卷。审批、消息、记忆和
  审计都在 PostgreSQL 中，备份应包含整个 `agent` 数据库。

### 证书

```bash
certbot certificates
certbot renew --dry-run
```

## 7. 镜像构建注意

- 两台腾讯云主机已在 `/etc/docker/daemon.json` 配置
  `https://mirror.ccs.tencentyun.com`，否则 Docker Hub 不可达。执行
  `docker info --format '{{json .RegistryConfig.Mirrors}}'` 可查看。
- `pnpm-workspace.yaml` 使用 pnpm 11 的 `allowBuilds`，同时允许 Windows 和 Linux 的
  embedded-postgres、Prisma engines、esbuild、msgpackr-extract、prisma 构建脚本。
  旧版 `onlyBuiltDependencies` 在 pnpm 11 中被忽略，会让镜像构建失败。
- 国内 npm 使用 `NPM_REGISTRY=https://registry.npmmirror.com`；依赖完整性仍由
  `pnpm-lock.yaml` 校验。Playwright 公共镜像默认
  `PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright`。
- 执行机重建若 Chromium 下载超时：`/opt/agent-platform/playwright-mirror` 已缓存三个
  压缩包（Chrome 161.0.8219.4、Headless Shell、FFmpeg 1013）。临时启动仅 Docker 网桥
  可访问的源，再重建：

```bash
cd /opt/agent-platform
sudo ufw allow from 172.17.0.0/16 to any port 18080 proto tcp
nohup python3 -m http.server 18080 --bind 172.17.0.1 \
  --directory /opt/agent-platform/playwright-mirror >/tmp/playwright-mirror.log 2>&1 &
# 临时把 .env 的 PLAYWRIGHT_DOWNLOAD_HOST 改为 http://172.17.0.1:18080
docker compose --env-file .env -f deploy/docker-compose.mcp.yml up -d --build
# 验证成功后恢复 .env 为 https://cdn.npmmirror.com/binaries/playwright
sudo ufw delete allow from 172.17.0.0/16 to any port 18080 proto tcp
pkill -f '^python3 -m http.server 18080'
```

  当前缓存的版本与 `playwright-core` 固定版本绑定；升级 Playwright 后需要重新下载对应
  版本压缩包。临时源只应在构建期间开启，构建结束必须关闭并撤销 UFW 临时规则。
- 从本机更新代码时，先同步桌面与工作区两份源码，重新跑构建/测试，再打包源码（排除
  `node_modules`、缓存、`.env`、dist、generated），上传解压到两机，再分别在对应目录
  `up -d --build`。不要把本机演示 `.env` 上传到服务器。

## 8. 2026-12-29 验收记录

- 本地 TypeScript 全量编译、Web 类型检查与 Vite 生产构建通过；真实 PostgreSQL 16 上
  **24 个测试全部通过**（此前记录为 22 个，后续新增健康探针与队列名回归测试）。
- 公网 HTTPS：`https://xpeach.top`、`https://www.xpeach.top` 均返回 200，TLS 校验通过；
  未登录 `/api/conversations` 返回 401。
- 管理员通过 Web API 登录，SSE 对话“记住我不爱早起”→“我有什么偏好？”最终回答
  召回“我不爱早起”。
- 生产 BullMQ 链路：`帮我做一份云南旅游攻略` 触发 2 个 Worker，`worker_run` 两条均为
  `succeeded`，最终 SSE 为 `done`。
- 内部健康探针：db、memory、mcp、redis 全部 `ok`；核心机到执行机 8080 健康检查 200。
- MCP：无令牌请求返回 401，列出 11 个工具；用 Worker capability 走公网调用
  `browser_open` 打开百度成功、`browser_close` 成功；未安装浏览器前后的真实 Chromium
  Headless Shell 与完整 Chrome 两种模式均启动成功。
- 验收创建的 2 个测试会话、1 条测试偏好、2 条 Worker 记录及 12 条关联审计已全部清理，
  交付数据库为空。
- 云防火墙和 `DOCKER-USER` 已按上述来源限制；“网关 → 执行机 8080”未授权测试超时。
- GitHub Actions（2026-12-30）：私有仓库 `K1otoko/agent-platform` 已初始化；`main` 推送触发的 CI/CD 运行中 verify（含 24 项测试）、deploy-exec、deploy-core、deploy-gateway 全部成功，流水线最终公网 HTTPS 检查通过。

## 9. 已知限制/后续建议

- 当前只使用 mock provider；无真实模型 API Key 的端到端验收。
- 内部服务间是 HTTP + IP 白名单，未做链路 TLS/mTLS；见第 4 节。
- 没有自动备份/监控告警；请先添加数据库定时备份和证书/磁盘监控。
- 浏览器登录脚本和持久化 profile 的有头模式未在生产执行机做扫码登录验收；当前
  `BROWSER_HEADLESS=true`，真实浏览器的无头打开已验收。`SHELL_ALLOWLIST` 为空，
  `shell_exec` 默认禁用。
- 事件总线在进程内，orchestrator 重启后未完成 SSE trace 不可重放（消息/审计已落库）。
- 执行机云防火墙既有 5432 全来源放行规则建议删除；核心机云防火墙未使用的 80/443
  放行规则也建议一并复核。
- 单管理员账号；多租户、附件、向量记忆、企业微信完整回调等仍是 v1.1 暂缓项。

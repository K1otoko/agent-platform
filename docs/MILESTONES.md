# 实施步骤与里程碑（v1.1 基线 + V1 DSH）

> 原则：每一步都有可执行的验收，未通过不进入下一步。状态会随着实现更新。
>
> **当前状态（2026-12-30）**：除 v1.1 明确暂缓的企业微信完整回调外，第 0–7 步全部完成；**Web Console 双入口改造已落地**（`/` 对话端、`/admin` Owner Console，移除对话↔管理端跳转），全量 **7 个测试文件 45/45 通过**（基线 24 + V1 14 + Web Console 7），`pnpm build` 通过（全部 package/app + Web Vite）；浏览器 E2E 本地 full 28/28、smoke 14/14 通过。生产三机已部署并验收：<https://xpeach.top>，**核心机 `MAIN_RUNTIME=dsh` + 真实 DeepSeek Key，DSH Main 已上线**。GitHub 私有仓库与 Actions 自动部署也已通过首次全链路验收，详见 [DEPLOYMENT.md](DEPLOYMENT.md) 与 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)。
> 生产已实际运行 BullMQ、Redis、PostgreSQL、真实 Chromium，并通过 MCP 完成 `browser_open`/`browser_close`；本地自动化测试仍使用 inline 队列与 FakeBrowser。
>
> **V1 DSH（2026-12-30）**：DSH Main + DSH Bot 已实现并**部署到生产**（平台工具 MCP 7 个工具、Bot 注册表/派发、DSH Bot 运行时仅 BullMQ、两个受限 profile）；本地与 Linux 核心镜像内的 fake-model 联调、38/38 测试、`pnpm build` 均通过。**首次 GitHub Actions 全链路部署成功**（执行机 MCP、核心机镜像/迁移/种子、网关均更新；核心机新镜像 3GB、MCP 镜像 Node 24.22.3）；**真实 DeepSeek Key 生产验收通过**：普通对话（usage 2860/26）、`memory_write` + 跨会话召回（验收记忆随后删除）、`dsh-researcher` 真实派发 run `wr_2g6drcewm1sbazf90i`（runtime dsh、succeeded、真实 example.com 只读浏览、usage 8933/454）、`request_approval` 工单 `ap_l9zrz65u7jkb77tivs` 创建后被拒绝未执行；验收后无残留 DSH 进程/run 目录，核心机内存约 1146/3718MiB。**高并发/长时间压测、真实 Key 失败/超时/取消边界演练与回退演练尚未完成**。详见 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md)。

## 第 0 步：修订规格与冻结决策

- [x] 逐条处理评审问题，形成 v1.1 规格
- [x] 写清审批、鉴权、Worker、记忆写入、流式 API 的决策（见 `DECISIONS.md`）
- [x] 把上面的内容拆成下面的可验收步骤

**验收**：规格中不再有“Worker/Main 均可发起审批”“Web 直接调用 `/internal/*`”“MEMORY_WRITE 文本块”等互相矛盾的设计。

## 第 1 步：工程地基（可重复构建）

- [x] 建立 pnpm workspace + TypeScript strict + ESM 工程
- [x] 锁定依赖版本，建立 `.env.example`
- [x] 建立 Prisma 7 schema、迁移、Postgres 16 本地验证环境（无 Docker 时用内嵌 PostgreSQL）
- [x] 建立共享类型、错误码、SSE 事件、工具风险矩阵、鉴权工具
- [x] 建立 Vitest 与统一构建/测试脚本

**验收**：干净目录执行 `pnpm install && pnpm build` 成功；数据库迁移可重复执行；基础单测通过。

## 第 2 步：M1 记忆骨架

- [x] `user_fact`、`user_project`、`project_history` 迁移完成
- [x] Memory Service 全部接口：facts 增删改查、projects 查询/创建/更新、history 追加
- [x] 鉴权：读需要内部 token，写只认 Main 的独立写 token
- [x] 召回：过期过滤、`pg_trgm` + 应用侧中文分词关键词、按时效/主题/优先级排序，前 8 条
- [x] 审计记录

**验收**：写入“我不爱早起”后，换会话/重新查询仍能召回；换 `userId` 查不到；`validUntil` 过期不返回；普通内部 token 无法写；单测覆盖排序和过期。

## 第 3 步：M2 Main Agent 单轮闭环

- [x] 统一消息入口、登录与 JWT、会话创建、消息落库
- [x] `/api/messages` 返回 `traceId + streamUrl`；SSE 支持重放、心跳、`error` 事件
- [x] Orchestrator 先取 facts/projects，再调 Main `/invoke`
- [x] Main 的工具循环：`memory_write`、`create_worker`、`wait_workers`、`request_approval`
- [x] 记忆写入改为真正的 tool calling（不再输出文本 `MEMORY_WRITE` 块）
- [x] 40 条 / 12k tokens 摘要滚动（摘要入库，原始消息保留）
- [x] Mock / OpenAI / Anthropic / DeepSeek provider 适配

**验收**：连续 3 轮对话，第 3 轮能引用第 1 轮已保存的偏好且不重复追问；不使用密钥时可用 mock provider 复现；摘要单测通过。

## 第 4 步：M3 Worker 拆分

- [x] `worker_run` 状态机持久化与审计
- [x] `POST /internal/workers`、查询、取消；并发上限 6、最大深度 2
- [x] inline 队列（本地/测试）与 BullMQ 队列（生产）两种驱动
- [x] Worker Runtime：单任务内有限工具循环、超时中止、输出 8k token 截断
- [x] Worker 无 Memory 凭证、不能调用高危工具、不保存对话历史
- [x] Main 一次派生 2 个 Worker 并行执行，`wait_workers` 汇总

**验收**：日志/数据库出现 2 个并发 `worker_run`，最终回答汇总两者结果；Worker 访问记忆写接口没有可用凭证，鉴权直接拒绝；第 7 个并发返回 `WORKER_LIMIT`；超时测试得到 `timeout`。

## 第 5 步：M4 审批与共享执行机

- [x] 审批表/状态机：queued、pending、approved、rejected、expired、consumed
- [x] Main 通过工具创建审批工单；公开审批接口使用用户 JWT，内部接口只用内部 token
- [x] 审批绑定 `tool + argsHash`、30 分钟过期、每用户最多 3 个活跃工单、超限排队
- [x] 用户批准后 Orchestrator 异步调度执行；MCP 通过校验接口原子消费 `approvalId`
- [x] MCP Server 全部工具：browser_open/snapshot/click/fill/submit/scroll、file_read/write/delete、shell_exec
- [x] URL 校验、工作目录 realpath 限制、shell 命令名白名单且不经过 shell
- [x] 工具风险矩阵：读类低风险、沙箱 file_write 中风险、外部副作用写和 shell 为高风险
- [x] Playwright 共享 profile + 每 Worker 页面隔离 + 并发上限
- [x] 人工扫码/验证码登录引导脚本

**验收**：`browser_submit`/`shell_exec` 无有效 `approvalId` 被拒；带通过工单执行一次成功，再次使用同一工单被拒；路径逃逸、shell 注入尝试被拒；审批过期与排队测试通过。

## 第 6 步：M5 Web 面板、审计与部署

- [x] Web：登录、会话列表、聊天（SSE）、审批弹窗/审批页、记忆管理页
- [x] 审计：LLM、Worker、MCP、审批全链路同一 `traceId` 可查
- [x] 敏感参数脱敏，审计只追加
- [ ] 企业微信适配器（可关闭，默认 off）—— v1.1 已明确暂缓，仅保留 channel/配置预留
- [x] Dockerfile、主控 compose（按 postgres/redis → migrate → 服务 → web 顺序）、执行机 compose
- [x] 运维文档：启动、备份、浏览器登录、故障排查

**验收**：Web 可完成对话、批准/拒绝、记忆增删改查；一条回答可通过 `/api/audit/:traceId` 还原 LLM → Worker → MCP → 审批链路；生产配置可启动。

## 第 7 步：总验收与交付

- [x] 全量构建、类型检查、测试通过
- [x] 无外部密钥的 mock 端到端冒烟
- [x] 检查原始桌面文档未被改动
- [x] 汇总完成项、验证证据、未验证项和剩余风险

**验收**：发布检查清单逐项通过，交付可运行的工程、修订版规格、环境变量样例和操作说明。

## 生产部署状态（2026-12-29）

- [x] 三台服务器重装并完成 SSH 仅密钥、Docker/Compose、swap、日志轮转、基础 UFW
- [x] `agent-core`：PostgreSQL、Redis、迁移、Memory、Main、Orchestrator、Worker 全部启动，DB/Redis 不发布 host 端口
- [x] `agent-exec`：MCP + Chromium 镜像，8080 仅核心机来源，真实 Chromium 启动成功
- [x] `agent-gateway`：host nginx、静态 Web、域名 `@`/`www` 指向网关、Let's Encrypt HTTPS 自动续期
- [x] 云防火墙与 `DOCKER-USER` 双重来源白名单；未授权来源访问 8080 已验证超时
- [x] 公网 HTTPS 登录、Mock 偏好记忆召回（SSE done）、BullMQ 双 Worker 汇总（2 条 succeeded）
- [x] Orchestrator 内部探针 db/memory/mcp/redis 全 ok；MCP 鉴权、工具列表、真实百度页面打开/关闭
- [x] 验收测试会话/偏好/Worker 记录/审计已清理，交付数据库为空
- [x] GitHub 私有仓库 <https://github.com/K1otoko/agent-platform>：初始化、GitHub Actions CI/CD、Secret `DEPLOY_SSH_PRIVATE_KEY`
- [x] GitHub Actions 运行 #2 全绿：verify → deploy-exec → deploy-core → deploy-gateway；公网 HTTPS 200
- [x] 真实模型 API Key 配置与端到端验收（2026-12-30 V1 已完成，见下方 V1 节）
- [ ] 数据库自动备份/监控告警、内部链路 TLS 或私有网络
- [ ] 复核并清理执行机原有 TCP 5432 全来源放行、核心机未使用的 80/443 云规则

## V1 DSH Main + Bot 编队（2026-12-30，已部署并完成真实 Key 验收）

> 目标与设计见 [DSH-BOT-PLATFORM-DESIGN.md](DSH-BOT-PLATFORM-DESIGN.md)，实施/启用/回退见 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md)。以下只勾选已实际完成并验证的事项；未验证项保持未勾选。

- [x] 文档与决策：新增 `docs/BOT-PLATFORM-V1.md`，更新设计实施状态、决策、规格 §13、部署手册与 README/AGENTS
- [x] Bot 注册表：`bot_definition` 表、`worker_run.bot_id/runtime/artifacts` 迁移（`20261230000000_bot_registry`）与种子 Bot `dsh-researcher`（DSH）、`api-fast`（API/mock）
- [x] DSH Main：`MAIN_RUNTIME=dsh`、stock `sdk` profile + `main-restricted.yml`、7 个平台工具 MCP（`/mcp/main`）、绑定活跃 trace 的 main-tools 能力令牌、每轮独立 DSH 子进程
- [x] Bot API：JWT 可 `GET/POST/PATCH /api/bots*`（DTO 不返回 `systemPrompt`/完整 `runtimeConfig`）；内部 `GET /internal/bots`、`POST /internal/bots/dispatch`（`INTERNAL_TOKEN`）
- [x] 派发校验：Bot 存在/启用、runtime ∈ `dsh|api`、`allowedTools` 仅 worker 可调用低风险工具、`memoryPolicy=none`/`approvalPolicy=platform-gated`、`limits.maxConcurrent/timeoutMs`；inline 模式拒绝 `dsh` 派发（`VALIDATION_FAILED`）
- [x] DSH Bot 运行时：worker 按 `worker_run.runtime` 路由；每次 run 独立 DSH 子进程 + `DSH_BOT_RUNS_DIR/<runId>/{home,work}`；仅执行 MCP 的 run 级 worker 令牌；超时/取消 `harness.close()` 并清理 run 目录；输出 `{text, artifacts:[], truncated, usage}` 与审计
- [x] 受限 profile：Main/Bot 均禁用 DSH 原生工具与 telemetry、`approval: never`、只读沙箱；DSH 子进程环境 allowlist（不传 DB/Redis/平台 token）
- [x] 本地 fake-model 端到端（DSH Main）通过：`pnpm build && pnpm dsh:e2e`（真实 DSH Main + 真实 `/mcp/main`；模型仅见 7 个平台工具；memory/bots/approval 调用与 SSE `status/approval/delta/done`；输出 `E2E_PASS`）
- [x] 本地 fake-model 端到端（DSH Bot）通过：`pnpm build` 后 `DSH_E2E_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/agent_test pnpm dsh:bot-e2e`（`scripts/dsh-e2e/bot-run.mjs`；仅回环测试库；真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 本地 `mcp-server` 执行 MCP + 假模型；模型恰见 `mcp__execution__file_read`/`file_write`；工具调用成功；成功输出 `{text, artifacts: [], truncated:false, usage}`；在途超时 → `timeout`/`WORKER_TIMEOUT`；DB 取消 → `cancelled`；per-run 目录清理；输出 `E2E_PASS`）
- [x] 执行 MCP 最小可见：`mcp-server` `tools/list` 对 worker 能力令牌按 `allowedTools` 过滤（executor 上下文仍见全部工具）
- [x] 并发/可靠性加固：Bot/Worker 并发准入按 Bot/用户进程内串行（`KeyedMutex`，并行派发不超 `maxConcurrent`）；orchestrator 每 30s 回收超时 `running`/积压 `pending` 孤儿 run 为 `timeout`/`WORKER_TIMEOUT` 并写审计；Bot 配置变更写 `bot.create`/`bot.update` 审计；DSH Main prompt 转义平台分隔标签；`/invoke` 重复活跃 trace 返回 409；对应并发/回收/prompt 测试已覆盖
- [x] 本地测试：新增 14 个用例（`tests/bots.test.ts` 13 + `tests/unit.test.ts` 1）（Bot 注册表/鉴权/校验、派发、inline 拒绝等）；全量 6 个测试文件 **38/38 通过（基线 24 + 新增 14）**；`pnpm build` 通过（全部 package/app + Web Vite）
- [x] 真实 DeepSeek API Key 推理验收：DSH Main 普通对话与 usage（2860/26）；记忆写入 + 跨会话召回（验收记忆已删除）
- [x] 真实执行机（`agent-exec`）DSH Bot 只读浏览器调研（执行 MCP 读取 example.com）与真实 BullMQ 队列全链路：run `wr_2g6drcewm1sbazf90i` succeeded（usage 8933/454，审计含 `dsh.turn`）；Main 经 `wait_bots` 汇总
- [x] 审批闸门真实验收：`request_approval` 工单 `ap_l9zrz65u7jkb77tivs` 创建 pending 后由验收脚本以管理员账号拒绝，`execution_result` 为空、未执行
- [x] Linux/Docker 核心镜像构建（agent-core，npmmirror，约 3GB，Node 24.22.3）与镜像内 fake-model 联调（DSH Main 用 `--network none`、DSH Bot 用临时回环 PostgreSQL；均通过）
- [x] 首次 GitHub Actions 全链路（verify → deploy-exec → deploy-core → deploy-gateway）与 MCP/Web 镜像重建成功；生产三机健康、网关更新
- [x] 生产显式启用 `MAIN_RUNTIME=dsh`；验收后进程/run 目录清理与内存观察（主服务各 <130MiB，主机 1146/3718MiB）
- [ ] 高并发/长时间稳定性与内存压测、同一 DSH home 多 turn 并发、真实 Key 下失败/超时/取消边界演练
- [ ] 回退演练（`MAIN_RUNTIME` 改回 `api` 并重建 main-agent）尚未实际执行
- [ ] Codex / Claude Code Bot Runtime 接入（V2）
- [ ] 审批结果自动回灌 Main / `get_pending_approvals`、DSH Session 恢复、独立 agent-runtime 沙箱容器（后续加固）
- [x] Web Bot 管理界面：已随 Web Console 双入口改造落地（`/admin` Owner Console，见下节与 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)）

## Web Console 双入口改造（2026-12-30）

> 目标与用户要求：对话端和管理端不需要互相跳转；按既定 UI 设计完成改造，进行端到端测试后合并 `main` 发布。详细页面、接口、质量修复与已知边界见 [WEB-CONSOLE-UI.md](WEB-CONSOLE-UI.md)。

- [x] 双入口：`/` 对话端、`/admin` Owner Console；共用登录会话/主题；网关 `/admin` SPA fallback 无需改动
- [x] 移除全部对话↔管理端链接/按钮/跳转与跨端草稿；管理端来源会话只显示文本；对话侧栏移除管理入口；审批卡在对话内直接处理
- [x] 对话端接入真实数据：会话列表/SSE 流式回复/内嵌审批卡与二次确认/拒绝/本轮上下文 Sheet（真实 Trace、Token 用量、审批、审计事件）/命令面板/移动抽屉/深浅色
- [x] Owner Console 真实数据：概览（统计/健康/最近活动/Bot 编队）、审批（列表/详情/确认/拒绝）、记忆（搜索/筛选/详情/新建/编辑/删除/项目状态）、审计（筛选/搜索/详情/同 Trace/复制/导出）、Bot 编队（启停/编辑/校验/创建）、只读策略与运行时
- [x] 后端补充：`GET /api/admin/overview`、`GET /api/admin/bots`、`GET /api/audit?limit&traceId&actor&action`；`AdminService`、`BotService.listAll()`；现有 `/api/bots` 与 `/internal/bots` 仅 enabled 语义不变
- [x] 测试：新增 `tests/admin-api.test.ts` 7 个用例（权限/概览真实统计与健康降级/停用 Bot 管理列表/审计筛选校验）；全量 **45/45** 通过
- [x] 静态审查修复：IME 组合键误触、失败审计误显示成功、快捷键抢占输入框、切页滚动、审批弹窗状态、加载错误态、长文本溢出、侧栏换行、死跨端样式/文案、危险确认默认聚焦取消、深色对比度、平板表格与移动端提示/抽屉可聚焦
- [x] 构建：`pnpm build` 通过（全部 package/app + Web Vite；CSS 105.43 KB、JS 383.13 KB）
- [x] 浏览器 E2E：新增 `scripts/web-e2e/` 与 `pnpm e2e:web`；本地隔离栈 `full` **28/28**、`smoke` **14/14** 通过（20 张桌面截图 + 10 张移动端截图 + 审计导出）
- [x] 生产发布与只读 smoke 验收：`15f914c` 已合并 `main` 并推送；执行机 MCP、核心机镜像/容器、网关新资源依次上线（2026-12-30 03:35→03:43 +08）；生产只读 smoke **14/14** 通过，概览显示 DSH Main 在线、Memory/Redis/MCP/PostgreSQL 正常、Queue `bullmq`、Bot 2/2 在线（详见 [DEPLOYMENT.md](DEPLOYMENT.md) §11）
- [ ] 将浏览器 E2E 纳入 CI（当前为可选本地/发布验证，需浏览器与一次性数据库）
- [ ] 清理未使用的 Arco 依赖（保留在 `package.json`，未进入构建产物）

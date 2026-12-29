# 实施步骤与里程碑（v1.1）

> 原则：每一步都有可执行的验收，未通过不进入下一步。状态会随着实现更新。
>
> **当前状态（2026-12-30）**：除 v1.1 明确暂缓的企业微信完整回调外，第 0–7 步全部完成；24 个测试在真实 PostgreSQL 16 上通过，Web 类型检查与 Vite 生产构建通过。生产三机已部署并验收：<https://xpeach.top>（当前 mock provider）。GitHub 私有仓库与 Actions 自动部署也已通过端到端验收，详见 [DEPLOYMENT.md](DEPLOYMENT.md)。
> 生产已实际运行 BullMQ、Redis、PostgreSQL、真实 Chromium，并通过 MCP 完成 `browser_open`/`browser_close`；本地自动化测试仍使用 inline 队列与 FakeBrowser。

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
- [ ] 真实模型 API Key 配置与端到端验收（当前仅 mock）
- [ ] 数据库自动备份/监控告警、内部链路 TLS 或私有网络
- [ ] 复核并清理执行机原有 TCP 5432 全来源放行、核心机未使用的 80/443 云规则

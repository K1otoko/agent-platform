# 评审问题处置与架构决策

> 对应上一轮评审。原始文档保留在桌面，本目录为 v1.1 修订后的实施基线。

| # | 原问题 | 修订决策 |
|---|---|---|
| 1 | Web/微信用户调用 `/internal/approvals/:id/decide` | 拆成公开 `/api/approvals/:id/decide`（JWT，校验 userId）和内部 `/internal/approvals/:id/decide`（内部 token，仅测试/管理）；`/internal/*` 不暴露给浏览器 |
| 2 | 审批等待阻塞、Worker 超时冲突 | Main 不阻塞等待审批。`request_approval` 只创建工单并返回 approvalId；用户批准后由 Orchestrator 调度执行并保存结果，Worker 不执行高危工具 |
| 3 | 审批凭证可重放、未绑定参数 | 工单保存 `tool` + 规范化参数的 SHA-256；MCP 执行前调用 `/internal/approvals/:id/verify`，Orchestrator 在单条条件更新中原子置为 `consumed`；已消费、已过期、参数不匹配全部拒绝 |
| 4 | 按工具名分风险可绕过 | 读类：browser_open/snapshot/scroll、file_read；沙箱内 file_write 为中风险，须在 allowedTools；外部副作用（browser_click/fill/submit、shell_exec、file_delete）全部为高风险，只能走审批执行通道，Worker 能力令牌无法调用 |
| 5 | 共享浏览器/文件无边界 | 浏览器按任务 token 的 subject 隔离 Page；文件工具 realpath 后必须仍在 WORK_DIR；URL 仅 http/https 且默认拒绝私网；shell 不经过 shell，命令名白名单，审批绑定精确参数；审计参数脱敏 |
| 6 | `X-Actor: main` 伪鉴权 | 分离凭证：INTERNAL_TOKEN（服务间）、MEMORY_WRITE_TOKEN（仅 Main 与 Memory Service）、APPROVAL_VERIFY_TOKEN（仅 Orchestrator 与 MCP）、JWT_SECRET（用户）、MCP_CAPABILITY_SECRET（Worker 能力令牌/执行令牌签名） |
| 7 | 单轮 Worker 却可调用工具 | 一个 Worker 任务内允许有限次“模型 ↔ 工具”往返，默认最多 4 轮，由 `WORKER_MAX_TOOL_ROUNDS` 控制；任务结束后上下文与页面全部销毁 |
| 8 | Worker 进程无归属、无进程 | 补齐 `apps/worker`；`worker_run` 增加 userId/conversationId/depth 等；BullMQ 用于生产，inline 驱动用于无 Redis 本地开发与测试 |
| 9 | Worker 嵌套语义不清 | v1 只允许 Main 创建 Worker，Worker 不能自派生；parentRunId 仅保留给 Main 做受控分组，最大深度 2（根为 1），超过返回校验错误 |
| 10 | 记忆写入用文本 MEMORY_WRITE 块 | 改为 Main 工具调用 `memory_write`；支持带 id 的更正/删除；Zod 校验；Web 记忆管理页的写操作经 Main 代理，Memory Service 只认持有写 token 的 Main |
| 11 | 流式 API 双契约、无重放/错误事件 | 统一：`POST /api/messages` 异步创建一轮并返回 `{traceId, streamUrl}`；`GET /api/stream/:traceId` 按 `Last-Event-ID` 重放；事件为 delta/status/approval/error/done；增加心跳 |
| 12 | 公开 API 缺失 | 补齐登录、会话列表/详情/消息、审批列表/决定、记忆管理、审计查询；附件接口在 v1.1 仅预留字段，不提供上传 |
| 13 | Memory 接口数量/字段不一致 | 采用 8 个方法；`PATCH /projects/:id`；状态用 `user_project.status` 列；历史用 `project_history` 表，不再在 payload 中重复保存 |
| 14 | 中文召回未定义分词 | Node 侧用 `Intl.Segmenter('zh', word)` 提取关键词（无额外 PG 扩展），结合 `pg_trgm` similarity 与 ILIKE 关键词 OR；Migration 创建 pg_trgm 和 GIN 索引 |
| 15 | 里程碑顺序矛盾 | 明确拆为 8 步（见 MILESTONES.md）；M2 验收先走 API/无界面冒烟，Web 在 M5；审批后端归 M4；M4 前置一个最小审批执行器 |
| 16 | 部署顺序 | postgres/redis 就绪 → migrate → memory/main/orchestrator/worker → web；增加健康检查与内存限制建议 |
| 17 | DSH/CLI 集成不明 | v1 明确：Main/Worker 使用 API provider（含 mock），不启用 CLI Worker；DSH 暂不作为 provider。CLI Worker 在专用无凭证容器方案落地前不开放，避免绕过 P1/P3/P4 |
| 18 | 版本过时/不可复现 | 锁定实际验证版本：TypeScript 5.9.3、Prisma 7.10.1、Zod 4.6.7、AI SDK 6.0.355（配套 provider 3.0.x/2.0.x）、Express 5.3、Vitest 5.1、Playwright 1.66；Node 要求 >=22.12，本机验证用 24.22.3 |
| 19 | 骨架文件缺失 | 本工程补齐 schema、迁移、SQL 索引、compose、Dockerfile、.env.example 与测试 |
| 20 | 浏览器人工登录/验证码 | 提供 `mcp-server/scripts/login.ts` 人工登录引导（有头浏览器 + 持久 profile），并写入运维手册；不在无人值守流程中绕过验证码 |

> 第 17 条是 v1.1 基线的历史决策；V1 DSH 扩展已按下方第 21–32 条接入 DSH（仅 DSH/API，Codex/Claude Code 仍后置），第 17 条中“DSH 暂不作为 provider / 不开放 DSH Worker”的表述在 V1 范围内被取代。第 18 条的 Node 要求由 V1 提升为 `>=24.22.3`（DSH engine `^24.22.3 || >=26.13.1`）。

## 仍在 v1.1 范围内有意简化的部分

- 附件只有消息字段与类型，不实现文件上传存储。
- 企业微信仅保留适配器骨架与开关，不实现加密回调全流程（需要真实企业微信凭据才能验收）。
- 向量检索、多租户、智能模型路由、Worker 消息总线仍然不做。
- 真实外部网站登录与浏览器动作依赖执行机的 profile 与网络，自动化测试用可注入浏览器驱动 + 无浏览器环境单测覆盖核心审批逻辑；真实 Playwright 冒烟按本机是否可用单独报告。

## V1 决策：DSH Main + DSH Bot 编队（2026-12-30）

> 设计依据见 [DSH-BOT-PLATFORM-DESIGN.md](DSH-BOT-PLATFORM-DESIGN.md)，实施与运维见 [BOT-PLATFORM-V1.md](BOT-PLATFORM-V1.md)。以下决策在保持 P1–P4 不变的前提下扩展 Agent 层。

| # | 决策 | 理由与边界 |
|---|---|---|
| 21 | **V1 只先接入 DSH**：Bot runtime 支持 `dsh` 与保留 `api`；Codex/Claude Code 仅在 schema 登记，创建/更新/派发时拒绝；模型只支持 `deepseek-official` | 先把 Main + DSH Bot 主链路跑通并验证权限边界；Codex/Claude Code 的隔离仓库/CLI 凭据/沙箱留待 V2（设计 Phase 2） |
| 22 | **每个 Bot 可独立配置 runtime/模型**：`bot_definition.runtime` + `runtime_config`（`provider`/`model`/`maxTokens`）+ `limits.timeoutMs/maxConcurrent`；复用 `worker_run` 并新增 `bot_id/runtime/artifacts`，不另建 `bot_run` 表；`api` runtime 保留为回退 | 不修改 Main 代码即可新增/调整 Bot；旧 Worker 与 `api-fast` 继续可用；`runtimeConfig` 会做类型校验，DSH Bot 运行时会再次校验 provider |
| 23 | **所有 Bot 结果经 Main 汇总**：Bot 无平台 MCP、无 `memory_*`/审批/调度工具、无平台内部令牌；Bot 之间不通信；只有 Main 经 `/internal/bots`、`/internal/bots/dispatch` 派发并经 `wait_bots` 收集 | 坚持 P1/P3/P4；Bot 只能拿 run 级执行 MCP worker 能力令牌（仅 `allowedTools`）；执行 MCP 的 `tools/list` 也按该 `allowedTools` 过滤（executor 上下文仍见全部工具） |
| 24 | **Main 平台工具走独立 MCP 端点 + 能力令牌**：`POST /mcp/main` 由 main-agent 宿主提供（不新增独立 MCP 服务），暴露 7 个工具；令牌为 `kind=main-tools`，绑定 `userId/conversationId/traceId`，TTL 3600s，且仅在该 trace 处于活跃 turn 时可用；`GET/DELETE` 返回 405 | 沿用设计的“平台工具 MCP”而非把业务写进 DSH 插件；避免长期共享凭据；Bot 仅能访问执行 MCP |
| 25 | **DSH Main 每轮新进程、新会话，不恢复 DSH Session**（与设计 §7.3 的会话复用不同）：上下文由平台 prompt 携带 facts/projects/摘要/近期消息；DSH session store 不作为长期记忆/历史来源；取消/超时用 `harness.close()` | 当前 DSH SDK 无按会话取消 RPC；先以最简单方式确保正确性与取消边界；DSH session 日志累积在 `dsh-main-data`，需运维清理；会话恢复/映射后续评估 |
| 26 | **DSH 原生工具与遥测默认全禁用（fail-closed）**：两个受限 patch 在 stock `sdk` profile 上每次启动叠加；Main 仅平台 MCP、Bot 仅执行 MCP；`approval: never`、只读沙箱；DSH 子进程环境 allowlist；**绝不使用/暴露 DSH 桌面登录态**，headless 只用 `DEEPSEEK_API_KEY` | 不能把 DSH 的宽工具或桌面凭据带进平台权限模型；原生 subagent 会继承 MCP 工具，仍不作为 Bot；profile 禁用项不得放宽 |
| 27 | **DSH Bot 只通过 BullMQ 执行**：`QUEUE_DRIVER=inline` 时拒绝 `dsh` 派发（`VALIDATION_FAILED`）；worker 生产并发默认 1；每次 run 独立 DSH 子进程 + 隔离 `DSH_HOME`/工作目录（`DSH_BOT_RUNS_DIR`），结束后清理；`MAIN_RUNTIME` 默认 `api` | DSH run 较重、需要取消/超时边界与隔离目录；inline（本地/测试）不应在 Orchestrator 内拉起重型子进程；避免误切换旧链路 |
| 28 | **生产采用显式 opt-in**：不自动切换；必须配置真实 `DEEPSEEK_API_KEY`、显式设 `MAIN_RUNTIME=dsh` 并完成验收；回退只需改回 `api` 并重建 main-agent；**2026-12-30 已按此流程显式启用并完成真实 Key 验收**（见 #32）；fake-model 联调通过≠真实推理验收 | 控制变更风险；2026-12-30 需求方已在核心机配置真实 Key 并授权启用；保留随时回退路径（回退演练尚未执行） |
| 29 | **资源与镜像**：CI verify 与全部 Dockerfile 统一 Node 24.22.3；main-agent/worker `mem_limit` 1g；4C4G 主机上先保持 worker 并发 1、Bot `maxConcurrent=1`；DSH 包锁定 `0.4.0-rc.2`；V1 不新增独立 `agent-runtime` 容器，DSH Main/Bot 分别作为 main-agent/worker 的子进程，更强隔离留待后续加固；lockfile 移除 npmmirror 缺失的 `@embedded-postgres/darwin-*` 可选条目 | DSH 需要 Node 24.22.3 与额外内存；独立沙箱容器尚未落地，不能宣称达到 Muse/Grok 级隔离；实测后再调并发/内存。核心镜像已在 agent-core 用 npmmirror 构建（约 3GB）；首次 Actions 已于 2026-12-30 全链路成功（执行机 MCP Node 24.22.3、核心镜像 3GB、网关更新），验收后核心机内存约 1146/3718MiB |
| 30 | **测试与范围**：保留原有 24 个用例，新增 14 个用例（`tests/bots.test.ts` 13 + `tests/unit.test.ts` 1）（V1 当时 6 个测试文件，**38/38 通过：基线 24 + 新增 14**；Web Console 改造后为 7 个文件 **45/45**，见 #33；`pnpm build` 通过）；`pnpm dsh:e2e`（Main）与 `pnpm dsh:bot-e2e`（Bot，需回环测试库；真实 `DshBotRuntime` + 本地 `mcp-server` 执行 MCP + 假模型，覆盖最小工具可见、成功/超时/取消与清理）为可选 fake-model 端到端联调，均已通过；不调用真实推理、不属于 `pnpm test`，Bot 脚本也不经过 BullMQ/真实执行机。V1 初始不含 Web Bot 管理 UI（后由 #33 补齐）；`skillRefs`/`outputSchema`/`environmentProfile` 仅存储不强制；`systemPrompt` 只作为不可信配置数据进任务 prompt；不做审批结果自动回灌、Bot-to-Bot、多用户 | 先用 API + 种子 Bot 验证编排；本地与 Linux 核心镜像内的验证覆盖协议/权限/取消边界；真实模型/真实执行机/BullMQ 已于 2026-12-30 生产验收（#32）；高并发/长时间压测、失败/超时/取消边界与回退演练尚未完成；避免把未实现能力写成已实现 |
| 31 | **并发准入、孤儿回收与提示词边界加固**：`WorkerService`/`BotService` 的并发计数与创建在单 orchestrator 进程内按用户/Bot 串行（`KeyedMutex`）；orchestrator 每 30s 回收超时的 `running`（run timeout + 60s 宽限）与积压 `pending`（≥max(timeout, 30min)）为 `timeout`/`WORKER_TIMEOUT` 并写审计；主提示词转义平台数据分隔标签；`/invoke` 缺 trace 时生成随机 trace、活跃 trace 重复返回 409，`activeTurns` 按对象身份清理；Bot 创建/更新写 `bot.create`/`bot.update` 审计；Bot 归属校验缺 userId 时拒绝 | 修复并行 `dispatch_bot` 绕过 `maxConcurrent`、worker 崩溃后永久占用 Bot 额度、DSH Main prompt 标签逃逸、trace 复用串轮与配置变更无审计的问题；串行化仅覆盖单进程，横向扩容前需数据库锁/队列；reaper 为兜底，正常超时仍由 runtime 记录；`/invoke` 重复活跃 trace 返回 `CONFLICT` |
| 32 | **生产部署与真实验收（2026-12-30）**：`main` `9ec3e28` 首次 GitHub Actions 全链路成功（执行机 MCP、核心机镜像/迁移/种子、网关均更新）；核心机 `.env` 显式 `MAIN_RUNTIME=dsh` + 真实 `DEEPSEEK_API_KEY`；真实 Key 验收通过：普通对话（usage 2860/26）、`memory_write` + 跨会话召回（验收记忆随后删除，剩余 0）、`dsh-researcher` run `wr_2g6drcewm1sbazf90i`（runtime dsh、succeeded、真实 example.com 只读浏览、usage 8933/454、审计含 `dsh.turn`）、`request_approval` 工单 `ap_l9zrz65u7jkb77tivs`（shell.exec）创建后由验收脚本以管理员账号拒绝（`execution_result` 为空、未执行）；验收后无残留 DSH 进程、worker run 目录 0、main-agent 错误日志 0、主服务内存 <130MiB（主机 1146/3718MiB）；验收对话 `V1验收-*` 与已拒绝工单/审计保留作证据 | 完成 V1 上线与真实验收闭环，同时验证了受限 profile、平台工具 MCP、Bot 执行 MCP/BullMQ、审批闸门与清理；高并发/长时间压测、真实 Key 失败/超时/取消边界、回退演练尚未完成，不应视为全面稳定性验收 |
| 33 | **Web Console 双入口改造（2026-12-30）**：`/` 对话端与 `/admin` Owner Console 成为两个独立入口，按 pathname 路由、共享登录/主题/设计语言；**不提供任何对话↔管理端链接、按钮、跳转或跨端草稿**。对话端保留真实 SSE 与内嵌审批卡/本轮上下文；管理端以真实 API 展示概览/审批/记忆/审计/Bot 编队/只读运行时。补充 `GET /api/admin/overview`、`GET /api/admin/bots`、`GET /api/audit`；Bot 公共列表仍只返回 enabled。新增浏览器 E2E（`pnpm e2e:web`：smoke 只读、full 仅回环一次性栈）；本地 full 28/28、smoke 14/14；全量测试 45/45（新增 `tests/admin-api.test.ts` 7）。Orchestrator 生产 compose 默认 `TZ=Asia/Shanghai` 对齐“今日”统计 | 按用户要求移除跨端跳转并完成真实数据与视觉改造；审批/记忆/Bot 的权限与一次性执行边界不变；来源会话仅文本展示；保留 Arco 依赖暂不清理以避免 lockfile 变动；管理端 API 目前依赖单管理员登录假设，开放多用户前需补 owner 角色；浏览器 E2E 暂未纳入 CI；**已合并 `main`（`15f914c`）并部署，2026-12-30 03:43 新资源上线，生产只读 smoke 14/14 通过（DSH Main 在线、Memory/Redis/MCP/PG 正常、Queue `bullmq`）** |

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

## 仍在 v1.1 范围内有意简化的部分

- 附件只有消息字段与类型，不实现文件上传存储。
- 企业微信仅保留适配器骨架与开关，不实现加密回调全流程（需要真实企业微信凭据才能验收）。
- 向量检索、多租户、智能模型路由、Worker 消息总线仍然不做。
- 真实外部网站登录与浏览器动作依赖执行机的 profile 与网络，自动化测试用可注入浏览器驱动 + 无浏览器环境单测覆盖核心审批逻辑；真实 Playwright 冒烟按本机是否可用单独报告。

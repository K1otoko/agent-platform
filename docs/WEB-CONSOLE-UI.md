# Web Console UI — 双入口改造（2026-12-30）

> 状态：已实现并通过浏览器 E2E；**已合并 `main`（`15f914c`）并于 2026-12-30 03:43 部署到生产 <https://xpeach.top>**；生产只读 smoke 14/14 通过。
> 本文档记录界面结构、后端补充接口、验收方式与已知边界。硬约束（P1–P4、凭证分离、DSH 受限 profile、Bot 无平台权限）未改变。

## 1. 目标与结果

用户要求：**对话与管理端不需要彼此跳转**；按既定 UI 设计完成改造，经端到端测试后合并 `main` 发布。

结果：

- **两个独立入口**：`/` 是对话端，`/admin` 是 Owner Console 管理后台。两者共用登录会话、主题偏好与同一套设计语言，但不互相提供链接、按钮或页面跳转。
- **移除全部跨端跳转**：对话侧栏的“管理后台”入口、审批/记忆/上下文里的“去审批/在对话中更正/查看来源对话/打开对话”等链接与按钮、管理端的“返回对话”入口、强制 ?view= 深链，以及对应的跨端草稿/预填机制均已删除。
- **真实数据**：管理端全部页面改为调用真实 API，无原型假数据；对话端沿用真实会话、SSE、审批卡与记忆写入链路。
- **UI 重做**：采用 Porcelain / 苹果式克制语言——对话端更沉浸，管理端“Porcelain Console”更密、更扁平；保留深色主题、移动端抽屉、磨砂玻璃、Orb、spring 动效与 reduced-motion 支持。
- **审批边界不变**：高风险动作仍由申请 → 对话内嵌审批卡或管理端审批页确认 → Orchestrator 校验并原子消费执行。`request_approval` 只创建工单；Bot 仍无审批权。
- **来源会话仅作文本展示**：管理端审批详情显示来源会话标题，但不是链接，不提供跨端定位。

## 2. 路由与共享会话

| 路径 | 界面 | 登录后标题 | 说明 |
|---|---|---|---|
| `/` | 对话端（Chat） | 第二自我 — 对话 | 会话、流式消息、内嵌审批卡、本轮上下文 |
| `/admin` | Owner Console | 第二自我 Console — 管理后台 | 概览、审批、记忆、审计、Bot 编队、策略与运行时 |

- 登录页按路径呈现不同入口：`/` 为“回到你的第二自我”，`/admin` 为“登录管理后台（Owner Console）”；同一账号、同一 JWT。
- 会话 token 仍保存在浏览器 `localStorage`（`agent-platform-token` / `agent-platform-user`）；任一入口退出登录或收到 401 后，两端共享的本地会话都会清除。
- 主题保存在 `agent-platform-theme`，两个入口均可切换深浅色并跨刷新保留。
- `/admin` 的页面切换使用 hash（`#overview`、`#approvals`、`#memory`、`#audit`、`#bots`、`#settings`），刷新可恢复当前页；这只是管理端内部导航，不跨端。
- 网关 nginx 的 `location / { try_files $uri $uri/ /index.html; }` 已支持 `/admin` SPA fallback，无需修改生产网关配置。
- 不使用浏览器 history 跳转到另一入口；两条路径之间没有任何 `<a href>`、`window.location` 或按钮跳转（E2E 在每个页面逐项断言）。

## 3. 界面与文件

样式来自设计稿 V2，落在：

- `apps/web/src/styles/base.css`：共享设计令牌与控件（瓷白/玻璃、深色、响应式基础）
- `apps/web/src/styles/chat.css`：对话端布局与动效
- `apps/web/src/styles/admin.css`：Owner Console 布局与动效
- `apps/web/src/styles/app.css`：登录、真实数据表单/弹窗/空态/错误态、可访问性与真实数据补充

新增/重写的前端模块：

- `apps/web/src/App.tsx`：按 pathname 选择对话或管理端、共享登录/主题/会话、401 清会话
- `apps/web/src/api.ts`：补全管理端与审批接口；401（非登录请求）派发 `agent-platform:unauthorized`
- `apps/web/src/ui/`：`LoginScreen`、`Overlay`（Modal/Sheet，含焦点陷阱、Esc/遮罩关闭、焦点恢复、IME 保护）、`Toast`、`CommandPalette`、`controls`（Switch/Segmented/ConfirmDialog/空态/错误态）、`icons`
- `apps/web/src/chat/ChatSurface.tsx`：真实对话端
- `apps/web/src/admin/`：`AdminSurface`、`OverviewPage`、`ApprovalsPage`、`MemoryPage`、`AuditPage`、`BotsPage`、`SettingsPage`、`shared`
- `apps/web/src/lib/`：格式化、审计状态判定、剪贴板
- `apps/web/src/assets/icons.svg`：图标 sprite
- `apps/web/src/main.tsx`：TanStack Query + ToastProvider + App；不再导入 Arco CSS（`@arco-design/web-react` 依赖暂时保留但未使用，避免 lockfile 变动）

### 对话端（`/`）

- 欢迎页、最近会话列表、新对话、搜索/命令面板（`Ctrl/⌘ K`；`Ctrl/⌘ N` 新对话）、会话切换。
- 真实 SSE 流式回复、状态提示、自动滚动、智能输入框（Enter 发送 / Shift+Enter 换行，输入法组合期间不发送）。
- **内嵌审批卡**：`request_approval` 事件触发后在同一对话出现；批准前必须经过二次确认弹窗（默认聚焦“取消”，Tab 焦点陷阱，Esc/遮罩/取消均不改变工单）；拒绝立即生效；已处理卡片显示状态、决定人、时间与“未执行/执行失败/执行结果”。
- **本轮上下文 Sheet**：真实 Trace ID、Token 用量、本轮审批摘要与同一 Trace 的审计事件；复制 Trace；无记忆明细（后端未暴露召回明细，保留真实数据而非原型假数据）。
- 侧栏仅包含对话、搜索、外观与账号；无管理后台入口、无“审批中心”入口、无跨端草稿。
- 移动端（≤980px）侧栏为抽屉，关闭时不可聚焦；390px 下无横向溢出。

### Owner Console（`/admin`）

- **概览**：今日/累计统计、待确认工单、系统状态（Main Agent、Memory Service、Redis、执行机 MCP、PostgreSQL）、最近活动、Bot 编队；待处理工单的“查看工单”只跳转到管理端内部审批页并选中该工单。
- **审批**：待处理/最近处理列表、工单详情（动作、工具、参数、来源会话文本、Trace、有效期/决定时间）、批准二次确认、拒绝、刷新；不提供到对话端或来源会话的链接。批准执行仍走原 Orchestrator 状态机与执行机 MCP。
- **记忆**：事实搜索（260ms 防抖）、主题筛选、事实详情 Sheet、新建/编辑/删除（二次确认）、持续项目新建/暂停/激活/归档；写操作仍由 Orchestrator 转发 Main → Memory，每次写入审计。
- **审计**：真实审计列表（最多最近 200 条）、分类筛选、关键词搜索、详情 Sheet（Payload/Result、同一 Trace 事件、复制 Trace）、导出当前筛选为 JSON；失败判定覆盖 `error`、`errorCode`、`ok=false` 以及 `worker.transition` 的 failed/timeout。
- **Bot 编队**：列出含停用在内的全部 Bot（`/api/admin/bots`）；启停开关、配置编辑（名称/职责/描述/能力/允许工具/限额/启用）、新建（ID slug 校验、Runtime 仅 DSH/API、低风险工具复选）、Codex/Claude 未接入的 Roadmap 说明。
- **策略与运行时**：只读展示 Main Runtime、健康、队列驱动、运行限额、平台硬约束与信任边界；无输入框、无保存按钮、无假开关。
- **命令面板**：`Ctrl/⌘ K` 搜索页面与操作；`Ctrl/⌘ 1–6` 切换页面；输入框聚焦时不触发 1–6 快捷键（避免打断筛选输入）。
- 移动端抽屉、390px 各页面无横向溢出；深色主题与桌面保持一致。

## 4. 后端补充接口

全部在 `requireUser`（JWT）之后，沿用现有错误/响应格式 `{ data: ... }`：

| 方法与路径 | 返回 | 说明 |
|---|---|---|
| `GET /api/admin/overview` | `{ generatedAt, counts, runtime, health }` | 当前用户归属计数、运行配置、并行健康探测（1500ms 超时，不抛错）；不泄露密钥/URL |
| `GET /api/admin/bots` | `{ data: BotDto[] }` | 含停用 Bot；安全 DTO，不含 `systemPrompt`/`runtimeConfig` 原文 |
| `GET /api/audit?limit=1..500&traceId=&actor=&action=` | `{ data: AuditEntry[] }` | 按 id 倒序；空筛选视为缺省；非法 limit → 400 |
| 现有 `GET /api/audit/:traceId` | 不变 | 同一 Trace 事件 |
| 现有 `GET /api/bots`、`/internal/bots` | 不变 | 仍只返回 enabled Bot（Main 派发语义不变） |

`AdminService.overview()` 计数按 JWT `userId` 过滤（审批、会话、消息、事实、项目、运行）；Bot 与审计为系统级。`generatedAt` 与“今日”边界使用 Orchestrator 服务器本地日界；生产 compose 为 orchestrator 默认设置 `TZ=Asia/Shanghai`（可在 `.env` 用 `TZ` 覆盖），与管理员本地“今日”对齐。Bot 新增 `listAll()`（enabled 降序、名称升序、id 升序），`listEnabled()` 未改。

边界说明：当前只有单管理员（`owner`）登录，`/api/admin/*` 与 `/api/audit` 校验的是“已登录用户”；若未来开放多用户，需要先补 owner 角色/授权，不能直接沿用当前 JWT 即可访问管理端的假设。健康探测与 DTO 均不返回内部 URL、令牌或密钥。

## 5. 本轮质量修复（来自静态审查）

- 输入法组合期间的 Escape/Enter 不再误关弹窗或触发命令面板动作（`event.isComposing` / `keyCode 229`）。
- 失败 Worker 审计（`errorCode`/`failed`/`timeout`）不再显示为“成功”，纳入审计“异常”统计。
- 全局快捷键不再抢占输入框：对话端输入时 `Ctrl/⌘ N` 不触发新对话；管理端筛选输入时不触发 1–6 页面切换。
- 管理端切页重置滚动位置；审批/删除等破坏性确认弹窗默认聚焦“取消”。
- 审批弹窗只在工单仍为 `pending` 时可操作；工单在别处被处理或过期后，过期弹窗自动消失。
- 对话端加载会话/审批失败时显示错误态而非空态；管理端审批来源会话标题定时刷新。
- 长 URL/ID/会话标题换行或省略，避免撑破列表与卡片；管理端侧栏用户文案不再换行。
- 清理了原型期跨端入口的残留 CSS 与文案；管理端空态不再引导去对话端。
- 深色主题危险按钮对比度调整；平板宽度审计表格列数修正；移动端抽屉关闭时 `visibility:hidden` 避免 Tab 进入隐藏控件；移动端隐藏键盘发送提示。
- 对话端命令面板可搜索全部会话（不再仅前 8 个）。

## 6. 浏览器 E2E

脚本：`scripts/web-e2e/run.mjs`，说明见 `scripts/web-e2e/README.md`，根脚本：

```bash
pnpm e2e:web
```

- **模式**：`WEB_E2E_MODE=smoke`（默认，只读，可对生产执行）与 `WEB_E2E_MODE=full`（写入；仅允许回环地址，除非显式允许远端写入）。
- **浏览器**：优先 Playwright Chromium，否则自动探测本机 Edge/Chrome；也可 `WEB_E2E_BROWSER` 指定。Playwright 已由 `mcp-server` 依赖提供。
- **凭据**：`WEB_E2E_PASSWORD` / `ADMIN_PASSWORD` / `WEB_E2E_PASSWORD_FILE`，脚本不打印密码。
- **产物**：`WEB_E2E_ARTIFACTS`（默认 `.tmp/web-e2e`，已 gitignore）下编号截图、失败截图与 `audit-export.json`。
- **不进入 CI 阻塞**：需要真实浏览器与完整本地栈/一次性数据库；未加入 `.github/workflows`，保持现有 verify 的确定性与速度。

### 覆盖与结果

本地 2026-12-30 验证（生产构建 + 独立隔离栈，`MAIN_RUNTIME=api`/`MAIN_PROVIDER=mock`/`QUEUE_DRIVER=inline`）：

- `WEB_E2E_MODE=full`：**28/28 步通过**。覆盖：登录页与错误密码、共享会话进入 `/admin`、真实对话发送与 SSE、内嵌审批卡、审批确认弹窗焦点陷阱/Esc/取消/拒绝、记忆写入与召回回答、本轮上下文 Sheet、命令面板、会话切换、管理端概览真实统计/健康、待办工单内部跳转、管理端审批弹窗/拒绝、来源会话纯文本、记忆搜索/编辑/删除/新建/主题筛选、项目创建/暂停/激活、审计筛选/搜索/详情/复制 Trace/JSON 导出、Bot 启停/编辑/校验失败/创建、设置只读、管理端命令面板与快捷键、深浅色持久化、390px 移动端抽屉与无横向溢出、无效 token 401 清会话、退出登录、无控制台/页面错误、无跨端链接/按钮/文案断言。
- `WEB_E2E_MODE=smoke`：**14/14 步通过**（同一本地栈）。只读覆盖对话首页/已有会话/上下文、管理端全部页面、命令面板、移动端、登录失败与 401、退出登录。
- **生产只读 smoke（2026-12-30）**：`WEB_E2E_BASE_URL=https://xpeach.top WEB_E2E_MODE=smoke` **14/14 步通过**，覆盖 `/` 与 `/admin` 登录、已有会话与上下文 Sheet、命令面板、管理端全部页面、深浅色、390px 移动端、登录失败/401 清会话、退出登录、无跨端入口、无控制台错误。生产概览真实数据：DSH Main 在线（runtime `dsh`）、Memory Service/Redis/执行机 MCP/PostgreSQL 正常、Queue `bullmq`、Bot 2/2 在线；部署后 orchestrator 容器时区 `CST +0800`。域名与资产：`/` 与 `/admin` 均返回新 SPA HTML（`index-UYID6l5-.js` / `index-BY8OxVfS.css`）。本轮不创建/批准生产高风险动作，审批执行继续由既有集成测试覆盖。

本地 `full` 的限制：本地栈没有执行机 MCP，因此交互式审批验证确认弹窗/取消/拒绝，不确实执行 approve；`approve → verify → consume` 与一次性执行由 `tests/approval-mcp.test.ts`、`tests/bots.test.ts` 在集成测试中覆盖。生产验收只做只读 smoke 与健康检查，不在生产创建/批准高风险动作。

## 7. 已知边界

- Arco Design 依赖仍在 `package.json`，但 CSS 与组件均未再引用；后续可单独清理依赖与 lockfile。
- 无 owner 角色模型（单管理员假设）；审计 API 返回原始 payload/result，需要管理员权限保护。
- 审计页只取最近 200 条；“今日事件/异常”等统计按当前加载列表计算，数据量大时可能低估。
- 概览“长期记忆”计数包含已过期事实（与记忆列表可见条数可能不同）。
- 对话内“本轮审批”实际列出当前会话的所有审批（含历史）；已处理卡片仍随会话展示。
- 审批来源会话标题以会话标题文本显示，可能被截断；无跨端跳转是产品要求。
- 管理端新建 API-Runtime Bot 的默认模型文案为 `mock:worker`（本地/回退用途）；生产 DSH Bot 使用平台默认模型，Codex/Claude 未接入。
- 浏览器 E2E 不在 CI 中运行；部署后的生产验证需要人工/脚本提供管理员凭据并运行 smoke。

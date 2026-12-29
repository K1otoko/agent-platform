# DSH fake-model E2E

`pnpm dsh:e2e`（先执行 `pnpm build`）启动一套**不调用真实模型、不连接真实数据库**的本地联调：

- 假 DeepSeek Messages 端点，按固定脚本依次要求模型调用平台 MCP 工具；
- 桩 Orchestrator Bot API 与桩 Memory Service，记录实际被调用的内部接口；
- 真实 `apps/main-agent`（`MAIN_RUNTIME=dsh`）、真实受限 DSH profile 与真实平台 `/mcp/main`。

脚本验证：模型可见工具恰好是 7 个平台工具；`list_bots`、`dispatch_bot`、`wait_bots`、`memory_write`、`memory_search`、`request_approval` 均经 MCP 执行；记忆写入带 `X-Main-Token`；SSE 收到 `status`、`approval`、`delta`、`done`；最后输出 `E2E_PASS`。

这是协议/接线冒烟，**不代表**真实 DeepSeek 推理验收，也不覆盖 BullMQ 与真实执行机；真实模型与 DSH Bot 验收见 `docs/BOT-PLATFORM-V1.md` 与 `docs/DEPLOYMENT.md`。

## DSH Bot fake-model E2E

`pnpm dsh:bot-e2e`（先执行 `pnpm build`）需要本机回环 PostgreSQL 测试库（已应用最新迁移），通过 `DSH_E2E_DATABASE_URL` 指定；脚本拒绝非回环数据库地址，只写入/清理自己的 Bot 与 `worker_run` 测试行。它直接运行真实 `DshBotRuntime` + 真实 DSH SDK + 真实 worker 能力令牌 + 本地 `mcp-server` 执行 MCP + 假模型（不经过 BullMQ、不连接真实执行机）：

- 模型只会看到 Bot 被授予的两个执行工具 `mcp__execution__file_read` / `mcp__execution__file_write`（无其它工具、无平台 MCP）；`file_read` 真实调用本地执行 MCP 成功；
- 成功 run：`worker_run` 为 `succeeded`，`output` 为 `{ text, artifacts: [], truncated: false, usage }`，per-run 目录清理；
- 在途超时：假模型挂起，运行在约 7s 后被关闭，状态 `timeout` / `WORKER_TIMEOUT`，目录清理；
- 取消：假模型挂起期间把 `worker_run` 置为 `cancelled`，运行在轮询后关闭 harness，状态保持 `cancelled`，目录清理。

示例（PowerShell）：

```powershell
$env:DSH_E2E_DATABASE_URL='postgresql://postgres@127.0.0.1:55432/agent_test'
pnpm dsh:bot-e2e
```

通过时输出 `BOT_E2E_PASS`。该脚本是可选的本地联调，不属于 `pnpm test`；不覆盖真实 DeepSeek 推理、BullMQ 队列、真实执行机或 Docker。

-- Bot registry for platform-managed specialist agents.
CREATE TABLE "bot_definition" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "capabilities" JSONB NOT NULL DEFAULT '[]',
  "runtime" TEXT NOT NULL,
  "runtime_config" JSONB NOT NULL DEFAULT '{}',
  "system_prompt" TEXT,
  "skill_refs" JSONB NOT NULL DEFAULT '[]',
  "allowed_tools" JSONB NOT NULL DEFAULT '[]',
  "environment_profile" TEXT,
  "memory_policy" TEXT NOT NULL DEFAULT 'none',
  "approval_policy" TEXT NOT NULL DEFAULT 'platform-gated',
  "limits" JSONB NOT NULL DEFAULT '{}',
  "output_schema" JSONB,
  "enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "bot_definition_enabled_idx" ON "bot_definition"("enabled");

ALTER TABLE "worker_run"
  ADD COLUMN "bot_id" TEXT,
  ADD COLUMN "runtime" TEXT NOT NULL DEFAULT 'api',
  ADD COLUMN "artifacts" JSONB;
CREATE INDEX "worker_run_bot_id_idx" ON "worker_run"("bot_id");
ALTER TABLE "worker_run"
  ADD CONSTRAINT "worker_run_bot_id_fkey"
  FOREIGN KEY ("bot_id") REFERENCES "bot_definition"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- V1 default bots. DSH is the first agent runtime; the API bot keeps the old
-- worker path available as a fallback and for deterministic local tests.
INSERT INTO "bot_definition" (
  "id", "name", "role", "description", "capabilities", "runtime", "runtime_config",
  "skill_refs", "allowed_tools", "environment_profile", "memory_policy", "approval_policy",
  "limits", "enabled", "created_at", "updated_at"
) VALUES
(
  'dsh-researcher',
  'DSH 调研 Bot',
  '网页调研与信息整理',
  '负责网页搜索、只读浏览器调研、比价与资料整理；不做点击、填表、提交或外部副作用动作。',
  '["browser","research","web_research","price","travel"]'::jsonb,
  'dsh',
  '{"provider":"deepseek-official","model":""}'::jsonb,
  '[]'::jsonb,
  '["browser_open","browser_snapshot","browser_scroll","browser_close","file_read"]'::jsonb,
  'execution-mcp',
  'none',
  'platform-gated',
  '{"timeoutMs":300000,"maxConcurrent":1}'::jsonb,
  TRUE,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
),
(
  'api-fast',
  'API 快速 Bot',
  '轻量总结与分类',
  '适合短文本总结、分类等不需要 Agent 工具循环的轻量任务；也是旧 Worker 链路的回退实现。',
  '["summarize","classify"]'::jsonb,
  'api',
  '{"model":"mock:worker"}'::jsonb,
  '[]'::jsonb,
  '[]'::jsonb,
  NULL,
  'none',
  'platform-gated',
  '{"timeoutMs":120000,"maxConcurrent":2}'::jsonb,
  TRUE,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("id") DO NOTHING;

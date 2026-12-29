-- Initial schema for agent-platform v1.1 (PostgreSQL 16)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE "FactSource" AS ENUM ('manual', 'auto', 'import');
CREATE TYPE "ProjectStatus" AS ENUM ('active', 'paused', 'archived', 'finished');
CREATE TYPE "Channel" AS ENUM ('web', 'wechat');
CREATE TYPE "MessageRole" AS ENUM ('user', 'assistant', 'system', 'tool');
CREATE TYPE "WorkerStatus" AS ENUM ('pending', 'running', 'succeeded', 'failed', 'cancelled', 'timeout');
CREATE TYPE "RiskLevel" AS ENUM ('low', 'medium', 'high');
CREATE TYPE "ApprovalStatus" AS ENUM ('queued', 'pending', 'approved', 'rejected', 'expired', 'consumed');

CREATE TABLE "user_fact" (
  "id" BIGSERIAL PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "source" "FactSource" NOT NULL DEFAULT 'manual',
  "priority" INTEGER NOT NULL DEFAULT 5,
  "valid_until" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "user_fact_user_id_topic_idx" ON "user_fact"("user_id", "topic");
CREATE INDEX "user_fact_user_id_priority_idx" ON "user_fact"("user_id", "priority" DESC);
CREATE INDEX "user_fact_content_trgm_idx" ON "user_fact" USING GIN ("content" gin_trgm_ops);

CREATE TABLE "user_project" (
  "id" BIGSERIAL PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "goal" TEXT NOT NULL,
  "status" "ProjectStatus" NOT NULL DEFAULT 'active',
  "payload" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "user_project_user_id_status_idx" ON "user_project"("user_id", "status");

CREATE TABLE "project_history" (
  "id" BIGSERIAL PRIMARY KEY,
  "project_id" BIGINT NOT NULL REFERENCES "user_project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "changed" JSONB NOT NULL,
  "reason" TEXT
);
CREATE INDEX "project_history_project_id_at_idx" ON "project_history"("project_id", "at");

CREATE TABLE "conversation" (
  "id" TEXT PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "channel" "Channel" NOT NULL DEFAULT 'web',
  "main_provider" TEXT NOT NULL,
  "title" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "conversation_user_id_updated_at_idx" ON "conversation"("user_id", "updated_at" DESC);

CREATE TABLE "message" (
  "id" BIGSERIAL PRIMARY KEY,
  "conversation_id" TEXT NOT NULL REFERENCES "conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "role" "MessageRole" NOT NULL,
  "content" TEXT NOT NULL,
  "meta" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "message_conversation_id_id_idx" ON "message"("conversation_id", "id");

CREATE TABLE "conversation_summary" (
  "id" BIGSERIAL PRIMARY KEY,
  "conversation_id" TEXT NOT NULL REFERENCES "conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "range_start" BIGINT NOT NULL,
  "range_end" BIGINT NOT NULL,
  "summary" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "conversation_summary_conversation_id_range_end_idx" ON "conversation_summary"("conversation_id", "range_end");

CREATE TABLE "worker_run" (
  "id" TEXT PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "parent_run_id" TEXT,
  "depth" INTEGER NOT NULL DEFAULT 1,
  "task" TEXT NOT NULL,
  "context" TEXT,
  "model" TEXT NOT NULL,
  "allowed_tools" JSONB NOT NULL DEFAULT '[]',
  "status" "WorkerStatus" NOT NULL DEFAULT 'pending',
  "input" JSONB,
  "output" JSONB,
  "error_code" TEXT,
  "error_message" TEXT,
  "timeout_ms" INTEGER NOT NULL DEFAULT 180000,
  "trace_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "started_at" TIMESTAMP(3),
  "finished_at" TIMESTAMP(3)
);
CREATE INDEX "worker_run_user_id_status_idx" ON "worker_run"("user_id", "status");
CREATE INDEX "worker_run_conversation_id_idx" ON "worker_run"("conversation_id");
CREATE INDEX "worker_run_parent_run_id_idx" ON "worker_run"("parent_run_id");
CREATE INDEX "worker_run_trace_id_idx" ON "worker_run"("trace_id");

CREATE TABLE "approval" (
  "id" TEXT PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "conversation_id" TEXT,
  "actor" TEXT NOT NULL,
  "action_type" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "args" JSONB NOT NULL,
  "args_hash" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "target_url" TEXT,
  "screenshot_url" TEXT,
  "risk_level" "RiskLevel" NOT NULL,
  "status" "ApprovalStatus" NOT NULL DEFAULT 'pending',
  "trace_id" TEXT NOT NULL,
  "execution_result" JSONB,
  "last_error" TEXT,
  "decided_by" TEXT,
  "decided_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3),
  "consumed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "approval_user_id_status_idx" ON "approval"("user_id", "status");
CREATE INDEX "approval_conversation_id_idx" ON "approval"("conversation_id");
CREATE INDEX "approval_trace_id_idx" ON "approval"("trace_id");
CREATE INDEX "approval_expires_at_idx" ON "approval"("expires_at");

CREATE TABLE "audit_log" (
  "id" BIGSERIAL PRIMARY KEY,
  "actor" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "target" TEXT,
  "payload" JSONB,
  "result" JSONB,
  "duration_ms" INTEGER,
  "trace_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "audit_log_trace_id_idx" ON "audit_log"("trace_id");
CREATE INDEX "audit_log_created_at_idx" ON "audit_log"("created_at");

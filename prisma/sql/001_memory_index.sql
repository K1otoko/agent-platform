-- Kept for reference: this SQL is already included in the initial migration.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS "user_fact_content_trgm_idx" ON "user_fact" USING GIN ("content" gin_trgm_ops);

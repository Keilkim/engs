-- Indexes for the review queries and for foreign-key columns that cascades
-- and source-scoped queries filter on. Postgres does not index referencing
-- FK columns on its own, so a source/annotation delete otherwise scans the
-- child table once per deleted parent row.
--
-- Idempotent: safe to run more than once. Mirrored in supabase-schema.sql.
-- On a large live table, run each statement separately with
-- CREATE INDEX CONCURRENTLY (it cannot run inside a transaction block).

-- review_items.annotation_id: ON DELETE CASCADE from annotations.
CREATE INDEX IF NOT EXISTS idx_review_items_annotation_id
  ON review_items(annotation_id);

-- Due-card reads and counts: user_id = ? AND status = 'active' AND next_review_date <= today.
CREATE INDEX IF NOT EXISTS idx_review_items_user_status_due
  ON review_items(user_id, status, next_review_date);

-- Latest review time: user_id = ? AND last_reviewed IS NOT NULL ORDER BY last_reviewed DESC LIMIT 1.
CREATE INDEX IF NOT EXISTS idx_review_items_user_last_reviewed
  ON review_items(user_id, last_reviewed DESC);

-- chat_logs.source_id: ON DELETE SET NULL from sources, and source deletes/resets.
CREATE INDEX IF NOT EXISTS idx_chat_logs_source_id
  ON chat_logs(source_id);

-- Chat history: user_id = ? AND source_id = ? (or IS NULL) ORDER BY created_at DESC LIMIT n.
CREATE INDEX IF NOT EXISTS idx_chat_logs_user_source_created
  ON chat_logs(user_id, source_id, created_at DESC);

-- Rollback for 0003 (SEC-17): restores the 0001 tenant-only indexes.
-- WARNING: re-opens the cross-user replay/conflict oracle and
-- cross-user dedupe suppression; roll back only together with the
-- service change. Fails if two principals in one tenant already
-- used the same key. sender_id data is dropped.
BEGIN;
DROP INDEX IF EXISTS notifications_idempotency_once;
CREATE UNIQUE INDEX notifications_idempotency_once
  ON notifications (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
DROP INDEX IF EXISTS notifications_dedupe_window;
CREATE INDEX notifications_dedupe_window
  ON notifications (tenant_id, dedupe_key, created_at) WHERE dedupe_key IS NOT NULL;
ALTER TABLE notifications DROP COLUMN IF EXISTS sender_id;
COMMIT;

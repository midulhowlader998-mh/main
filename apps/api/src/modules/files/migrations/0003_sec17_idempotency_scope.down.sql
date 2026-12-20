-- Rollback for 0003 (SEC-17): restores the tenant-only unique index.
-- WARNING: re-opens the cross-owner replay/conflict oracle, and fails
-- if two owners already used the same key in one tenant.
BEGIN;
DROP INDEX IF EXISTS files_idempotency_once;
CREATE UNIQUE INDEX files_idempotency_once
  ON files_files (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
COMMIT;

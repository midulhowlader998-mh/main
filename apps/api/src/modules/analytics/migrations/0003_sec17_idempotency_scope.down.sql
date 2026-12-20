-- Rollback for 0003 (SEC-17): restores the 0001 tenant-only unique.
-- WARNING: re-opens cross-subject key conflicts/lost events; roll
-- back only together with the store change. Fails if two identities
-- in one tenant already used the same key.
BEGIN;
DROP INDEX IF EXISTS analytics_events_idem_scope;
ALTER TABLE analytics_events ADD UNIQUE (tenant_id, idempotency_key);
COMMIT;

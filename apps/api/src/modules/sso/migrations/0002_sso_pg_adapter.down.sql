-- Rollback for 0002_sso_pg_adapter.sql (sso).
-- Drops only the kill-switch history 0002 added; flags then no
-- longer round-trip through postgres-store.js.
BEGIN;

DROP TABLE IF EXISTS sso_kill_switch_history;

COMMIT;

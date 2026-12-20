-- Rollback for 0003_fees_pg_adapter.sql (fees).
-- Drops only the kill-switch history 0003 added; flags then no
-- longer round-trip through postgres-store.js.
BEGIN;

DROP TABLE IF EXISTS fees_kill_switch_history;

COMMIT;

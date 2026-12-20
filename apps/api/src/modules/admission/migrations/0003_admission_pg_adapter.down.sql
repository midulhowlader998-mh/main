-- Rollback for 0003_admission_pg_adapter.sql (admission).
-- Drops only the kill-switch history 0003 added; flags then no
-- longer round-trip through postgres-store.js.
BEGIN;

DROP TABLE IF EXISTS admission_kill_switch_history;

COMMIT;

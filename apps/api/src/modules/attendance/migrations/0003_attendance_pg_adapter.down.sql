-- Rollback for 0003_attendance_pg_adapter.sql (attendance).
-- Drops only the kill-switch history 0003 added; flags then no
-- longer round-trip through postgres-store.js.
BEGIN;

DROP TABLE IF EXISTS attendance_kill_switch_history;

COMMIT;

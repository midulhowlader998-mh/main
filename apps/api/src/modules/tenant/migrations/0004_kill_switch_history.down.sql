-- Rollback for 0004_kill_switch_history.sql (tenant): drops only what it created.
-- Kill-switch state falls back to in-memory defaults.
BEGIN;
DROP TABLE IF EXISTS tenant_kill_switch_history;
COMMIT;

-- Rollback for 0002_kill_switch_history.sql (ai): drops only what
-- 0002 created. Kill-switch state falls back to in-memory defaults.
BEGIN;
DROP TABLE IF EXISTS ai_kill_switch_history;
COMMIT;

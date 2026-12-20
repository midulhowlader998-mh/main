-- Rollback for 0002_kill_switch_history.sql (developer): drops only what it created.
-- Kill-switch state falls back to in-memory defaults.
BEGIN;
DROP TABLE IF EXISTS developer_kill_switch_history;
COMMIT;

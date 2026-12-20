-- Rollback for 0003_kill_switch_history.sql (community): drops only what it created.
-- Kill-switch state falls back to in-memory defaults.
BEGIN;
DROP TABLE IF EXISTS community_kill_switch_history;
COMMIT;

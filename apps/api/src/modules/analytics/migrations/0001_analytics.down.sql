-- Rollback for 0001_analytics.sql. Drops only analytics_* objects.
-- WARNING: this permanently deletes all stored analytics events/opt-outs.
BEGIN;
DROP TABLE IF EXISTS analytics_kill_switch_history;
DROP TABLE IF EXISTS analytics_opt_outs;
DROP TABLE IF EXISTS analytics_events;
DROP FUNCTION IF EXISTS analytics_has_pii_key(JSONB);
COMMIT;

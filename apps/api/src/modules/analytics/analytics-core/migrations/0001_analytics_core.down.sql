-- Down migration for 0001_analytics_core.sql (steps 521-525).
BEGIN;
DROP TABLE IF EXISTS analytics_core_dead_letters;
DROP TABLE IF EXISTS analytics_core_report_exports;
DROP TABLE IF EXISTS analytics_core_metric_definitions;
DROP TABLE IF EXISTS analytics_core_daily_rollups;
DROP TABLE IF EXISTS analytics_core_events;
COMMIT;

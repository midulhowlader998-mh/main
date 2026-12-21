-- Down migration for 0001_institution_dashboard.sql (steps 351-355).
BEGIN;
DROP TABLE IF EXISTS institution_dashboard_audit;
DROP TABLE IF EXISTS institution_widgets;
DROP TABLE IF EXISTS institution_class_metrics;
DROP TABLE IF EXISTS institution_metrics_snapshots;
DROP TABLE IF EXISTS institution_summaries;
COMMIT;

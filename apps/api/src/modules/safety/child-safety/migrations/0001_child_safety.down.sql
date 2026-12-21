-- Down migration for 0001_child_safety.sql (steps 281-285).
-- Drops in dependency order. NOT YET RUN against a live PostgreSQL.
BEGIN;
DROP TABLE IF EXISTS safety_audit;
DROP TABLE IF EXISTS safety_notifications;
DROP TABLE IF EXISTS safety_actions;
DROP TABLE IF EXISTS safety_reports;
DROP TABLE IF EXISTS guardian_links;
DROP TABLE IF EXISTS child_profiles;
COMMIT;

-- Rollback for 0001_notifications.sql. Pre-production only: in production,
-- delivery/attempt rows are the audit trail proving what was actually
-- sent — disable dispatch with the kill-switch instead of dropping them.
BEGIN;
DROP TABLE IF EXISTS notification_kill_switches;
DROP TABLE IF EXISTS notification_attempts;
DROP TABLE IF EXISTS notification_deliveries;
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS notification_preferences;
COMMIT;

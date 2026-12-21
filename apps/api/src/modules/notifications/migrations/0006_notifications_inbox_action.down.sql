-- Down for 0006_notifications_inbox_action.sql.
BEGIN;

DROP INDEX IF EXISTS notification_deliveries_unread;
ALTER TABLE notification_deliveries
  DROP CONSTRAINT IF EXISTS notification_deliveries_read_only_delivered;
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_vars_bounded;
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_priority_bounded;
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_action_internal_path;
ALTER TABLE notifications DROP COLUMN IF EXISTS action;

COMMIT;

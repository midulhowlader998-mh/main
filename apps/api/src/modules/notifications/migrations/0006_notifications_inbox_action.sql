-- Steps 71-75 (notifications): in-app action target, bounded
-- priority/vars, read marker only on a delivered inbox row, and a
-- partial unread index so the bell count and the list read the
-- same rows. Owner: notifications module only. Push/SMS provider
-- state is unchanged: no provider still means no_provider, never
-- a fake sent/delivered row (0001 checks stay in force).

BEGIN;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS action jsonb;

-- Only an internal absolute path may be stored as an action
-- target: no scheme, no protocol-relative //host, no backslash.
ALTER TABLE notifications
  ADD CONSTRAINT notifications_action_internal_path CHECK (
    action IS NULL OR (
      jsonb_typeof(action) = 'object'
      AND action ->> 'type' ~ '^[a-z][a-z0-9_-]*$'
      AND action ->> 'path' LIKE '/%'
      AND action ->> 'path' NOT LIKE '//%'
      AND position('\' in (action ->> 'path')) = 0
      AND length(action ->> 'path') <= 512
    )
  );

ALTER TABLE notifications
  ADD CONSTRAINT notifications_priority_bounded
  CHECK (priority BETWEEN -100 AND 100);

ALTER TABLE notifications
  ADD CONSTRAINT notifications_vars_bounded
  CHECK (pg_column_size(vars) <= 65536);

ALTER TABLE notification_deliveries
  ADD CONSTRAINT notification_deliveries_read_only_delivered
  CHECK (read_at IS NULL OR status = 'delivered');

CREATE INDEX IF NOT EXISTS notification_deliveries_unread
  ON notification_deliveries (tenant_id, user_id, created_at DESC)
  WHERE channel = 'in_app' AND status = 'delivered' AND read_at IS NULL;

COMMIT;

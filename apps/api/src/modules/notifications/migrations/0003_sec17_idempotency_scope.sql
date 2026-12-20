-- notifications: SEC-17 idempotency scope (PostgreSQL). Wave 15.
-- 0001 made idempotency keys unique per tenant and dedupe keys
-- tenant-wide: another recipient/sender reusing a key got a replay
-- or a conflict oracle, and a dedupe key could suppress a different
-- user's notification. Scope is now tenant + principal + operation,
-- matching service.js. Principal is the sending account when named
-- (sender_id, session-forced by the HTTP layer), otherwise the
-- recipient account (system enqueues). Operation is implied: the
-- idempotency index guards enqueue, the dedupe index the window.
BEGIN;

ALTER TABLE notifications ADD COLUMN sender_id TEXT;

DROP INDEX IF EXISTS notifications_idempotency_once;
CREATE UNIQUE INDEX notifications_idempotency_once
  ON notifications (tenant_id, COALESCE(sender_id, user_id), idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP INDEX IF EXISTS notifications_dedupe_window;
CREATE INDEX notifications_dedupe_window
  ON notifications (tenant_id, COALESCE(sender_id, user_id), dedupe_key, created_at)
  WHERE dedupe_key IS NOT NULL;

COMMIT;

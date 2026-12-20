-- Down for 0004_notifications_pg_adapter: restore attempt uniqueness.
-- WARNING: fails if a requeued delivery already logged a repeated
-- attempt number; resolve those rows first.
BEGIN;

DROP INDEX notification_attempts_delivery;
ALTER TABLE notification_attempts
  ADD CONSTRAINT notification_attempts_delivery_id_attempt_key
  UNIQUE (delivery_id, attempt);

COMMIT;

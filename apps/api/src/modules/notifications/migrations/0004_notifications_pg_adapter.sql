-- notifications: PG adapter gap (PostgreSQL). Wave 16.
-- requeueNoProvider() resets a delivery's attempt counter to 0
-- (service.js), so the next dispatch logs attempt 1 again. The 0001
-- UNIQUE (delivery_id, attempt) would reject that second, real
-- attempt row and lose the log. Attempts are an append-only log:
-- drop the uniqueness, keep a lookup index.
BEGIN;

ALTER TABLE notification_attempts
  DROP CONSTRAINT notification_attempts_delivery_id_attempt_key;
CREATE INDEX notification_attempts_delivery
  ON notification_attempts (delivery_id, id);

COMMIT;

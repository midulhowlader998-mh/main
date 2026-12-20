-- support: PG adapter gap (PostgreSQL). Wave 16.
-- The service ticket record carries lastReopenedAtMs (set on every
-- reopen, service.js), but 0001 has no column for it, so a hydrated
-- ticket would silently lose it. Add the column; NULL = never
-- reopened, exactly the in-memory shape.
BEGIN;

ALTER TABLE support_tickets ADD COLUMN last_reopened_at TIMESTAMPTZ;
ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_last_reopened_sane
  CHECK (last_reopened_at IS NULL OR last_reopened_at >= created_at);

COMMIT;

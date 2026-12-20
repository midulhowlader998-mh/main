-- Down for 0003_support_pg_adapter: drop the reopen timestamp column.
-- WARNING: recorded last-reopened times are lost.
BEGIN;

ALTER TABLE support_tickets DROP CONSTRAINT support_tickets_last_reopened_sane;
ALTER TABLE support_tickets DROP COLUMN last_reopened_at;

COMMIT;

-- Down for 0003_event_relay: drop the relay marker. Events relayed
-- while 0003 was applied become indistinguishable from unrelayed
-- ones again (the pre-0003 behaviour).
BEGIN;

DROP INDEX IF EXISTS language_events_unrelayed;
ALTER TABLE language_events DROP COLUMN IF EXISTS relayed_at;

COMMIT;

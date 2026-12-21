-- Reputation ledger safeguards (steps 61-65). 0001 is NOT edited
-- (checksum drift would block already-applied databases).
--
-- 1. RLS deny-all: reputation tables are portable, not tenant-scoped,
--    so there is no tenant context under which the app role may touch
--    them. ENABLE+FORCE RLS with no policy = deny-all for the app
--    role and the table owner; the BYPASSRLS service path (where
--    postgres-store.js runs) is the only way in. Privacy settings and
--    aggregate-only public views stay service-enforced above that.
-- 2. One dispute per event, ever: opening a dispute suspends the
--    event, so open -> withdraw -> reopen would hide a harmful
--    event indefinitely. The service enforces this; the unique
--    index makes it a database rule too. (Pre-production: if a
--    database already holds duplicate disputes for one event, this
--    index creation fails loudly instead of silently dropping any.)
-- 3. Meaningful reasons and idempotency keys, matching service
--    validation, so a direct writer cannot bypass them.
--
-- No reputation_scores table is created on purpose: the score is
-- always recomputed from the append-only ledger, so a stored score
-- can never drift from the events that explain it.

BEGIN;

ALTER TABLE reputation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_events FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_disputes FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_badges ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_badges FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_privacy ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_privacy FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_module_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_module_state FORCE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX reputation_disputes_one_per_event
  ON reputation_disputes (event_id);

ALTER TABLE reputation_disputes
  ADD CONSTRAINT reputation_disputes_reason_meaningful
  CHECK (char_length(btrim(reason)) BETWEEN 10 AND 1000);

ALTER TABLE reputation_events
  ADD CONSTRAINT reputation_events_idempotency_key_shape
  CHECK (char_length(idempotency_key) BETWEEN 8 AND 200);

COMMIT;

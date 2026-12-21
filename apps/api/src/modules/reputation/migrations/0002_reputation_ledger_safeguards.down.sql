-- Rollback for 0002_reputation_ledger_safeguards.sql. Removing the
-- deny-all RLS re-opens the tables to the app role: only roll back
-- together with the service changes that rely on it.
BEGIN;

ALTER TABLE reputation_events
  DROP CONSTRAINT IF EXISTS reputation_events_idempotency_key_shape;
ALTER TABLE reputation_disputes
  DROP CONSTRAINT IF EXISTS reputation_disputes_reason_meaningful;
DROP INDEX IF EXISTS reputation_disputes_one_per_event;

ALTER TABLE reputation_module_state NO FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_module_state DISABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_privacy NO FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_privacy DISABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_badges NO FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_badges DISABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_disputes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_disputes DISABLE ROW LEVEL SECURITY;
ALTER TABLE reputation_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE reputation_events DISABLE ROW LEVEL SECURITY;

COMMIT;

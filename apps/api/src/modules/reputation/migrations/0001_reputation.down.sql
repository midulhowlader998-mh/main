-- Rollback for 0001_reputation.sql. Pre-production only: in production the
-- ledger is trust history — disable the module (kill-switch) instead of
-- dropping it, or export the chain and verify it before any drop.
BEGIN;
DROP TABLE IF EXISTS reputation_module_state;
DROP TABLE IF EXISTS reputation_privacy;
DROP TABLE IF EXISTS reputation_badges;
DROP TABLE IF EXISTS reputation_disputes;
DROP TRIGGER IF EXISTS reputation_events_no_update ON reputation_events;
DROP TABLE IF EXISTS reputation_events;
DROP FUNCTION IF EXISTS reputation_events_append_only();
COMMIT;

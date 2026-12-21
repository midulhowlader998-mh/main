-- Down migration for 0001_creator_payout.sql (steps 421-425).
-- Drops only this submodule's tables, children first.
BEGIN;
DROP TABLE IF EXISTS creator_payout_flow_idempotency;
DROP TABLE IF EXISTS creator_payout_flow_audit;
DROP TABLE IF EXISTS creator_payout_flow_alerts;
DROP TABLE IF EXISTS creator_payout_flow_ledger_entries;
DROP TABLE IF EXISTS creator_payout_flow_events;
DROP TABLE IF EXISTS creator_payout_flow_requests;
DROP TABLE IF EXISTS creator_payout_flow_methods;
COMMIT;

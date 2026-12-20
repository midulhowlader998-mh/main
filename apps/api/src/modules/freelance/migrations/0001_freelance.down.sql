-- Rollback for 0001_freelance.sql. Drops only freelance_* tables (FK order).
BEGIN;
DROP TABLE IF EXISTS freelance_kill_switch;
DROP TABLE IF EXISTS freelance_audit_log;
DROP TABLE IF EXISTS freelance_ledger_entries;
DROP TABLE IF EXISTS freelance_dispute_evidence;
DROP TABLE IF EXISTS freelance_disputes;
DROP TABLE IF EXISTS freelance_milestones;
ALTER TABLE IF EXISTS freelance_proposals DROP CONSTRAINT IF EXISTS freelance_proposals_contract_fk;
DROP TABLE IF EXISTS freelance_contracts;
DROP TABLE IF EXISTS freelance_proposals;
DROP TABLE IF EXISTS freelance_gigs;
COMMIT;

DROP TABLE IF EXISTS freelance_escrow_status_idempotency;
DROP TABLE IF EXISTS freelance_escrow_status_events;
DROP TABLE IF EXISTS freelance_escrow_status_ledger_entries;
DROP TABLE IF EXISTS freelance_escrow_status_milestones;
DROP TABLE IF EXISTS freelance_escrow_status_escrows;
DROP FUNCTION IF EXISTS freelance_escrow_status_milestone_sum();
DROP FUNCTION IF EXISTS freelance_escrow_status_ledger_immutable();

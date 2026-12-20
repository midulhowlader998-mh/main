-- Rollback for 0001_wallet.sql. WARNING: drops the ledger. Only for a
-- pre-production environment with no real money history; in production a
-- ledger is never dropped — disable the module (kill-switch) instead.
BEGIN;
DROP TABLE IF EXISTS wallet_payouts;
DROP TABLE IF EXISTS wallet_escrow_holds;
DROP TABLE IF EXISTS wallet_topups;
DROP TABLE IF EXISTS wallet_ledger_entries;
DROP TABLE IF EXISTS wallet_ledger_transactions;
DROP TABLE IF EXISTS wallet_accounts;
DROP FUNCTION IF EXISTS wallet_ledger_no_mutate();
COMMIT;

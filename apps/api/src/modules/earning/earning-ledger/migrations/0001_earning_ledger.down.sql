-- Down migration for 0001_earning_ledger.sql. Dropping a posted
-- ledger destroys financial history: run only on a database that has
-- never carried real entries (customers/revenue/pilot are 0), never
-- as a way to rewrite history.
BEGIN;
DROP TABLE IF EXISTS earning_ledger_audit;
DROP TABLE IF EXISTS earning_ledger_adjustments;
DROP TABLE IF EXISTS earning_ledger_entries_v2;
DROP TABLE IF EXISTS earning_ledger_transactions;
DROP FUNCTION IF EXISTS earning_ledger_assert_balanced();
DROP FUNCTION IF EXISTS earning_ledger_forbid_mutation();
COMMIT;

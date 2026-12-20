-- Rollback for 0001_creator.sql. Drops only creator_* tables (FK order).
BEGIN;
DROP TABLE IF EXISTS creator_kill_switch;
DROP TABLE IF EXISTS creator_audit_log;
DROP TABLE IF EXISTS creator_debits;
DROP TABLE IF EXISTS creator_payout_allocations;
DROP TABLE IF EXISTS creator_payouts;
DROP TABLE IF EXISTS creator_payout_methods;
DROP TABLE IF EXISTS creator_earnings;
DROP TABLE IF EXISTS creator_follows;
DROP TABLE IF EXISTS creator_contents;
DROP TABLE IF EXISTS creator_tiers;
DROP TABLE IF EXISTS creator_profiles;
COMMIT;

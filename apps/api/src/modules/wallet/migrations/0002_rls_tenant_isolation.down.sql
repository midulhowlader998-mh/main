-- Rollback for 0002_rls_tenant_isolation.sql (wallet).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

ALTER TABLE wallet_payouts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_escrow_holds NO FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_topups NO FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_ledger_entries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_ledger_transactions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_accounts NO FORCE ROW LEVEL SECURITY;

COMMIT;

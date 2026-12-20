-- wallet: tenant row-level security expansion (PostgreSQL).
-- Wave 14 (SEC-13): RLS expansion. 0001 is NOT edited (checksum drift
-- would block every already-applied database); this migration adds
-- FORCE /
-- policies on top. Contract: the app connects as a NON-OWNER role
-- without BYPASSRLS and sets app.tenant_id per transaction
-- (packages/db withTenant). FORCE also binds the table owner, so
-- pre-context / platform / ops flows named below must use a separate
-- service role with BYPASSRLS -- if that role does not exist yet, those
-- flows fail closed instead of leaking. Unset app.tenant_id matches no
-- tenant row (NULLIF), it never matches all rows.
--
-- FORCE all six tenant tables from 0001 so even the table owner is
-- subject to the tenant policy; money jobs that must cross tenants
-- (settlement sweeps) run on the service role, explicitly.
BEGIN;

ALTER TABLE wallet_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_ledger_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_ledger_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_topups FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_escrow_holds FORCE ROW LEVEL SECURITY;
ALTER TABLE wallet_payouts FORCE ROW LEVEL SECURITY;


COMMIT;

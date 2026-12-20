-- analytics: tenant row-level security expansion (PostgreSQL).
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
-- Tenant tables already ENABLE+FORCE+policy in 0001. The kill-switch
-- history is platform/ops state: deny-all for the app role (no
-- policy); boot/ops reads and writes run on the service role.
BEGIN;

ALTER TABLE analytics_kill_switch_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_kill_switch_history FORCE ROW LEVEL SECURITY;
-- No policy on analytics_kill_switch_history at all: deny-all for the app role (and the
-- owner, via FORCE). Service role with BYPASSRLS only.

COMMIT;

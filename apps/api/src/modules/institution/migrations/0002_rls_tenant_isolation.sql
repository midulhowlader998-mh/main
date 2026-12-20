-- institution: tenant row-level security expansion (PostgreSQL).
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
-- Tenant tables already ENABLE+FORCE+policy in 0001 (DO loop). The
-- kill switch is platform state: app role may read, never write.
BEGIN;

ALTER TABLE institution_kill_switch ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_kill_switch FORCE ROW LEVEL SECURITY;
CREATE POLICY institution_kill_switch_tenant_read ON institution_kill_switch FOR SELECT
  USING (true);
-- No INSERT/UPDATE/DELETE policy on institution_kill_switch: app-role writes are
-- denied; platform/ops writes use the service role.

COMMIT;

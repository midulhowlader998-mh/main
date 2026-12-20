-- files: tenant row-level security expansion (PostgreSQL).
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
-- FORCE the four tenant tables from 0001, scope the audit log
-- (tenant_id NULL = platform event, service role only), and make
-- kill switches read-only for the app role.
BEGIN;

ALTER TABLE files_files FORCE ROW LEVEL SECURITY;
ALTER TABLE files_quota_usage FORCE ROW LEVEL SECURITY;
ALTER TABLE files_link_revocations FORCE ROW LEVEL SECURITY;
ALTER TABLE files_link_redemptions FORCE ROW LEVEL SECURITY;

ALTER TABLE files_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE files_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY files_audit_log_tenant_isolation ON files_audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE files_kill_switches ENABLE ROW LEVEL SECURITY;
ALTER TABLE files_kill_switches FORCE ROW LEVEL SECURITY;
CREATE POLICY files_kill_switches_tenant_read ON files_kill_switches FOR SELECT
  USING (true);
-- No INSERT/UPDATE/DELETE policy on files_kill_switches: app-role writes are
-- denied; platform/ops writes use the service role.

COMMIT;

-- miniapps: tenant row-level security expansion (PostgreSQL).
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
-- FORCE installs/consent and give their 0001 policies an explicit
-- WITH CHECK. The app catalogue is platform/publisher state: app
-- role reads apps and PUBLISHED versions only (draft/review rows
-- stay invisible), writes run on the service role. Platform kill
-- switch is read-only. Audit rows gain tenant_id (NULL = publisher/
-- platform event, service role only).
BEGIN;

ALTER TABLE miniapps_audit_log ADD COLUMN tenant_id TEXT;
CREATE INDEX miniapps_audit_log_tenant_idx ON miniapps_audit_log (tenant_id, created_at);
-- Adapter contract: audit inserts in a tenant transaction MUST set
-- tenant_id to that tenant; NULL is reserved for platform events
-- written by the service role and is invisible to the app role.

ALTER TABLE miniapps_installs FORCE ROW LEVEL SECURITY;
ALTER TABLE miniapps_consent_history FORCE ROW LEVEL SECURITY;

ALTER POLICY miniapps_installs_tenant ON miniapps_installs
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER POLICY miniapps_consent_tenant ON miniapps_consent_history
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE miniapps_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE miniapps_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY miniapps_audit_log_tenant_isolation ON miniapps_audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE miniapps_apps ENABLE ROW LEVEL SECURITY;
ALTER TABLE miniapps_apps FORCE ROW LEVEL SECURITY;
CREATE POLICY miniapps_apps_tenant_select ON miniapps_apps FOR SELECT
  USING (true);
ALTER TABLE miniapps_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE miniapps_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY miniapps_versions_tenant_select ON miniapps_versions FOR SELECT
  USING (status = 'published');
ALTER TABLE miniapps_platform_kill_switch ENABLE ROW LEVEL SECURITY;
ALTER TABLE miniapps_platform_kill_switch FORCE ROW LEVEL SECURITY;
CREATE POLICY miniapps_platform_kill_switch_tenant_read ON miniapps_platform_kill_switch FOR SELECT
  USING (true);
-- No INSERT/UPDATE/DELETE policy on miniapps_platform_kill_switch: app-role writes are
-- denied; platform/ops writes use the service role.

COMMIT;

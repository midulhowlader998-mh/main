-- Rollback for 0002_rls_tenant_isolation.sql (miniapps).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY miniapps_platform_kill_switch_tenant_read ON miniapps_platform_kill_switch;
DROP POLICY miniapps_versions_tenant_select ON miniapps_versions;
DROP POLICY miniapps_apps_tenant_select ON miniapps_apps;
DROP POLICY miniapps_audit_log_tenant_isolation ON miniapps_audit_log;
ALTER TABLE miniapps_platform_kill_switch NO FORCE ROW LEVEL SECURITY;
ALTER TABLE miniapps_platform_kill_switch DISABLE ROW LEVEL SECURITY;
ALTER TABLE miniapps_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE miniapps_versions DISABLE ROW LEVEL SECURITY;
ALTER TABLE miniapps_apps NO FORCE ROW LEVEL SECURITY;
ALTER TABLE miniapps_apps DISABLE ROW LEVEL SECURITY;
ALTER TABLE miniapps_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE miniapps_audit_log DISABLE ROW LEVEL SECURITY;
DROP POLICY miniapps_consent_tenant ON miniapps_consent_history;
CREATE POLICY miniapps_consent_tenant ON miniapps_consent_history
  USING (tenant_id = current_setting('app.tenant_id', true));
DROP POLICY miniapps_installs_tenant ON miniapps_installs;
CREATE POLICY miniapps_installs_tenant ON miniapps_installs
  USING (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE miniapps_consent_history NO FORCE ROW LEVEL SECURITY;
ALTER TABLE miniapps_installs NO FORCE ROW LEVEL SECURITY;
DROP INDEX IF EXISTS miniapps_audit_log_tenant_idx;
ALTER TABLE miniapps_audit_log DROP COLUMN IF EXISTS tenant_id;

COMMIT;

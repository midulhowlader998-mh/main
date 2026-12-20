-- rbac: tenant row-level security expansion (PostgreSQL).
-- Numbered 0003: 0002 in this module is the concurrent PG-adapter migration.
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
-- Two scopes (0001): platform rows have tenant_id NULL, tenant rows
-- carry one tenant. App role with a tenant context: read system
-- roles + own-tenant roles/permissions, write own-tenant custom
-- roles only, own assignments/audit only. Platform assignments and
-- platform audit are service-role only -- the platform permission
-- checker must not run on a tenant-context connection, or any
-- tenant query could enumerate platform admins.
BEGIN;

ALTER TABLE rbac_role_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_role_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY rbac_role_assignments_tenant_isolation ON rbac_role_assignments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE rbac_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY rbac_audit_log_tenant_isolation ON rbac_audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE rbac_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY rbac_roles_tenant_select ON rbac_roles FOR SELECT
  USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY rbac_roles_tenant_write ON rbac_roles FOR INSERT
  WITH CHECK (scope = 'tenant' AND NOT is_system AND tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY rbac_roles_tenant_update ON rbac_roles FOR UPDATE
  USING (scope = 'tenant' AND NOT is_system AND tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (scope = 'tenant' AND NOT is_system AND tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY rbac_roles_tenant_delete ON rbac_roles FOR DELETE
  USING (scope = 'tenant' AND NOT is_system AND tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE rbac_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_role_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY rbac_role_permissions_tenant_select ON rbac_role_permissions FOR SELECT
  USING (EXISTS (SELECT 1 FROM rbac_roles r WHERE r.id = role_id AND (r.tenant_id IS NULL OR r.tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))));
CREATE POLICY rbac_role_permissions_tenant_write ON rbac_role_permissions FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM rbac_roles r WHERE r.id = role_id AND r.scope = 'tenant' AND NOT r.is_system AND r.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')));
CREATE POLICY rbac_role_permissions_tenant_update ON rbac_role_permissions FOR UPDATE
  USING (EXISTS (SELECT 1 FROM rbac_roles r WHERE r.id = role_id AND r.scope = 'tenant' AND NOT r.is_system AND r.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM rbac_roles r WHERE r.id = role_id AND r.scope = 'tenant' AND NOT r.is_system AND r.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')));
CREATE POLICY rbac_role_permissions_tenant_delete ON rbac_role_permissions FOR DELETE
  USING (EXISTS (SELECT 1 FROM rbac_roles r WHERE r.id = role_id AND r.scope = 'tenant' AND NOT r.is_system AND r.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')));

COMMIT;

-- Rollback for 0003_rls_tenant_isolation.sql (rbac).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY rbac_role_permissions_tenant_delete ON rbac_role_permissions;
DROP POLICY rbac_role_permissions_tenant_update ON rbac_role_permissions;
DROP POLICY rbac_role_permissions_tenant_write ON rbac_role_permissions;
DROP POLICY rbac_role_permissions_tenant_select ON rbac_role_permissions;
DROP POLICY rbac_roles_tenant_delete ON rbac_roles;
DROP POLICY rbac_roles_tenant_update ON rbac_roles;
DROP POLICY rbac_roles_tenant_write ON rbac_roles;
DROP POLICY rbac_roles_tenant_select ON rbac_roles;
DROP POLICY rbac_audit_log_tenant_isolation ON rbac_audit_log;
DROP POLICY rbac_role_assignments_tenant_isolation ON rbac_role_assignments;
ALTER TABLE rbac_role_permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE rbac_role_permissions DISABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE rbac_roles DISABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE rbac_audit_log DISABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_role_assignments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE rbac_role_assignments DISABLE ROW LEVEL SECURITY;

COMMIT;

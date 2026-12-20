-- Rollback for 0004_rbac_terms_permission.sql (rbac).
-- Removes only the grant that migration added.
BEGIN;

DELETE FROM rbac_role_permissions
WHERE role_id = 'role_platform_super_admin'
  AND permission_code = 'platform.terms.manage';

COMMIT;

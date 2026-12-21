-- Rollback for 0007_rbac_reserved_names_permission.sql (rbac).
BEGIN;

DELETE FROM rbac_role_permissions
WHERE permission_code = 'platform.reserved_names.manage'
  AND role_id IN ('role_platform_super_admin', 'role_platform_ops');

COMMIT;

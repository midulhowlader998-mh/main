-- Rollback for 0008_rbac_billing_plan_permission.sql (rbac).
BEGIN;

DELETE FROM rbac_role_permissions
WHERE permission_code = 'platform.billing.plan.manage'
  AND role_id IN ('role_platform_super_admin');

COMMIT;

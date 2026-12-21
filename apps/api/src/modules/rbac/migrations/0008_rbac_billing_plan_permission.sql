-- rbac: platform.billing.plan.manage grant (steps 101-105).
-- Earlier migrations are NOT edited (checksum drift); this adds
-- the new matrix row: only platform_super_admin gains
-- platform.billing.plan.manage, matching catalog.js.
BEGIN;

INSERT INTO rbac_role_permissions (role_id, permission_code) VALUES
  ('role_platform_super_admin', 'platform.billing.plan.manage')
ON CONFLICT DO NOTHING;

COMMIT;

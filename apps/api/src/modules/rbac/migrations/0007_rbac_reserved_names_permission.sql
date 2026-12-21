-- rbac: platform.reserved_names.manage grant (steps 46-50).
-- Earlier migrations are NOT edited (checksum drift); this adds
-- the new matrix rows: platform_super_admin and platform_ops gain
-- platform.reserved_names.manage, matching catalog.js.
BEGIN;

INSERT INTO rbac_role_permissions (role_id, permission_code) VALUES
  ('role_platform_super_admin', 'platform.reserved_names.manage'),
  ('role_platform_ops', 'platform.reserved_names.manage')
ON CONFLICT DO NOTHING;

COMMIT;

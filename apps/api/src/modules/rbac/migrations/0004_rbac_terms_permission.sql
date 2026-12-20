-- rbac: platform.terms.manage grant (Wave 26 terms admin routes).
-- 0001 is NOT edited (checksum drift would block every
-- already-applied database); this migration adds the one new
-- matrix row on top: platform_super_admin gains
-- platform.terms.manage, matching catalog.js ROLE_DEFINITIONS.
-- Idempotent so a re-run after a partial apply cannot fail boot.
BEGIN;

INSERT INTO rbac_role_permissions (role_id, permission_code) VALUES
  ('role_platform_super_admin', 'platform.terms.manage')
ON CONFLICT DO NOTHING;

COMMIT;

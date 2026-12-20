-- RBAC 0002: let a deleted custom role leave its assignment history
-- behind. service.js deleteCustomRole removes the role while revoked /
-- expired assignments still reference it (they grant nothing once the
-- role is gone -- _permissionsOfAssignment resolves to []), and the
-- denormalised role_code keeps history readable. 0001 made role_id
-- NOT NULL with a plain FK, so that delete would fail in PostgreSQL
-- while succeeding in the in-memory store.
BEGIN;

ALTER TABLE rbac_role_assignments
  ALTER COLUMN role_id DROP NOT NULL;
ALTER TABLE rbac_role_assignments
  DROP CONSTRAINT rbac_role_assignments_role_id_fkey;
ALTER TABLE rbac_role_assignments
  ADD CONSTRAINT rbac_role_assignments_role_id_fkey
  FOREIGN KEY (role_id) REFERENCES rbac_roles(id) ON DELETE SET NULL;

COMMIT;

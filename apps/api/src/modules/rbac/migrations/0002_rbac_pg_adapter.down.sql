-- Rollback for 0002_rbac_pg_adapter.sql. Fails loudly if assignments
-- with a NULL role_id exist (deleted custom roles): that history cannot
-- be re-attached to a role that no longer exists.
BEGIN;

ALTER TABLE rbac_role_assignments
  DROP CONSTRAINT rbac_role_assignments_role_id_fkey;
ALTER TABLE rbac_role_assignments
  ADD CONSTRAINT rbac_role_assignments_role_id_fkey
  FOREIGN KEY (role_id) REFERENCES rbac_roles(id);
ALTER TABLE rbac_role_assignments
  ALTER COLUMN role_id SET NOT NULL;

COMMIT;

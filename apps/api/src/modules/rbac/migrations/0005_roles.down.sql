-- Rollback for 0005_roles.sql: drops the role-lifecycle DB guards.
-- No data is touched; the application-layer guards in
-- roles/lifecycle.js keep enforcing the same rules while this is down.
BEGIN;

DROP INDEX IF EXISTS rbac_roles_custom_name_unique_idx;
DROP TRIGGER IF EXISTS rbac_assignments_resurrection_guard ON rbac_role_assignments;
DROP TRIGGER IF EXISTS rbac_role_permissions_system_guard ON rbac_role_permissions;
DROP TRIGGER IF EXISTS rbac_roles_immutability_guard ON rbac_roles;
DROP TRIGGER IF EXISTS rbac_assignments_last_holder_guard ON rbac_role_assignments;
DROP TRIGGER IF EXISTS rbac_roles_custom_version_guard ON rbac_roles;
DROP TRIGGER IF EXISTS rbac_role_permissions_custom_guard ON rbac_role_permissions;
DROP TRIGGER IF EXISTS rbac_roles_custom_identity_guard ON rbac_roles;
DROP FUNCTION IF EXISTS rbac_guard_assignment_resurrection();
DROP FUNCTION IF EXISTS rbac_guard_system_role_permissions();
DROP FUNCTION IF EXISTS rbac_guard_role_immutability();
DROP FUNCTION IF EXISTS rbac_guard_last_holder_revoke();
DROP FUNCTION IF EXISTS rbac_guard_custom_role_version();
DROP FUNCTION IF EXISTS rbac_guard_custom_role_permissions();
DROP FUNCTION IF EXISTS rbac_guard_custom_role_identity();

COMMIT;

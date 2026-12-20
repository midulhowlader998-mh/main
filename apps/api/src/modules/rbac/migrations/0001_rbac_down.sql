-- Rollback for 0001_rbac_up.sql. Drops only rbac_* objects.
-- WARNING: dropping rbac_role_assignments removes every role grant; with
-- deny-by-default checks that locks everyone out of everything (which is
-- also the emergency use). The append-only audit log goes with it.
BEGIN;
DROP TABLE IF EXISTS rbac_audit_log;
DROP TABLE IF EXISTS rbac_role_assignments;
DROP TABLE IF EXISTS rbac_role_permissions;
DROP TABLE IF EXISTS rbac_roles;
DROP FUNCTION IF EXISTS rbac_audit_append_only();
DROP FUNCTION IF EXISTS rbac_guard_assignment_scope();
DROP FUNCTION IF EXISTS rbac_guard_permission_scope();
COMMIT;

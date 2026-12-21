-- Down for 0006_permission_matrix. Honest limit: restoring the old
-- audit-type constraint fails while rbac_audit_log still holds rows of
-- the three matrix types — those rows are audit history and are never
-- deleted to make a rollback pass. Archive/handle them first, or keep
-- the constraint widened (it is harmless without the matrix tables).
BEGIN;

ALTER TABLE rbac_audit_log DROP CONSTRAINT IF EXISTS rbac_audit_log_type_check;
ALTER TABLE rbac_audit_log ADD CONSTRAINT rbac_audit_log_type_check
  CHECK (type IN (
    'role_assigned', 'role_revoked', 'custom_role_created',
    'custom_role_updated', 'custom_role_deleted',
    'bootstrap_granted', 'permission_denied', 'kill_switch_changed'));

DROP TABLE IF EXISTS rbac_permission_matrix_changes;
DROP FUNCTION IF EXISTS rbac_matrix_changes_append_only();
DROP TABLE IF EXISTS rbac_permission_matrix_versions;

COMMIT;

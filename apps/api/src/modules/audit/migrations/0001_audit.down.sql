-- Rollback for 0001_audit.sql. Drops only audit_* objects.
-- WARNING: this permanently deletes the entire audit log. Export and
-- verify (and anchor the head externally) before ever running this.
BEGIN;
DROP TABLE IF EXISTS audit_kill_switch_history;
DROP TABLE IF EXISTS audit_legal_holds;
DROP TABLE IF EXISTS audit_anchors;
DROP TABLE IF EXISTS audit_entries;
DROP FUNCTION IF EXISTS audit_entries_append_only();
DROP FUNCTION IF EXISTS audit_has_unredacted_pii(JSONB);
COMMIT;

-- Rollback for 0003_audit_ledger_safeguards.sql. Removing these
-- safeguards re-opens the nested/compound-key redaction bypass at the
-- database layer: only roll back together with the service changes
-- that rely on them.
BEGIN;

DROP INDEX IF EXISTS audit_entries_outcome_idx;

ALTER TABLE audit_kill_switch_history
  DROP CONSTRAINT IF EXISTS audit_kill_switch_reason;
ALTER TABLE audit_anchors
  DROP CONSTRAINT IF EXISTS audit_anchor_reason;
ALTER TABLE audit_legal_holds
  DROP CONSTRAINT IF EXISTS audit_legal_hold_reason;

ALTER TABLE audit_entries
  DROP CONSTRAINT IF EXISTS audit_idempotency_not_secret;
ALTER TABLE audit_entries
  DROP CONSTRAINT IF EXISTS audit_resource_not_secret;
ALTER TABLE audit_entries
  DROP CONSTRAINT IF EXISTS audit_actor_not_secret;
ALTER TABLE audit_entries
  DROP CONSTRAINT IF EXISTS audit_changes_size;
ALTER TABLE audit_entries
  DROP CONSTRAINT IF EXISTS audit_metadata_size;
ALTER TABLE audit_entries
  DROP CONSTRAINT IF EXISTS audit_context_allowlist;
ALTER TABLE audit_entries
  DROP CONSTRAINT IF EXISTS audit_changes_redacted_deep;
ALTER TABLE audit_entries
  DROP CONSTRAINT IF EXISTS audit_metadata_redacted_deep;

DROP FUNCTION IF EXISTS audit_has_unredacted_pii_deep(JSONB);

COMMIT;

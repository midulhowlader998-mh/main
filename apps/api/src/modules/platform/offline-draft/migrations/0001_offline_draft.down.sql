-- Down for 0001_offline_draft.sql (steps 371-375). Dropping these
-- tables destroys recorded queue/conflict/audit history; run only
-- with a verified backup and Coordinator approval.
BEGIN;
DROP TABLE IF EXISTS draft_audit_events;
ALTER TABLE IF EXISTS draft_sync_queue
  DROP CONSTRAINT IF EXISTS draft_sync_queue_conflict_fk;
DROP TABLE IF EXISTS draft_sync_queue;
DROP TABLE IF EXISTS draft_conflicts;
DROP TABLE IF EXISTS offline_drafts;
COMMIT;

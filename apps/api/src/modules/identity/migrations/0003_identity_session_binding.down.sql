-- Rollback for 0003_identity_session_binding.sql. Pre-production only:
-- dropping the columns destroys every stored tenant binding and
-- rotation stamp, so bound sessions silently lose their context.
-- Never run this over live sessions without accepting that loss.
BEGIN;

ALTER TABLE identity_sessions
  DROP COLUMN last_rotated_at,
  DROP COLUMN tenant_id;

COMMIT;

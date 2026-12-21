-- Rollback for 0008_password_recovery.sql (identity): drops only
-- the password-history and recovery-audit-outbox tables added
-- there. Export them first if reuse history or the recovery audit
-- trail must survive; accounts, recovery tokens and sessions are
-- untouched.
BEGIN;
DROP TABLE IF EXISTS identity_recovery_events;
DROP TABLE IF EXISTS identity_password_history;
COMMIT;

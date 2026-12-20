-- Down for 0004: drops MFA credentials and session activity/step-up stamps.
BEGIN;
DROP TABLE IF EXISTS identity_mfa_credentials;
ALTER TABLE identity_sessions
  DROP COLUMN IF EXISTS last_activity_at,
  DROP COLUMN IF EXISTS step_up_verified_at;
COMMIT;

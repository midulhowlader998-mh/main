-- Identity 0004: TOTP MFA + session activity/step-up stamps (SEC-30,
-- Wave 21). The MFA secret rests ONLY as AES-256-GCM ciphertext
-- (host-injected key, AAD = account_id); plaintext is shown once at
-- enrollment. last_activity_at drives the idle timeout;
-- step_up_verified_at is the stamp money operations require fresh.
BEGIN;

CREATE TABLE identity_mfa_credentials (
  account_id        TEXT PRIMARY KEY
                    REFERENCES identity_accounts(id) ON DELETE CASCADE,
  secret_ciphertext TEXT NOT NULL CHECK (char_length(secret_ciphertext) >= 20),
  status            TEXT NOT NULL CHECK (status IN ('pending','active')),
  last_used_step    BIGINT CHECK (last_used_step IS NULL OR last_used_step >= 0),
  failed_attempts   INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL,
  confirmed_at      TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ NOT NULL,
  CHECK (status <> 'active' OR confirmed_at IS NOT NULL)
);

ALTER TABLE identity_sessions
  ADD COLUMN last_activity_at TIMESTAMPTZ,
  ADD COLUMN step_up_verified_at TIMESTAMPTZ;
-- Existing sessions: activity starts at creation (idle clock honest,
-- not extended by the migration itself).
UPDATE identity_sessions SET last_activity_at = created_at
  WHERE last_activity_at IS NULL;

COMMIT;

-- Identity: accounts, profiles, contacts, sessions, trusted devices,
-- email verifications, recovery tokens, backup codes, verification
-- requests. PostgreSQL.
-- Mirrors identity/types.ts plus the registration design
-- (docs/architecture/steps-0001-0005-registration-design.md, sections
-- 2.1-2.5 and Developer 4): status starts at 'pending_verification',
-- terms_version is stored with the account, verification/recovery tokens
-- are stored only as SHA-256 hashes with expiry and used/superseded marks.
-- Login columns (lockout_level, last_failed_login_at, device_label limit)
-- follow docs/architecture/steps-0006-0010-login-design.md, section 2.8;
-- trusted devices follow section 7.1 of the same design (the Security
-- return-cycle fix for victim lockout).
--
-- Platform-level module: one person, one lifetime account; there is no
-- tenant_id here (tenant membership lives in tenant/rbac), so tenant RLS
-- does not apply. Like chat_kill_switches, these tables are reachable only
-- through the identity service path, never directly from user APIs; the
-- database role separation that enforces that is server/coordinator work
-- and is not claimed by this migration. Registration and login lookups
-- also happen before any account context exists, so an account-scoped RLS
-- policy would break the very flows this schema serves.
--
-- Secrets: password_hash is the scrypt string (parameters embedded);
-- every token/code column holds only the lowercase hex SHA-256 of the
-- opaque value. Plaintext never reaches this schema.
BEGIN;

CREATE TABLE identity_accounts (
  id                    TEXT PRIMARY KEY,
  -- Normalized form only: trimmed + lowercased by the service (design 2.1);
  -- the check refuses anything else, so the unique index below is an index
  -- on the normalized email. Plus-tags and dots are NOT stripped.
  email                 TEXT NOT NULL
                        CHECK (email = lower(btrim(email)))
                        CHECK (char_length(email) BETWEEN 3 AND 254)
                        CHECK (email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  phone                 TEXT
                        CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),  -- normalized E.164
  handle                TEXT NOT NULL
                        CHECK (handle ~ '^[a-z][a-z0-9_]{2,29}$'),  -- normalized
  password_hash         TEXT NOT NULL
                        CHECK (password_hash LIKE 'scrypt$%'),
  status                TEXT NOT NULL DEFAULT 'pending_verification'
                        CHECK (status IN ('pending_verification', 'active', 'closed')),
  email_verified        BOOLEAN NOT NULL DEFAULT false,
  verification_level    TEXT NOT NULL DEFAULT 'none'
                        CHECK (verification_level IN ('none', 'contact', 'document', 'enhanced')),
  date_of_birth         DATE NOT NULL,  -- private field, never in public profile
  terms_version         TEXT NOT NULL
                        CHECK (char_length(terms_version) BETWEEN 1 AND 64),
  failed_login_attempts INTEGER NOT NULL DEFAULT 0
                        CHECK (failed_login_attempts >= 0),
  locked_until          TIMESTAMPTZ,
  -- Login lock escalation + failure window (login design 2.8): mirrors
  -- types.ts lockoutLevel / lastFailedLoginAt, which the service and
  -- repository already stand on. lockout_level counts consecutive lockouts
  -- since the last success and drives the growing lock duration;
  -- last_failed_login_at is the last counted failure, and failures older
  -- than the configured window expire. Both reset on a successful login.
  lockout_level         INTEGER NOT NULL DEFAULT 0
                        CHECK (lockout_level >= 0),
  last_failed_login_at  TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at             TIMESTAMPTZ,
  -- A verified email cannot still be waiting for verification (design 2.4).
  CHECK (NOT (email_verified AND status = 'pending_verification')),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
-- Uniqueness at the database level, not only in the service, so two
-- concurrent registrations cannot both win (design 2.1); the service maps
-- a unique violation to the same enumeration-safe answer as a duplicate.
CREATE UNIQUE INDEX identity_accounts_email_unique_idx
  ON identity_accounts (email);
CREATE UNIQUE INDEX identity_accounts_phone_unique_idx
  ON identity_accounts (phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX identity_accounts_handle_unique_idx
  ON identity_accounts (handle);

CREATE TABLE identity_profiles (
  account_id   TEXT PRIMARY KEY
               REFERENCES identity_accounts(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  bio          TEXT NOT NULL DEFAULT '' CHECK (char_length(bio) <= 2000),
  locale       TEXT NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn', 'en')),
  -- NULL = no photo (UI shows name initials, never a fake photo). Otherwise
  -- https only, no embedded credentials, bounded length (design 2.8);
  -- scheme/host policy beyond this is enforced in validation.ts.
  avatar_url   TEXT
               CHECK (avatar_url IS NULL OR (
                 char_length(avatar_url) BETWEEN 9 AND 2048
                 AND avatar_url LIKE 'https://%'
                 AND avatar_url !~ '^https://[^/]*@'
               )),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE identity_contacts (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL
             REFERENCES identity_accounts(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('email', 'phone')),
  value      TEXT NOT NULL,  -- normalized, same rules as the account columns
  verified   BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((kind = 'email' AND value = lower(btrim(value))
          AND char_length(value) BETWEEN 3 AND 254)
      OR (kind = 'phone' AND value ~ '^\+[1-9][0-9]{7,14}$'))
);
-- A contact value belongs to exactly one account across the platform.
CREATE UNIQUE INDEX identity_contacts_kind_value_unique_idx
  ON identity_contacts (kind, value);
CREATE INDEX identity_contacts_account_idx
  ON identity_contacts (account_id);

CREATE TABLE identity_sessions (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL
               REFERENCES identity_accounts(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  -- Bounded to the service's truncation (login design 2.8): service.ts
  -- slices deviceLabel to 120 chars before storing, so the column refuses
  -- anything longer instead of silently carrying a different limit.
  device_label TEXT NOT NULL DEFAULT '' CHECK (char_length(device_label) <= 120),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  CHECK (expires_at > created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE UNIQUE INDEX identity_sessions_token_hash_unique_idx
  ON identity_sessions (token_hash);
CREATE INDEX identity_sessions_account_live_idx
  ON identity_sessions (account_id) WHERE revoked_at IS NULL;
CREATE INDEX identity_sessions_expires_idx
  ON identity_sessions (expires_at) WHERE revoked_at IS NULL;

-- Trusted devices (login design 7.1): issued only after a successful
-- password proof, so a lock triggered by someone else's failed attempts
-- cannot keep the account owner out of a device they already proved.
-- Only the SHA-256 hash of the opaque token is stored, never the token
-- itself. The token alone is NOT a login: it grants no session and no
-- access by itself -- the password is still required on every login.
-- Its one effect is a lock exemption: a live record matching the
-- presented token for the SAME account means the lock does not block
-- that attempt (a correct password then enters and clears the failure
-- count; a wrong password still counts and answers AUTH_INVALID).
-- Another account's token, an expired token and a revoked token grant
-- nothing and reveal nothing. Service rules (design 7.1): rotate on
-- every successful login (revoke the presented record, issue a new
-- one), cap live records per account by revoking the oldest, and
-- revoke all of them on password reset and on account closure.
-- Expiry comes from the trustedDeviceTtlMs config; expiry cannot be
-- part of the live-index predicate (now() is not immutable), so the
-- service checks expires_at when matching.
CREATE TABLE identity_trusted_devices (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL
               REFERENCES identity_accounts(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  -- Same 120-char bound as the service truncation and identity_sessions.
  device_label TEXT NOT NULL DEFAULT '' CHECK (char_length(device_label) <= 120),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  CHECK (expires_at > created_at),
  CHECK (last_used_at IS NULL OR last_used_at >= created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE UNIQUE INDEX identity_trusted_devices_token_hash_unique_idx
  ON identity_trusted_devices (token_hash);
-- Live records per account: the lock-exemption match, the per-account
-- cap and oldest-first eviction all read through this index.
CREATE INDEX identity_trusted_devices_account_live_idx
  ON identity_trusted_devices (account_id) WHERE revoked_at IS NULL;

-- Email verification tokens (design 2.3): hash only, expiry, one use,
-- superseded when a newer token is issued. All failure states look the
-- same to the caller; the marks here are for the service, not the answer.
CREATE TABLE identity_email_verifications (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL
                REFERENCES identity_accounts(id) ON DELETE CASCADE,
  email         TEXT NOT NULL  -- normalized address the token was sent to
                CHECK (email = lower(btrim(email)))
                CHECK (char_length(email) BETWEEN 3 AND 254),
  token_hash    TEXT NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  used_at       TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ,
  CHECK (expires_at > created_at),
  CHECK (used_at IS NULL OR superseded_at IS NULL),
  CHECK (used_at IS NULL OR used_at >= created_at),
  CHECK (superseded_at IS NULL OR superseded_at >= created_at)
);
CREATE UNIQUE INDEX identity_email_verifications_token_hash_unique_idx
  ON identity_email_verifications (token_hash);
-- One live token per account, enforced by the database. Expiry cannot be
-- part of the predicate (now() is not immutable), so an expired-but-unmarked
-- row still occupies the slot: the service must supersede before issuing a
-- new token, which is exactly the design's resend rule (2.3).
CREATE UNIQUE INDEX identity_email_verifications_one_live_idx
  ON identity_email_verifications (account_id)
  WHERE used_at IS NULL AND superseded_at IS NULL;
CREATE INDEX identity_email_verifications_account_idx
  ON identity_email_verifications (account_id, created_at);

-- Password recovery tokens: same discipline (design 2.5). invalidated_at
-- marks tokens killed without use (a newer request, or a completed reset
-- invalidating the rest); used_at marks the one that actually reset.
CREATE TABLE identity_recovery_tokens (
  id             TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL
                 REFERENCES identity_accounts(id) ON DELETE CASCADE,
  token_hash     TEXT NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  used_at        TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  CHECK (expires_at > created_at),
  CHECK (used_at IS NULL OR invalidated_at IS NULL),
  CHECK (used_at IS NULL OR used_at >= created_at),
  CHECK (invalidated_at IS NULL OR invalidated_at >= created_at)
);
CREATE UNIQUE INDEX identity_recovery_tokens_token_hash_unique_idx
  ON identity_recovery_tokens (token_hash);
CREATE UNIQUE INDEX identity_recovery_tokens_one_live_idx
  ON identity_recovery_tokens (account_id)
  WHERE used_at IS NULL AND invalidated_at IS NULL;
CREATE INDEX identity_recovery_tokens_account_idx
  ON identity_recovery_tokens (account_id, created_at);

CREATE TABLE identity_backup_codes (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL
             REFERENCES identity_accounts(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at    TIMESTAMPTZ,
  CHECK (used_at IS NULL OR used_at >= created_at)
);
CREATE UNIQUE INDEX identity_backup_codes_account_code_unique_idx
  ON identity_backup_codes (account_id, code_hash);
CREATE INDEX identity_backup_codes_account_live_idx
  ON identity_backup_codes (account_id) WHERE used_at IS NULL;

CREATE TABLE identity_verification_requests (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL
                  REFERENCES identity_accounts(id) ON DELETE CASCADE,
  requested_level TEXT NOT NULL
                  CHECK (requested_level IN ('contact', 'document', 'enhanced')),
  evidence_ref    TEXT NOT NULL CHECK (char_length(evidence_ref) BETWEEN 1 AND 2048),
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX identity_verification_requests_account_idx
  ON identity_verification_requests (account_id, created_at);
CREATE INDEX identity_verification_requests_pending_idx
  ON identity_verification_requests (created_at) WHERE status = 'pending';

COMMIT;

-- Identity 0007: passkey credentials + WebAuthn challenges
-- (passkey design, steps 0016-0020, section 2.9). The schedule names
-- passkey_credentials / webauthn_challenges carry the identity_ prefix
-- every identity table uses. Only the COSE public key is stored: there
-- is no column that could hold a private key or biometric data, by
-- design. Challenges are stored only as SHA-256 hashes, like every
-- other token in this module.
--
-- Platform-level module, no tenant RLS (same reasoning as 0001):
-- registration/authentication lookups happen before any tenant or
-- account context exists. Reachable only through the identity service
-- path; database role separation is coordinator/server work and is
-- not claimed by this migration.
BEGIN;

CREATE TABLE identity_passkey_credentials (
  id                 TEXT PRIMARY KEY,
  account_id         TEXT NOT NULL
                     REFERENCES identity_accounts (id) ON DELETE CASCADE,
  -- WebAuthn credential id, unpadded base64url (16-1023 raw bytes).
  -- Globally unique: one credential belongs to exactly one account,
  -- live or revoked, so another account can never claim it.
  credential_id      TEXT NOT NULL
                     CHECK (credential_id ~ '^[A-Za-z0-9_-]+$')
                     CHECK (char_length(credential_id) BETWEEN 22 AND 1364),
  -- Per-account random user handle, unpadded base64url; never PII.
  user_handle        TEXT NOT NULL
                     CHECK (user_handle ~ '^[A-Za-z0-9_-]+$')
                     CHECK (char_length(user_handle) BETWEEN 1 AND 86),
  -- COSE_Key bytes exactly as attested. Public key only.
  public_key_cose    BYTEA NOT NULL
                     CHECK (octet_length(public_key_cose) BETWEEN 1 AND 1024),
  cose_alg           INTEGER NOT NULL
                     CHECK (cose_alg IN (-7, -8)),  -- ES256, EdDSA only
  sign_count         BIGINT NOT NULL DEFAULT 0
                     CHECK (sign_count >= 0 AND sign_count <= 4294967295),
  transports         TEXT[] NOT NULL DEFAULT '{}',
  aaguid             TEXT NOT NULL
                     CHECK (aaguid ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  backup_eligible    BOOLEAN NOT NULL DEFAULT false,
  backup_state       BOOLEAN NOT NULL DEFAULT false,
  label              TEXT NOT NULL
                     CHECK (char_length(label) BETWEEN 1 AND 120),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at       TIMESTAMPTZ
                     CHECK (last_used_at IS NULL OR last_used_at >= created_at),
  revoked_at         TIMESTAMPTZ
                     CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  clone_suspected_at TIMESTAMPTZ
                     CHECK (clone_suspected_at IS NULL
                            OR clone_suspected_at >= created_at)
);
CREATE UNIQUE INDEX identity_passkey_credentials_credential_unique_idx
  ON identity_passkey_credentials (credential_id);
-- Live credentials per account: list, cap count and excludeCredentials.
CREATE INDEX identity_passkey_credentials_account_live_idx
  ON identity_passkey_credentials (account_id, created_at DESC)
  WHERE revoked_at IS NULL;

CREATE TABLE identity_webauthn_challenges (
  id             TEXT PRIMARY KEY,
  -- SHA-256 of the raw challenge bytes, lowercase hex; the challenge
  -- value itself never reaches storage.
  challenge_hash TEXT NOT NULL
                 CHECK (challenge_hash ~ '^[0-9a-f]{64}$'),
  purpose        TEXT NOT NULL
                 CHECK (purpose IN ('registration', 'authentication')),
  -- Registration challenges are bound to the account and carry the
  -- user handle issued in options; authentication challenges are
  -- usernameless and carry neither.
  account_id     TEXT REFERENCES identity_accounts (id) ON DELETE CASCADE,
  user_handle    TEXT
                 CHECK (user_handle IS NULL
                        OR (user_handle ~ '^[A-Za-z0-9_-]+$'
                            AND char_length(user_handle) BETWEEN 1 AND 86)),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  used_at        TIMESTAMPTZ,
  CHECK (expires_at > created_at),
  CHECK (used_at IS NULL OR used_at >= created_at),
  CHECK ((purpose = 'registration') = (account_id IS NOT NULL)),
  CHECK ((purpose = 'registration') = (user_handle IS NOT NULL))
);
CREATE UNIQUE INDEX identity_webauthn_challenges_hash_unique_idx
  ON identity_webauthn_challenges (challenge_hash);
-- Bounded expired-challenge cleanup on insert.
CREATE INDEX identity_webauthn_challenges_expires_idx
  ON identity_webauthn_challenges (expires_at);
-- Oldest-first eviction beyond the stored-challenge cap.
CREATE INDEX identity_webauthn_challenges_created_idx
  ON identity_webauthn_challenges (created_at DESC, id DESC);

-- Per-account user handle, reserved atomically at first registration
-- options so overlapping first registrations issue exactly one handle
-- (design 2.3). Random bytes, base64url; never PII, never the
-- account id.
CREATE TABLE identity_passkey_user_handles (
  account_id  TEXT PRIMARY KEY
              REFERENCES identity_accounts (id) ON DELETE CASCADE,
  user_handle TEXT NOT NULL
              CHECK (user_handle ~ '^[A-Za-z0-9_-]+$')
              CHECK (char_length(user_handle) BETWEEN 1 AND 86),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX identity_passkey_user_handles_handle_unique_idx
  ON identity_passkey_user_handles (user_handle);

COMMIT;

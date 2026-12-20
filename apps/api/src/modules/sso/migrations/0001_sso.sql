-- SSO ("Login with platform" for third-party sites). PostgreSQL.
-- Mirrors service.js/store.js. Codes, tokens and client secrets are stored
-- ONLY as SHA-256 hex digests (64 chars); plaintext never reaches the DB.
-- No password column exists anywhere in this schema, by design.
BEGIN;

CREATE TABLE sso_clients (
  client_id     TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL,
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  client_type   TEXT NOT NULL CHECK (client_type IN ('confidential', 'public')),
  secret_hash   TEXT CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  redirect_uris JSONB NOT NULL CHECK (jsonb_typeof(redirect_uris) = 'array'
                                      AND jsonb_array_length(redirect_uris) BETWEEN 1 AND 10),
  allowed_scopes TEXT[] NOT NULL CHECK (allowed_scopes <@ ARRAY['openid','profile','email','offline_access']
                                        AND 'openid' = ANY (allowed_scopes)),
  homepage_url  TEXT,
  logo_url      TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Confidential clients must have a secret hash; public clients must not.
  CHECK ((client_type = 'confidential') = (secret_hash IS NOT NULL))
);
CREATE INDEX sso_clients_owner_idx ON sso_clients (owner_id);

CREATE TABLE sso_authorization_codes (
  code_hash      TEXT PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  client_id      TEXT NOT NULL REFERENCES sso_clients(client_id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL,
  redirect_uri   TEXT NOT NULL,  -- exact-match target bound at authorize time
  scopes         TEXT[] NOT NULL CHECK (scopes <@ ARRAY['openid','profile','email','offline_access']),
  nonce          TEXT,
  code_challenge TEXT NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),  -- PKCE S256, mandatory
  family_id      TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  used_at        TIMESTAMPTZ,    -- single-use; replay revokes the family
  revoked_at     TIMESTAMPTZ,    -- SEC-10: consent revoke / client disable /
                                 -- scope or redirect narrowing kills unused codes
  revoke_reason  TEXT,
  CHECK (expires_at > created_at)
);
CREATE INDEX sso_codes_client_idx ON sso_authorization_codes (client_id);
CREATE INDEX sso_codes_expires_idx ON sso_authorization_codes (expires_at) WHERE used_at IS NULL;

CREATE TABLE sso_consents (
  user_id    TEXT NOT NULL,
  client_id  TEXT NOT NULL REFERENCES sso_clients(client_id) ON DELETE CASCADE,
  scopes     TEXT[] NOT NULL CHECK (scopes <@ ARRAY['openid','profile','email','offline_access']
                                    AND 'openid' = ANY (scopes)),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Consent expires: per-scope expiry map (scope -> ISO timestamp) plus the
  -- latest of them. A scope past its expiry needs fresh user consent.
  scope_expires_at JSONB NOT NULL DEFAULT '{}'::jsonb
                CHECK (jsonb_typeof(scope_expires_at) = 'object'),
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK (expires_at > granted_at),
  PRIMARY KEY (user_id, client_id)
);

CREATE TABLE sso_tokens (
  token_hash        TEXT PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  kind              TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id         TEXT NOT NULL REFERENCES sso_clients(client_id) ON DELETE CASCADE,
  user_id           TEXT NOT NULL,
  scopes            TEXT[] NOT NULL CHECK (scopes <@ ARRAY['openid','profile','email','offline_access']),
  nonce             TEXT,
  family_id         TEXT NOT NULL,
  family_expires_at TIMESTAMPTZ NOT NULL,  -- absolute cap across refresh rotations
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ NOT NULL,
  revoked_at        TIMESTAMPTZ,
  revoke_reason     TEXT CHECK (revoke_reason IN (
                      'revoked', 'rotated', 'code_replay', 'refresh_reuse',
                      'consent_revoked', 'client_disabled', 'scope_narrowed')),
  replaced_by_hash  TEXT CHECK (replaced_by_hash ~ '^[0-9a-f]{64}$'),
  CHECK (expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  -- Only a rotated refresh token points at a successor.
  CHECK (replaced_by_hash IS NULL OR (kind = 'refresh' AND revoke_reason = 'rotated'))
);
CREATE INDEX sso_tokens_family_idx ON sso_tokens (family_id);
CREATE INDEX sso_tokens_user_client_idx ON sso_tokens (user_id, client_id) WHERE revoked_at IS NULL;
CREATE INDEX sso_tokens_expires_idx ON sso_tokens (expires_at) WHERE revoked_at IS NULL;

CREATE TABLE sso_audit_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type       TEXT NOT NULL CHECK (type IN (
               'client_registered', 'client_updated', 'client_secret_rotated',
               'client_disabled', 'client_enabled', 'consent_granted',
               'consent_revoked', 'authorize_denied', 'code_issued',
               'code_exchanged', 'code_replay_detected', 'token_refreshed',
               'refresh_reuse_detected', 'token_revoked')),
  user_id    TEXT,
  client_id  TEXT,
  detail     JSONB NOT NULL DEFAULT '{}'::jsonb,  -- never codes/tokens/secrets/hashes
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sso_audit_client_idx ON sso_audit_log (client_id, created_at);

COMMIT;

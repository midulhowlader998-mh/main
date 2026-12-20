-- Identity 0005 (Wave 23): MFA login challenges (SEC-35), identity
-- kill-switch history, and the terms registry tables.
--
-- SEC-35: an MFA-enabled account no longer gets a session from the
-- password alone. The password step mints a short-lived challenge
-- (only its SHA-256 hash rests here); the session is issued only
-- when a TOTP/backup factor spends the challenge atomically.
--
-- Kill switch: identity was the last of the 39 modules without one.
-- Flags module/registration/recovery; deliberately no login flag —
-- a freeze must never lock existing users (or the operator) out.
--
-- Terms registry: the Wave 22 registry design
-- (apps/api/src/server/terms-registry.js TERMS_REGISTRY_SQL) applied
-- here, seeded with the "v1" version clients already send, marked
-- placeholder = true with no content_ref because no approved legal
-- text exists yet. A placeholder consent record can never later be
-- read as agreement to approved text.
--
-- RLS classification: identity_mfa_challenges follows the other
-- identity account tables (platform-level, no tenant_id, reached
-- only through the identity service — see migrations README).
-- Kill-switch history and both terms tables are platform-global ops
-- data: ENABLE+FORCE row level security with NO policy is the
-- deny-all classification; service/BYPASSRLS role only, which is
-- how the module's postgres adapter already connects.
BEGIN;

CREATE TABLE identity_mfa_challenges (
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL
                   REFERENCES identity_accounts(id) ON DELETE CASCADE,
  token_hash       TEXT NOT NULL UNIQUE
                   CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  device_label     TEXT NOT NULL CHECK (char_length(device_label) <= 120),
  remember_me      BOOLEAN NOT NULL DEFAULT false,
  trusted          BOOLEAN NOT NULL DEFAULT false,
  failed_attempts  INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  created_at       TIMESTAMPTZ NOT NULL,
  expires_at       TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at),
  used_at          TIMESTAMPTZ,
  invalidated_at   TIMESTAMPTZ,
  CHECK (used_at IS NULL OR invalidated_at IS NULL)
);
CREATE INDEX identity_mfa_challenges_account_live_idx
  ON identity_mfa_challenges (account_id)
  WHERE used_at IS NULL AND invalidated_at IS NULL;

CREATE TABLE identity_kill_switch_history (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag       TEXT NOT NULL CHECK (flag IN ('module','registration','recovery')),
  value      BOOLEAN NOT NULL,
  actor_id   TEXT NOT NULL CHECK (char_length(btrim(actor_id)) > 0),
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX identity_kill_switch_flag_idx
  ON identity_kill_switch_history (flag, id DESC);
ALTER TABLE identity_kill_switch_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_kill_switch_history FORCE ROW LEVEL SECURITY;

CREATE TABLE platform_terms_versions (
  version        TEXT PRIMARY KEY
                 CHECK (char_length(btrim(version)) BETWEEN 1 AND 64),
  status         TEXT NOT NULL CHECK (status IN ('draft','effective','retired')),
  content_ref    TEXT,
  placeholder    BOOLEAN NOT NULL DEFAULT true,
  effective_from TIMESTAMPTZ,
  accepted_until TIMESTAMPTZ,
  registered_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  retired_at     TIMESTAMPTZ,
  CHECK (placeholder OR content_ref IS NOT NULL)
);
CREATE UNIQUE INDEX platform_terms_one_effective
  ON platform_terms_versions (status) WHERE status = 'effective';
CREATE TABLE platform_terms_acceptances (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  TEXT NOT NULL CHECK (char_length(btrim(account_id)) > 0),
  version     TEXT NOT NULL REFERENCES platform_terms_versions (version),
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source      TEXT NOT NULL DEFAULT 'registration',
  placeholder BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX platform_terms_acceptances_account_idx
  ON platform_terms_acceptances (account_id, id DESC);
ALTER TABLE platform_terms_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_terms_acceptances FORCE ROW LEVEL SECURITY;

-- The version clients already consent to, honestly a placeholder:
-- no approved legal text is attached (content_ref NULL).
INSERT INTO platform_terms_versions
  (version, status, content_ref, placeholder, effective_from)
VALUES ('v1', 'effective', NULL, true, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;

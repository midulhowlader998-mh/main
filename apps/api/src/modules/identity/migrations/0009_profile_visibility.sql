-- Profile visibility, versioning and audit (steps 51-55).
-- identity_profiles gains per-field visibility and an optimistic-
-- concurrency version; name-change history, update attempts (rate
-- budget reserved before work) and an audit outbox (field NAMES
-- only, never bio/name values) land as new tables.
-- Existing display_name/bio length CHECKs are deliberately not
-- tightened here: old rows may exceed the new service limits and a
-- migration must not fail on them. The service enforces 80/500 code
-- points on every new write.
-- New tables: RLS enable+force with no app-role policy, so the app
-- role fails closed; the identity service connection is the only
-- path. GRANT/role separation is host wiring, not claimed here.
BEGIN;

ALTER TABLE identity_profiles
  ADD COLUMN bio_visibility TEXT NOT NULL DEFAULT 'public'
    CHECK (bio_visibility IN ('public', 'members', 'private')),
  ADD COLUMN locale_visibility TEXT NOT NULL DEFAULT 'private'
    CHECK (locale_visibility IN ('public', 'members', 'private')),
  ADD COLUMN avatar_visibility TEXT NOT NULL DEFAULT 'public'
    CHECK (avatar_visibility IN ('public', 'members', 'private')),
  ADD COLUMN version INTEGER NOT NULL DEFAULT 1
    CHECK (version >= 1);

CREATE TABLE identity_profile_name_changes (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL
             REFERENCES identity_accounts(id) ON DELETE CASCADE,
  changed_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX identity_profile_name_changes_account_idx
  ON identity_profile_name_changes (account_id, changed_at);

CREATE TABLE identity_profile_update_attempts (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id TEXT NOT NULL
             REFERENCES identity_accounts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX identity_profile_update_attempts_account_idx
  ON identity_profile_update_attempts (account_id, created_at);

CREATE TABLE identity_profile_audit_outbox (
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL
                   REFERENCES identity_accounts(id) ON DELETE CASCADE,
  actor_account_id TEXT NOT NULL,
  event            TEXT NOT NULL
                   CHECK (event IN ('profile.updated', 'profile.admin_viewed')),
  changed_fields   JSONB NOT NULL DEFAULT '[]'::jsonb
                   CHECK (jsonb_typeof(changed_fields) = 'array'),
  version_before   INTEGER CHECK (version_before IS NULL OR version_before >= 0),
  version_after    INTEGER CHECK (version_after IS NULL OR version_after >= 0),
  created_at       TIMESTAMPTZ NOT NULL,
  delivered_at     TIMESTAMPTZ
                   CHECK (delivered_at IS NULL OR delivered_at >= created_at)
);
CREATE INDEX identity_profile_audit_outbox_account_idx
  ON identity_profile_audit_outbox (account_id, created_at);
CREATE INDEX identity_profile_audit_outbox_undelivered_idx
  ON identity_profile_audit_outbox (created_at) WHERE delivered_at IS NULL;

ALTER TABLE identity_profile_name_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_profile_name_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_profile_update_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_profile_update_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_profile_audit_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_profile_audit_outbox FORCE ROW LEVEL SECURITY;

COMMIT;

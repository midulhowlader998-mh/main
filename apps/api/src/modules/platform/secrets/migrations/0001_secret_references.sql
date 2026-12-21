-- Steps 196-200: secret protection. References to vault-held values
-- (never the values themselves) and an access log that records use
-- only. There is deliberately no value column anywhere in this
-- schema: a value cannot be stored, logged or leaked from here.
CREATE TABLE IF NOT EXISTS secret_references (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (name ~ '^[A-Z][A-Z0-9_]{2,80}$'),
  environment text NOT NULL CHECK (environment IN
    ('production', 'staging', 'development', 'test')),
  service text NOT NULL CHECK (service ~ '^[a-z][a-z0-9-]{1,60}$'),
  -- The reference names its own environment/service/name, so one
  -- environment's reference cannot be installed in another.
  vault_ref text NOT NULL CHECK (
    vault_ref = 'vault://' || environment || '/' || service
      || '/' || name),
  state text NOT NULL DEFAULT 'registered' CHECK (state IN
    ('registered', 'configured', 'missing', 'vault_unavailable',
     'rotation_incomplete', 'degraded', 'verify_failed',
     'rotation_unverified')),
  current_version text
    CHECK (current_version ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  previous_version text
    CHECK (previous_version ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  rotation_new_version text
    CHECK (rotation_new_version ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  rotation_emergency boolean NOT NULL DEFAULT false,
  old_revoked_at timestamptz,
  last_rotated_at timestamptz,
  last_access_at timestamptz,
  alert boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, environment),
  -- A completed rotation (last_rotated_at set after a previous
  -- version existed) must have a recorded revocation of the old.
  CHECK (previous_version IS NULL OR old_revoked_at IS NOT NULL),
  CHECK (current_version IS NULL OR previous_version IS NULL
         OR current_version <> previous_version)
);

CREATE TABLE IF NOT EXISTS secret_access_log (
  id uuid PRIMARY KEY,
  secret_name text
    CHECK (secret_name ~ '^[A-Z][A-Z0-9_]{2,80}$'),
  environment text CHECK (environment IN
    ('production', 'staging', 'development', 'test')),
  actor_id text NOT NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN
    ('platform_admin', 'security_auditor', 'architect',
     'server_module')),
  purpose text NOT NULL CHECK (char_length(purpose) BETWEEN 1 AND 80),
  outcome text NOT NULL CHECK (outcome IN
    ('granted', 'denied', 'not_configured', 'missing',
     'vault_unavailable', 'environment_reuse_blocked', 'clean',
     'findings', 'completed', 'rotation_incomplete', 'degraded',
     'verify_failed', 'rotation_unverified')),
  version text CHECK (version ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now()
  -- No value, hash-of-value, or free-text detail column by design.
);

CREATE INDEX IF NOT EXISTS secret_references_state_idx
  ON secret_references (state, environment);
CREATE INDEX IF NOT EXISTS secret_access_log_secret_idx
  ON secret_access_log (secret_name, environment, created_at DESC);
CREATE INDEX IF NOT EXISTS secret_access_log_actor_idx
  ON secret_access_log (actor_id, created_at DESC);

-- Platform service data: RLS forced, no permissive policy for the
-- app role (tenant/member sessions can read nothing here); only the
-- platform service role writes and the admin/security read paths go
-- through the service layer, which never selects a value because
-- none exists in these tables.
ALTER TABLE secret_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE secret_references FORCE ROW LEVEL SECURITY;
ALTER TABLE secret_access_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE secret_access_log FORCE ROW LEVEL SECURITY;

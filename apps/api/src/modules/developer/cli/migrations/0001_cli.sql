-- Steps 566-570 CLI. NOT applied to any live database by this change.
-- Raw CLI keys and device codes have no column anywhere: hashes only.
-- Scopes are a closed catalog; wildcards are rejected in the database too.
-- Profiles hold no secret values: only the environment variable name.
CREATE TABLE cli_api_keys (
  tenant_id text NOT NULL, id text NOT NULL, developer_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  prefix text NOT NULL,
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) >= 1
    AND scopes <@ ARRAY['identity.read','project.read','project.write',
      'submission.create','submission.read','submission.withdraw',
      'session.read','session.revoke','config.read','config.write']::text[]),
  rate_limit integer NOT NULL CHECK (rate_limit BETWEEN 1 AND 10000),
  rate_window_sec integer NOT NULL CHECK (rate_window_sec BETWEEN 1 AND 86400),
  idempotency_key text,
  expires_at timestamptz, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (key_hash)
);
CREATE UNIQUE INDEX cli_api_keys_idempotency
  ON cli_api_keys (tenant_id, developer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND revoked_at IS NULL;
CREATE TABLE cli_device_sessions (
  tenant_id text NOT NULL, id text NOT NULL,
  device_name text NOT NULL CHECK (char_length(device_name) BETWEEN 1 AND 80),
  device_code_hash text NOT NULL CHECK (device_code_hash ~ '^[0-9a-f]{64}$'),
  user_code_hash text NOT NULL CHECK (user_code_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) >= 1
    AND scopes <@ ARRAY['identity.read','project.read','project.write',
      'submission.create','submission.read','submission.withdraw',
      'session.read','session.revoke','config.read','config.write']::text[]),
  state text NOT NULL CHECK (state IN ('pending','approved','denied','consumed','expired')),
  developer_id text, polls integer NOT NULL DEFAULT 0 CHECK (polls >= 0),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (state NOT IN ('approved','consumed') OR developer_id IS NOT NULL),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (device_code_hash), UNIQUE (user_code_hash)
);
CREATE TABLE cli_profiles (
  tenant_id text NOT NULL, developer_id text NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z][a-z0-9-]{2,63}$'),
  base_url text CHECK (base_url IS NULL OR base_url LIKE 'https://%'),
  locale text NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  format text NOT NULL DEFAULT 'text' CHECK (format IN ('text','json','table')),
  api_key_env text NOT NULL DEFAULT 'MAIN_CLI_API_KEY'
    CHECK (api_key_env ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  tenant_slug text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, developer_id, name)
);
CREATE TABLE cli_projects (
  tenant_id text NOT NULL, id text NOT NULL, developer_id text NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z][a-z0-9-]{2,63}$'),
  type text NOT NULL CHECK (type IN ('theme','plugin')),
  manifest jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, developer_id, name)
);
CREATE TABLE cli_packages (
  tenant_id text NOT NULL, id text NOT NULL, developer_id text NOT NULL,
  project_id text NOT NULL,
  name text NOT NULL, version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
  type text NOT NULL CHECK (type IN ('theme','plugin')),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  files jsonb NOT NULL, excluded jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_bytes bigint NOT NULL CHECK (total_bytes >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, developer_id, digest)
);
CREATE TABLE cli_submissions (
  tenant_id text NOT NULL, id text NOT NULL, developer_id text NOT NULL,
  package_id text NOT NULL, name text NOT NULL, version text NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN
    ('submitted','in_review','approved','rejected','withdrawn')),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX cli_submissions_idempotency
  ON cli_submissions (tenant_id, developer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE cli_command_runs (
  tenant_id text NOT NULL, seq bigint NOT NULL, developer_id text, key_id text,
  command text, scope text,
  outcome text NOT NULL CHECK (outcome IN ('ok','error','denied','rate_limited')),
  reason text, exit_code integer NOT NULL, dry_run boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE cli_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE cli_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE cli_api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY cli_api_keys_tenant ON cli_api_keys
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cli_device_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE cli_device_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY cli_device_sessions_tenant ON cli_device_sessions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cli_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE cli_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY cli_profiles_tenant ON cli_profiles
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cli_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE cli_projects FORCE ROW LEVEL SECURITY;
CREATE POLICY cli_projects_tenant ON cli_projects
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cli_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE cli_packages FORCE ROW LEVEL SECURITY;
CREATE POLICY cli_packages_tenant ON cli_packages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cli_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE cli_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY cli_submissions_tenant ON cli_submissions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cli_command_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE cli_command_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY cli_command_runs_tenant ON cli_command_runs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cli_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE cli_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY cli_audit_tenant ON cli_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

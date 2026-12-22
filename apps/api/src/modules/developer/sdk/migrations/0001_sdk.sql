-- Steps 561-565 SDK. NOT applied to any live database by this change.
-- Raw API keys have no column anywhere: only the SHA-256 hash is stored.
-- Scopes are a closed catalog; wildcards are rejected in the database too.
CREATE TABLE sdk_api_keys (
  tenant_id text NOT NULL, id text NOT NULL, developer_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  prefix text NOT NULL,
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) >= 1
    AND scopes <@ ARRAY['identity.read','site.read','content.read',
                        'capability.invoke','webhook.verify']::text[]),
  rate_limit integer NOT NULL CHECK (rate_limit BETWEEN 1 AND 10000),
  rate_window_sec integer NOT NULL CHECK (rate_window_sec BETWEEN 1 AND 86400),
  idempotency_key text,
  expires_at timestamptz, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (key_hash)
);
CREATE UNIQUE INDEX sdk_api_keys_idempotency
  ON sdk_api_keys (tenant_id, developer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND revoked_at IS NULL;
CREATE TABLE sdk_releases (
  tenant_id text NOT NULL, version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
  state text NOT NULL CHECK (state IN ('draft','approved','published','yanked')),
  breaking boolean NOT NULL DEFAULT false,
  changelog_bn text NOT NULL, changelog_en text NOT NULL,
  drafted_by text NOT NULL, approved_by text, yank_reason text,
  CHECK (state <> 'approved' OR approved_by IS NOT NULL),
  CHECK (approved_by IS NULL OR approved_by <> drafted_by),
  CHECK (state <> 'yanked' OR yank_reason IS NOT NULL),
  PRIMARY KEY (tenant_id, version)
);
CREATE TABLE sdk_usage (
  tenant_id text NOT NULL, seq bigint NOT NULL, key_id text,
  endpoint text, scope text,
  outcome text NOT NULL CHECK (outcome IN ('ok','denied','rate_limited')),
  reason text, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE sdk_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE sdk_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE sdk_api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY sdk_api_keys_tenant ON sdk_api_keys
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE sdk_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE sdk_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY sdk_releases_tenant ON sdk_releases
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE sdk_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE sdk_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY sdk_usage_tenant ON sdk_usage
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE sdk_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE sdk_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY sdk_audit_tenant ON sdk_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

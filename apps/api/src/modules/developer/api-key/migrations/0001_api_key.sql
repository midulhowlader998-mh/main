-- Steps 616-620 API keys. NOT applied to any live database by this change.
-- Raw API keys have no column anywhere: only the SHA-256 hash is stored.
-- Display prefix is derived from the hash, never from secret material.
-- Scopes are a closed catalog; wildcards and billing/key-management
-- scopes do not exist. Live keys require an activation reference.
CREATE TABLE api_keys (
  tenant_id text NOT NULL, id text NOT NULL, developer_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  environment text NOT NULL CHECK (environment IN ('test','live')),
  prefix text NOT NULL,
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  rate_limit integer NOT NULL CHECK (rate_limit BETWEEN 1 AND 10000),
  rate_window_sec integer NOT NULL CHECK (rate_window_sec BETWEEN 1 AND 86400),
  ip_allowlist text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(ip_allowlist) <= 20),
  lifetime_days integer NOT NULL CHECK (lifetime_days BETWEEN 1 AND 365),
  live_activation_ref text,
  CHECK (environment <> 'live' OR live_activation_ref IS NOT NULL),
  CHECK (environment <> 'test' OR live_activation_ref IS NULL),
  idempotency_key text,
  rotated_from_id text, rotated_to_id text,
  rotation_grace_until timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz,
  CHECK (expires_at > created_at),
  CHECK (rotation_grace_until IS NULL OR rotated_to_id IS NOT NULL),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (key_hash),
  FOREIGN KEY (tenant_id, rotated_from_id) REFERENCES api_keys (tenant_id, id),
  FOREIGN KEY (tenant_id, rotated_to_id) REFERENCES api_keys (tenant_id, id)
);
CREATE UNIQUE INDEX api_keys_idempotency
  ON api_keys (tenant_id, developer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND revoked_at IS NULL;
CREATE TABLE api_key_scopes (
  tenant_id text NOT NULL, key_id text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('identity.read','site.read',
    'content.read','content.write','orders.read','customers.read',
    'analytics.read','webhooks.manage')),
  PRIMARY KEY (tenant_id, key_id, scope),
  FOREIGN KEY (tenant_id, key_id) REFERENCES api_keys (tenant_id, id)
    ON DELETE CASCADE
);
-- Usage ledger: no raw key, no hash, no raw IP (hashed IP stamp only).
CREATE TABLE api_key_usage (
  tenant_id text, seq bigint NOT NULL, key_id text, prefix text,
  endpoint text, scope text,
  environment text CHECK (environment IN ('test','live')),
  ip_hash text CHECK (ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{16}$'),
  outcome text NOT NULL CHECK (outcome IN ('ok','denied','rate_limited')),
  reason text, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (seq)
);
CREATE TABLE api_key_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL, prefix text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY api_keys_tenant ON api_keys
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE api_key_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_key_scopes FORCE ROW LEVEL SECURITY;
CREATE POLICY api_key_scopes_tenant ON api_key_scopes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE api_key_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_key_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY api_key_usage_tenant ON api_key_usage
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE api_key_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_key_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY api_key_audit_tenant ON api_key_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

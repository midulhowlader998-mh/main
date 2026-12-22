-- Steps 656-660 SSO identity provider. NOT applied to any live database.
-- Raw client secrets, authorization codes and tokens have no column
-- anywhere: only SHA-256 hashes are stored. Redirect URIs are exact
-- https allowlist entries (service validates shape; DB bars fragments
-- and non-https). Scopes are a closed catalog; wildcards and
-- billing/key/admin scopes do not exist. Signed id_tokens are issued
-- only when a signing port is bound; no signing key material lives here.
CREATE TABLE sso_clients (
  tenant_id text NOT NULL, id text NOT NULL, owner_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description text CHECK (description IS NULL
    OR char_length(description) BETWEEN 1 AND 280),
  client_type text NOT NULL CHECK (client_type IN ('confidential','public')),
  redirect_uris text[] NOT NULL
    CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10)
    CHECK (array_to_string(redirect_uris, ' ') NOT LIKE '%#%')
    CHECK (array_to_string(redirect_uris, ' ') NOT LIKE '%*%'),
  scopes text[] NOT NULL
    CHECK (cardinality(scopes) BETWEEN 1 AND 5)
    CHECK (scopes <@ ARRAY['openid','profile','email','phone','offline_access'])
    CHECK ('openid' = ANY (scopes)),
  secret_hash text CHECK (secret_hash IS NULL
    OR secret_hash ~ '^[0-9a-f]{64}$'),
  CHECK ((client_type = 'confidential') = (secret_hash IS NOT NULL)),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','disabled')),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(), disabled_at timestamptz,
  CHECK ((state = 'disabled') = (disabled_at IS NOT NULL)),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX sso_clients_idempotency
  ON sso_clients (tenant_id, owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND state = 'active';
CREATE TABLE sso_authorization_requests (
  tenant_id text NOT NULL, id text NOT NULL, user_id text NOT NULL,
  client_id text NOT NULL, redirect_uri text NOT NULL
    CHECK (redirect_uri LIKE 'https://%' AND redirect_uri NOT LIKE '%#%'),
  scopes text[] NOT NULL
    CHECK (scopes <@ ARRAY['openid','profile','email','phone','offline_access']),
  state_param text NOT NULL CHECK (char_length(state_param) BETWEEN 8 AND 256),
  nonce text NOT NULL CHECK (char_length(nonce) BETWEEN 8 AND 256),
  code_challenge text NOT NULL
    CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43,128}$'),
  code_challenge_method text NOT NULL DEFAULT 'S256'
    CHECK (code_challenge_method = 'S256'),
  age_restricted boolean NOT NULL DEFAULT false,
  CHECK (NOT age_restricted
    OR scopes <@ ARRAY['openid','profile']),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','denied','expired','cancelled')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES sso_clients (tenant_id, id)
);
CREATE TABLE sso_consents (
  tenant_id text NOT NULL, id text NOT NULL, user_id text NOT NULL,
  client_id text NOT NULL,
  scopes text[] NOT NULL
    CHECK (cardinality(scopes) BETWEEN 1 AND 5)
    CHECK (scopes <@ ARRAY['openid','profile','email','phone','offline_access']),
  granted_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES sso_clients (tenant_id, id)
);
CREATE UNIQUE INDEX sso_consents_one_active
  ON sso_consents (tenant_id, user_id, client_id)
  WHERE revoked_at IS NULL;
CREATE TABLE sso_codes (
  tenant_id text NOT NULL, code_hash text NOT NULL
    CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  user_id text NOT NULL, client_id text NOT NULL, consent_id text NOT NULL,
  redirect_uri text NOT NULL
    CHECK (redirect_uri LIKE 'https://%' AND redirect_uri NOT LIKE '%#%'),
  scopes text[] NOT NULL
    CHECK (scopes <@ ARRAY['openid','profile','email','phone','offline_access']),
  code_challenge text NOT NULL
    CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43,128}$'),
  nonce text NOT NULL, family_id text,
  expires_at timestamptz NOT NULL, consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  PRIMARY KEY (code_hash),
  FOREIGN KEY (tenant_id, client_id) REFERENCES sso_clients (tenant_id, id),
  FOREIGN KEY (tenant_id, consent_id) REFERENCES sso_consents (tenant_id, id)
);
CREATE TABLE sso_tokens (
  tenant_id text NOT NULL, id text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('access','refresh')),
  user_id text NOT NULL, client_id text NOT NULL, consent_id text NOT NULL,
  scopes text[] NOT NULL
    CHECK (scopes <@ ARRAY['openid','profile','email','phone','offline_access']),
  CHECK (kind <> 'refresh' OR 'offline_access' = ANY (scopes)),
  family_id text NOT NULL, nonce text,
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz,
  CHECK (expires_at > created_at),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES sso_clients (tenant_id, id),
  FOREIGN KEY (tenant_id, consent_id) REFERENCES sso_consents (tenant_id, id)
);
CREATE TABLE sso_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE sso_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE sso_clients FORCE ROW LEVEL SECURITY;
CREATE POLICY sso_clients_tenant ON sso_clients
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE sso_authorization_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE sso_authorization_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY sso_authorization_requests_tenant
  ON sso_authorization_requests
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE sso_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sso_consents FORCE ROW LEVEL SECURITY;
CREATE POLICY sso_consents_tenant ON sso_consents
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE sso_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sso_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY sso_codes_tenant ON sso_codes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE sso_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE sso_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY sso_tokens_tenant ON sso_tokens
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE sso_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE sso_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY sso_audit_tenant ON sso_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

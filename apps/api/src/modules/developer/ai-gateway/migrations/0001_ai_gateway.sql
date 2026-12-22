-- Steps 626-630 AI gateway. NOT applied to any live database by this change.
-- Raw API keys have no column anywhere: only the SHA-256 hash is stored.
-- Prompt/response text columns hold only opt-in, redacted text for adult
-- subjects; the service never writes them otherwise. Token columns come
-- only from the provider usage echo; no estimated tokens are stored.
CREATE TABLE ai_gateway_api_keys (
  tenant_id text NOT NULL, id text NOT NULL, developer_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  prefix text NOT NULL,
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) >= 1
    AND scopes <@ ARRAY['ai.complete','ai.embed','ai.usage.read']::text[]),
  rate_limit integer NOT NULL CHECK (rate_limit BETWEEN 1 AND 10000),
  rate_window_sec integer NOT NULL CHECK (rate_window_sec BETWEEN 1 AND 86400),
  idempotency_key text,
  expires_at timestamptz, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (key_hash)
);
CREATE UNIQUE INDEX ai_gateway_api_keys_idempotency
  ON ai_gateway_api_keys (tenant_id, developer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND revoked_at IS NULL;
CREATE TABLE ai_gateway_requests (
  tenant_id text NOT NULL, id text NOT NULL, key_id text NOT NULL,
  developer_id text NOT NULL, subject_id text,
  age_band text NOT NULL CHECK (age_band IN ('adult','minor','unknown')),
  op text NOT NULL CHECK (op IN ('complete','embed')),
  model text NOT NULL,
  task text NOT NULL CHECK (task IN ('general','education','coding',
    'translation','summarization','business','creative','dating',
    'gambling','alcohol')),
  prompt_hash text NOT NULL CHECK (prompt_hash ~ '^[0-9a-f]{64}$'),
  prompt_length integer NOT NULL CHECK (prompt_length >= 0),
  outcome text NOT NULL CHECK (outcome IN ('completed','blocked',
    'provider_unbound','provider_malformed','provider_timeout')),
  flags text[] NOT NULL DEFAULT '{}',
  usage_input_tokens bigint CHECK (usage_input_tokens >= 0),
  usage_output_tokens bigint CHECK (usage_output_tokens >= 0),
  usage_total_tokens bigint CHECK (usage_total_tokens >= 0),
  logged_prompt text CHECK (char_length(logged_prompt) <= 2000),
  logged_response text CHECK (char_length(logged_response) <= 2000),
  -- Logged text is adult-only, and usage exists only on completion.
  CHECK (age_band = 'adult' OR (logged_prompt IS NULL AND logged_response IS NULL)),
  CHECK (outcome = 'completed' OR usage_total_tokens IS NULL),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE ai_gateway_usage_ledger (
  tenant_id text NOT NULL, seq bigint NOT NULL, key_id text NOT NULL,
  request_id text NOT NULL, model text NOT NULL,
  op text NOT NULL CHECK (op IN ('complete','embed')),
  input_tokens bigint NOT NULL CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL CHECK (output_tokens >= 0),
  total_tokens bigint NOT NULL CHECK (total_tokens >= input_tokens + output_tokens),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq),
  UNIQUE (tenant_id, request_id)
);
CREATE TABLE ai_gateway_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE ai_gateway_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_gateway_api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_gateway_api_keys_tenant ON ai_gateway_api_keys
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_gateway_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_gateway_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_gateway_requests_tenant ON ai_gateway_requests
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_gateway_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_gateway_usage_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_gateway_usage_ledger_tenant ON ai_gateway_usage_ledger
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_gateway_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_gateway_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_gateway_audit_tenant ON ai_gateway_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

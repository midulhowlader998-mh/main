-- Steps 631-635 model routing. NOT applied to any live database.
-- Declared facts only: unknown price/context/cost tier are NULL.
-- There is no benchmark/score column anywhere, by design.
CREATE TABLE ai_models (
  tenant_id text NOT NULL, id text NOT NULL, provider_id text NOT NULL,
  name_bn text NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en text NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  capabilities text[] NOT NULL CHECK (cardinality(capabilities) >= 1
    AND capabilities <@ ARRAY['chat','reasoning','code','summarize',
      'translate','classification','extraction','embedding','moderation',
      'vision','audio_input','audio_output','image_generation','tool_use',
      'streaming']::text[]),
  input_modalities text[] NOT NULL CHECK (cardinality(input_modalities) >= 1
    AND input_modalities <@ ARRAY['text','image','audio','video','file']::text[]),
  output_modalities text[] NOT NULL CHECK (cardinality(output_modalities) >= 1
    AND output_modalities <@ ARRAY['text','image','audio','video','file']::text[]),
  languages text[] NOT NULL CHECK (cardinality(languages) >= 1),
  context_tokens integer CHECK (context_tokens BETWEEN 1 AND 100000000),
  cost_tier text CHECK (cost_tier IN ('economy','standard','premium')),
  price_per_million_tokens_minor bigint
    CHECK (price_per_million_tokens_minor >= 0),
  currency text CHECK (currency ~ '^[A-Z]{3}$'),
  child_safe boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  CHECK ((price_per_million_tokens_minor IS NULL) = (currency IS NULL)),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE ai_routing_rules (
  tenant_id text NOT NULL, id text NOT NULL,
  task_type text CHECK (task_type IN ('chat','summarize','translate','code',
    'classify','extract','embed','moderate','describe_image','transcribe')),
  language text CHECK (language ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN -1000 AND 1000),
  max_cost_tier text CHECK (max_cost_tier IN ('economy','standard','premium')),
  min_context_tokens integer CHECK (min_context_tokens BETWEEN 1 AND 100000000),
  required_capabilities text[] NOT NULL DEFAULT '{}'
    CHECK (required_capabilities <@ ARRAY['chat','reasoning','code',
      'summarize','translate','classification','extraction','embedding',
      'moderation','vision','audio_input','audio_output','image_generation',
      'tool_use','streaming']::text[]),
  model_chain text[] NOT NULL
    CHECK (cardinality(model_chain) BETWEEN 1 AND 20),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE ai_tenant_overrides (
  tenant_id text NOT NULL, id text NOT NULL,
  task_type text CHECK (task_type IN ('chat','summarize','translate','code',
    'classify','extract','embed','moderate','describe_image','transcribe')),
  language text CHECK (language ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  max_cost_tier text CHECK (max_cost_tier IN ('economy','standard','premium')),
  allowed_model_ids text[],
  denied_model_ids text[] NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE ai_route_decisions (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  actor_id text NOT NULL, task_type text NOT NULL, language text NOT NULL,
  rule_id text NOT NULL, model_id text NOT NULL, provider_id text NOT NULL,
  fallback_chain text[] NOT NULL DEFAULT '{}',
  skipped jsonb NOT NULL DEFAULT '[]',
  health jsonb NOT NULL DEFAULT '{}',
  child_safe_required boolean NOT NULL DEFAULT false,
  idempotency_key text,
  PRIMARY KEY (tenant_id, seq)
);
CREATE UNIQUE INDEX ai_route_decisions_idempotency
  ON ai_route_decisions (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE ai_routing_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE ai_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_models FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_models_tenant ON ai_models
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_routing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_routing_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_routing_rules_tenant ON ai_routing_rules
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_tenant_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_tenant_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_tenant_overrides_tenant ON ai_tenant_overrides
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_route_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_route_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_route_decisions_tenant ON ai_route_decisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_routing_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_routing_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_routing_audit_tenant ON ai_routing_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

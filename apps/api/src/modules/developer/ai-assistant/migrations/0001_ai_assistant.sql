-- Steps 646-650 AI assistant (agent). NOT applied to any live database.
-- Tool allowlist is declarative only: tool names from a closed catalog,
-- no handler/URL/code/SQL columns anywhere. Message text columns hold
-- only opt-in, redacted text for adult subjects. Token columns come
-- only from the provider usage echo; no estimated tokens are stored.
CREATE TABLE ai_assistant_definitions (
  tenant_id text NOT NULL, id text NOT NULL, owner_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  instructions text NOT NULL CHECK (char_length(instructions) BETWEEN 1 AND 4000),
  locale text NOT NULL CHECK (locale IN ('bn','en')),
  adult_only boolean NOT NULL DEFAULT false,
  tools text[] NOT NULL DEFAULT '{}' CHECK (tools <@ ARRAY[
    'search_own_documents','summarize_text','create_draft','create_task',
    'schedule_reminder','send_message','export_data']::text[]),
  status text NOT NULL CHECK (status IN ('draft','active','disabled')),
  version integer NOT NULL CHECK (version >= 1),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ai_assistant_definitions_idempotency
  ON ai_assistant_definitions (tenant_id, owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status <> 'disabled';
CREATE TABLE ai_assistant_sessions (
  tenant_id text NOT NULL, id text NOT NULL, user_id text NOT NULL,
  assistant_id text NOT NULL,
  assistant_version integer NOT NULL CHECK (assistant_version >= 1),
  age_band text NOT NULL CHECK (age_band IN ('adult','minor','unknown')),
  memory_opt_in boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('active','closed')),
  message_count integer NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
  -- Memory is adult-only, enforced in the database too.
  CHECK (age_band = 'adult' OR memory_opt_in = false),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE ai_assistant_messages (
  tenant_id text NOT NULL, session_id text NOT NULL, seq bigint NOT NULL,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  redacted_text text NOT NULL CHECK (char_length(redacted_text) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, session_id, seq)
);
CREATE TABLE ai_assistant_turns (
  tenant_id text NOT NULL, id text NOT NULL, user_id text NOT NULL,
  session_id text NOT NULL, assistant_id text NOT NULL,
  age_band text NOT NULL CHECK (age_band IN ('adult','minor','unknown')),
  message_hash text NOT NULL CHECK (message_hash ~ '^[0-9a-f]{64}$'),
  message_length integer NOT NULL CHECK (message_length >= 0),
  outcome text NOT NULL CHECK (outcome IN ('completed','blocked',
    'provider_unbound','provider_malformed','provider_timeout')),
  flags text[] NOT NULL DEFAULT '{}',
  usage_input_tokens bigint CHECK (usage_input_tokens >= 0),
  usage_output_tokens bigint CHECK (usage_output_tokens >= 0),
  usage_total_tokens bigint CHECK (usage_total_tokens >= 0),
  CHECK (outcome = 'completed' OR usage_total_tokens IS NULL),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE ai_assistant_actions (
  tenant_id text NOT NULL, id text NOT NULL, user_id text NOT NULL,
  session_id text NOT NULL, assistant_id text NOT NULL,
  tool text CHECK (tool IN ('search_own_documents','summarize_text',
    'create_draft','create_task','schedule_reminder','send_message',
    'export_data')),
  consequential boolean NOT NULL DEFAULT false,
  args jsonb NOT NULL DEFAULT '{}',
  args_hash text CHECK (args_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('pending_approval',
    'approved_pending_execution','pending_execution','executed',
    'execution_failed','rejected','expired','proposal_rejected')),
  reason text, summary text CHECK (char_length(summary) <= 500),
  expires_at timestamptz, decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Consequential actions can never be recorded executed without a
  -- human decision timestamp.
  CHECK (consequential = false OR status <> 'executed'
    OR decided_at IS NOT NULL),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE ai_assistant_usage_ledger (
  tenant_id text NOT NULL, seq bigint NOT NULL, user_id text NOT NULL,
  session_id text NOT NULL, turn_id text NOT NULL,
  input_tokens bigint NOT NULL CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL CHECK (output_tokens >= 0),
  total_tokens bigint NOT NULL CHECK (total_tokens >= input_tokens + output_tokens),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq),
  UNIQUE (tenant_id, turn_id)
);
CREATE TABLE ai_assistant_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE ai_assistant_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_assistant_definitions FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_assistant_definitions_tenant ON ai_assistant_definitions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_assistant_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_assistant_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_assistant_sessions_tenant ON ai_assistant_sessions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_assistant_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_assistant_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_assistant_messages_tenant ON ai_assistant_messages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_assistant_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_assistant_turns FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_assistant_turns_tenant ON ai_assistant_turns
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_assistant_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_assistant_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_assistant_actions_tenant ON ai_assistant_actions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_assistant_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_assistant_usage_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_assistant_usage_ledger_tenant ON ai_assistant_usage_ledger
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_assistant_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_assistant_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_assistant_audit_tenant ON ai_assistant_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

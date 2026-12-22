-- Steps 641-645 prompt safety. NOT applied to any live database.
-- Raw prompt/document/output text has no column anywhere: only the
-- SHA-256 hash, length, flags and redaction counts are stored.
-- Appeal notes hold only redacted text. Child-safety blocks cannot
-- be overturned; that rule is enforced in the service and mirrored
-- here for appeal outcomes.
CREATE TABLE ai_prompt_policies (
  tenant_id text NOT NULL,
  ambiguous_action text NOT NULL DEFAULT 'review'
    CHECK (ambiguous_action IN ('review','block')),
  adult_contact_action text NOT NULL DEFAULT 'redact'
    CHECK (adult_contact_action IN ('redact','block')),
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id)
);
CREATE TABLE ai_safety_events (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  subject_id text,
  age_band text NOT NULL CHECK (age_band IN ('adult','minor','unknown')),
  source text NOT NULL CHECK (source IN
    ('user_prompt','external_document','model_output')),
  direction text NOT NULL CHECK (direction IN ('input','output')),
  task text NOT NULL CHECK (task IN ('general','education','coding',
    'translation','summarization','business','creative','dating',
    'gambling','alcohol')),
  decision text NOT NULL CHECK (decision IN ('allow','block','review')),
  flags text[] NOT NULL DEFAULT '{}',
  text_hash text NOT NULL CHECK (text_hash ~ '^[0-9a-f]{64}$'),
  text_length integer NOT NULL CHECK (text_length >= 0),
  redaction_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  classifier_bound boolean NOT NULL DEFAULT false,
  classifier_mode text NOT NULL DEFAULT 'rules_only'
    CHECK (classifier_mode IN ('rules_only','rules_plus_classifier')),
  -- Rules-only is the honest default; a bound classifier is declared.
  CHECK (classifier_bound = (classifier_mode = 'rules_plus_classifier')),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX ai_safety_events_idempotency
  ON ai_safety_events (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE ai_safety_appeals (
  tenant_id text NOT NULL, id text NOT NULL, event_id text NOT NULL,
  actor_id text NOT NULL,
  event_decision text NOT NULL CHECK (event_decision IN ('block','review')),
  event_flags text[] NOT NULL DEFAULT '{}',
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','upheld','overturned')),
  reviewer_id text,
  decision_note text CHECK (char_length(decision_note) <= 500),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id)
    REFERENCES ai_safety_events (tenant_id, id),
  -- A child-safety block can never be overturned on appeal.
  CHECK (status <> 'overturned'
    OR NOT ('child_safety_block' = ANY (event_flags))),
  CHECK ((status = 'pending') = (reviewer_id IS NULL))
);
CREATE UNIQUE INDEX ai_safety_appeals_one_pending
  ON ai_safety_appeals (tenant_id, event_id) WHERE status = 'pending';
CREATE UNIQUE INDEX ai_safety_appeals_idempotency
  ON ai_safety_appeals (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE ai_safety_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE ai_prompt_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_prompt_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_prompt_policies_tenant ON ai_prompt_policies
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_safety_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_safety_events FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_safety_events_tenant ON ai_safety_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_safety_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_safety_appeals FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_safety_appeals_tenant ON ai_safety_appeals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE ai_safety_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_safety_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_safety_audit_tenant ON ai_safety_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

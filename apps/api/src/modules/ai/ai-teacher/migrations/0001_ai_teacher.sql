-- Steps 331-335 AI teacher. Tenant + learner on every table.
CREATE TABLE ai_teacher_conversations (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, learner_id TEXT NOT NULL,
  lesson_id TEXT, hint_levels JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_teacher_conv_owner ON ai_teacher_conversations (tenant_id, learner_id);
CREATE TABLE ai_teacher_messages (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES ai_teacher_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('learner','assistant')),
  kind TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE ai_teacher_safety_flags (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, learner_id TEXT NOT NULL,
  conversation_id TEXT REFERENCES ai_teacher_conversations(id) ON DELETE SET NULL,
  reason TEXT NOT NULL, source TEXT NOT NULL
    CHECK (source IN ('input_policy','output_policy','learner_report')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_teacher_flags_tenant ON ai_teacher_safety_flags (tenant_id, status);
CREATE TABLE ai_teacher_usage (
  id BIGSERIAL PRIMARY KEY, tenant_id TEXT NOT NULL, learner_id TEXT NOT NULL,
  usage_tokens INTEGER NOT NULL CHECK (usage_tokens >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_teacher_usage_day ON ai_teacher_usage (tenant_id, learner_id, created_at);

-- Tenant isolation at the database too: RLS enabled+forced, no
-- permissive policy for the app role (scoped policy is added by
-- the coordinator wiring, same as the sibling learning topics).
ALTER TABLE ai_teacher_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_teacher_conversations FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_teacher_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_teacher_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_teacher_safety_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_teacher_safety_flags FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_teacher_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_teacher_usage FORCE ROW LEVEL SECURITY;

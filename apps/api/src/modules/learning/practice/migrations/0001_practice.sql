-- Practice (steps 316-320): practice_sets, practice_items,
-- practice_sessions, practice_answers, feedback_templates, plus
-- practice_audit / practice_idempotency. Sets/items are server-side
-- snapshots of what the question-source port returned for one
-- learner session; answer keys (correct_option_id, pairs,
-- accepted_answers, model_answer) and explanations live only in
-- practice_items and are released by the service per item after a
-- recorded answer — no learner-facing query may select them before
-- that. Every row carries tenant_id; composite (tenant_id, id)
-- foreign keys make cross-tenant references impossible, RLS is
-- forced with no permissive policy for the app role (service sets
-- app.tenant_id and the Coordinator adds the scoped policy when
-- wiring), matching learning/lesson. Scores are derived from
-- practice_answers, never stored as a claim; skipped and
-- pending_review are distinct outcomes, not wrong. Audit is
-- append-only: no UPDATE/DELETE grants are issued here. NOT YET RUN
-- against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE practice_sets (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  -- Opaque reference into the question source; course/lesson are
  -- external catalogue keys owned by neighbouring modules.
  set_ref TEXT NOT NULL,
  course_id TEXT,
  lesson_id TEXT,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  child_suitability TEXT
    CHECK (child_suitability IN ('all_ages','guardian_required','adults_only')),
  min_age INT NOT NULL DEFAULT 0 CHECK (min_age BETWEEN 0 AND 25),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX practice_sets_scope_idx ON practice_sets
  (tenant_id, set_ref);

CREATE TABLE practice_items (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  set_id UUID NOT NULL,
  item_id TEXT NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('mcq','matching','fill_blank','written')),
  prompt_bn TEXT NOT NULL CHECK (char_length(prompt_bn) BETWEEN 1 AND 2000),
  prompt_en TEXT NOT NULL CHECK (char_length(prompt_en) BETWEEN 1 AND 2000),
  -- Explanation is mandatory: an item without one is excluded by
  -- the service and can never be stored as practiceable.
  explanation_bn TEXT NOT NULL
    CHECK (char_length(explanation_bn) BETWEEN 1 AND 4000),
  explanation_en TEXT NOT NULL
    CHECK (char_length(explanation_en) BETWEEN 1 AND 4000),
  difficulty INT NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  topic_id TEXT NOT NULL DEFAULT 'general',
  topic_bn TEXT NOT NULL,
  topic_en TEXT NOT NULL,
  -- Server-only key material, shaped per type; exactly the column
  -- for the item's type is populated (written may have none until
  -- a grader verdict exists).
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  correct_option_id TEXT,
  pairs JSONB NOT NULL DEFAULT '[]'::jsonb,
  accepted_answers JSONB NOT NULL DEFAULT '[]'::jsonb,
  model_answer TEXT CHECK (char_length(model_answer) <= 4000),
  CHECK (type <> 'mcq' OR correct_option_id IS NOT NULL),
  CHECK (type <> 'matching' OR jsonb_array_length(pairs) >= 2),
  CHECK (type <> 'fill_blank' OR jsonb_array_length(accepted_answers) >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, set_id, item_id),
  FOREIGN KEY (tenant_id, set_id)
    REFERENCES practice_sets (tenant_id, id)
);

CREATE TABLE practice_sessions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  set_id UUID NOT NULL,
  set_ref TEXT NOT NULL,
  course_id TEXT,
  lesson_id TEXT,
  item_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress','completed')),
  difficulty_level INT NOT NULL DEFAULT 2
    CHECK (difficulty_level BETWEEN 1 AND 5),
  correct_streak INT NOT NULL DEFAULT 0 CHECK (correct_streak >= 0),
  wrong_streak INT NOT NULL DEFAULT 0 CHECK (wrong_streak >= 0),
  excluded_count INT NOT NULL DEFAULT 0 CHECK (excluded_count >= 0),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  CHECK (status <> 'completed' OR completed_at IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, set_id)
    REFERENCES practice_sets (tenant_id, id)
);
-- Leaving mid-session resumes: at most one open session per
-- learner and set.
CREATE UNIQUE INDEX practice_sessions_open_uq ON practice_sessions
  (tenant_id, learner_id, set_ref) WHERE status = 'in_progress';
CREATE INDEX practice_sessions_learner_idx ON practice_sessions
  (tenant_id, learner_id, started_at);

CREATE TABLE practice_answers (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id UUID NOT NULL,
  set_ref TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  topic_id TEXT NOT NULL DEFAULT 'general',
  topic_bn TEXT NOT NULL,
  topic_en TEXT NOT NULL,
  outcome TEXT NOT NULL
    CHECK (outcome IN ('correct','wrong','skipped','pending_review')),
  -- Normalised recorded answer (option id / pair map / text, or a
  -- skip marker). Never returned to other learners; summaries use
  -- outcome counts only.
  normalized JSONB NOT NULL DEFAULT '{}'::jsonb,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One recorded answer per item: feedback cannot be farmed by
  -- answering again.
  UNIQUE (tenant_id, session_id, item_id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES practice_sessions (tenant_id, id)
);
CREATE INDEX practice_answers_learner_idx ON practice_answers
  (tenant_id, learner_id, topic_id);

-- Outcome wording per tenant; the service ships bn/en defaults in
-- FeedbackBuilder and a Coordinator may seed overrides here. The
-- explanation itself always comes from practice_items.
CREATE TABLE feedback_templates (
  tenant_id TEXT NOT NULL,
  outcome TEXT NOT NULL
    CHECK (outcome IN ('correct','wrong','skipped','pending_review')),
  message_bn TEXT NOT NULL CHECK (char_length(message_bn) BETWEEN 1 AND 500),
  message_en TEXT NOT NULL CHECK (char_length(message_en) BETWEEN 1 AND 500),
  PRIMARY KEY (tenant_id, outcome)
);

CREATE TABLE practice_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id UUID NOT NULL,
  learner_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  -- Item ids and outcomes only: never answer text or keys.
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES practice_sessions (tenant_id, id)
);

CREATE TABLE practice_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE practice_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE practice_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE practice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE practice_items FORCE ROW LEVEL SECURITY;
ALTER TABLE practice_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE practice_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE practice_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE practice_answers FORCE ROW LEVEL SECURITY;
ALTER TABLE feedback_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE practice_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE practice_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE practice_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE practice_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

-- Mistake notebook (steps 321-325): learning_mistake_entries,
-- learning_mistake_categories, learning_mistake_reviews,
-- learning_mistake_sources (+ audit/idempotency). Spec table names
-- are prefixed because neighbouring learning topics are built in
-- parallel in the same module. Every row carries tenant_id;
-- composite (tenant_id, id) foreign keys make cross-tenant
-- references impossible, RLS is forced with no permissive policy
-- for the app role (service sets app.tenant_id and the Coordinator
-- adds the scoped policy when wiring). One entry per (tenant,
-- learner, canonical question): variants fold into the same row.
-- Sources, reviews and audit are append-only: no UPDATE/DELETE
-- grants are issued to the app role here, and there is no delete
-- path in the service either. NOT YET RUN against a live
-- PostgreSQL in this workspace.
BEGIN;

CREATE TABLE learning_mistake_categories (
  id TEXT PRIMARY KEY,
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL
);
INSERT INTO learning_mistake_categories (id, title_bn, title_en) VALUES
  ('concept_gap', 'ধারণার ঘাটতি', 'Concept gap'),
  ('calculation', 'হিসাবের ভুল', 'Calculation slip'),
  ('comprehension', 'প্রশ্ন বোঝার ভুল', 'Question comprehension'),
  ('procedure', 'পদ্ধতির ভুল', 'Procedure slip'),
  ('recall', 'মনে রাখার ভুল', 'Recall slip'),
  ('uncategorized', 'শ্রেণি জানা নেই', 'Category unknown');

CREATE TABLE learning_mistake_entries (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  -- External question keys (assessment/practice/question bank own them).
  canonical_question_id TEXT NOT NULL,
  variant_question_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  course_id TEXT,
  subject_id TEXT,
  topic_id TEXT,
  subject_title_bn TEXT CHECK (char_length(subject_title_bn) <= 200),
  subject_title_en TEXT CHECK (char_length(subject_title_en) <= 200),
  topic_title_bn TEXT CHECK (char_length(topic_title_bn) <= 200),
  topic_title_en TEXT CHECK (char_length(topic_title_en) <= 200),
  category TEXT NOT NULL DEFAULT 'uncategorized'
    REFERENCES learning_mistake_categories (id),
  status TEXT NOT NULL DEFAULT 'needs_practice'
    CHECK (status IN ('needs_practice','reviewing','learned')),
  occurrence_count INT NOT NULL DEFAULT 0 CHECK (occurrence_count >= 0),
  reopened_count INT NOT NULL DEFAULT 0 CHECK (reopened_count >= 0),
  correct_streak INT NOT NULL DEFAULT 0
    CHECK (correct_streak BETWEEN 0 AND 2),
  review_count INT NOT NULL DEFAULT 0 CHECK (review_count >= 0),
  review_correct_count INT NOT NULL DEFAULT 0 CHECK (review_correct_count >= 0),
  review_wrong_count INT NOT NULL DEFAULT 0 CHECK (review_wrong_count >= 0),
  learned_count INT NOT NULL DEFAULT 0 CHECK (learned_count >= 0),
  question_text_bn TEXT CHECK (char_length(question_text_bn) <= 1000),
  question_text_en TEXT CHECK (char_length(question_text_en) <= 1000),
  given_answer TEXT CHECK (char_length(given_answer) <= 500),
  -- NULL when the source supplied none: review is then honestly
  -- ungraded in the service, never faked.
  correct_answer TEXT CHECK (char_length(correct_answer) <= 500),
  explanation_bn TEXT CHECK (char_length(explanation_bn) <= 2000),
  explanation_en TEXT CHECK (char_length(explanation_en) <= 2000),
  first_seen_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ,
  next_review_at TIMESTAMPTZ,
  learned_at TIMESTAMPTZ,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'learned' OR learned_at IS NOT NULL),
  CHECK (status = 'learned' OR learned_at IS NULL),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, learner_id, canonical_question_id)
);
CREATE INDEX learning_mistake_entries_learner_idx
  ON learning_mistake_entries (tenant_id, learner_id, status);
CREATE INDEX learning_mistake_entries_due_idx
  ON learning_mistake_entries (tenant_id, learner_id, next_review_at)
  WHERE status <> 'learned';

CREATE TABLE learning_mistake_sources (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  entry_id UUID,
  learner_id TEXT NOT NULL,
  -- One recorded attempt folds exactly once, ever.
  attempt_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  is_correct BOOLEAN NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, attempt_id),
  FOREIGN KEY (tenant_id, entry_id)
    REFERENCES learning_mistake_entries (tenant_id, id)
);

CREATE TABLE learning_mistake_reviews (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  entry_id UUID NOT NULL,
  learner_id TEXT NOT NULL,
  submitted_answer_hash TEXT NOT NULL,
  is_correct BOOLEAN NOT NULL,
  counted_toward_learned BOOLEAN NOT NULL DEFAULT FALSE,
  status_after TEXT NOT NULL
    CHECK (status_after IN ('needs_practice','reviewing','learned')),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, entry_id)
    REFERENCES learning_mistake_entries (tenant_id, id)
);
CREATE INDEX learning_mistake_reviews_entry_idx
  ON learning_mistake_reviews (tenant_id, entry_id, reviewed_at);

CREATE TABLE learning_mistake_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE learning_mistake_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE learning_mistake_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_mistake_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

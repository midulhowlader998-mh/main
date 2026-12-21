-- Question bank (steps 271-275): question_bank_questions,
-- question_bank_options, question_bank_sources,
-- question_bank_exam_links, question_bank_versions,
-- question_bank_audit. The spec names (questions, question_options,
-- question_sources, exam_question_links) carry the question_bank_
-- prefix because the online MCQ/CQ module already owns
-- exam_questions and parallel topics work in the same module.
-- Every row carries tenant_id; composite (tenant_id, id) foreign keys
-- make cross-tenant references impossible, RLS is forced with no
-- permissive policy for the app role (service sets app.tenant_id and
-- the Coordinator adds the scoped policy when wiring).
-- Exactly-one-correct is pinned by a partial unique index (at most
-- one) plus the service rule (at least one, NO_CORRECT_ANSWER).
-- Answer columns (is_correct, model_answer_*, explanation_*) must
-- never be selected into student/guardian/staff/ops payloads; the
-- service view is the enforcement point. Versions and audit are
-- append-only: no UPDATE/DELETE grants are issued to the app role
-- here, and questions are retired/revised, never hard-deleted, so
-- exam links keep their history. NOT YET RUN against a live
-- PostgreSQL in this workspace.
BEGIN;

CREATE TABLE question_bank_questions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  subject_name_bn TEXT CHECK (char_length(subject_name_bn) <= 120),
  subject_name_en TEXT CHECK (char_length(subject_name_en) <= 120),
  chapter_name_bn TEXT CHECK (char_length(chapter_name_bn) <= 120),
  chapter_name_en TEXT CHECK (char_length(chapter_name_en) <= 120),
  course_id TEXT,
  institution_types TEXT[] NOT NULL DEFAULT
    ARRAY['school','college','madrasa','university','polytechnic','coaching','custom'],
  type TEXT NOT NULL
    CHECK (type IN ('mcq','true_false','short_answer','creative')),
  difficulty TEXT NOT NULL CHECK (difficulty IN ('easy','medium','hard')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','reviewed','publishable','retired')),
  stem_bn TEXT CHECK (char_length(stem_bn) BETWEEN 1 AND 5000),
  stem_en TEXT CHECK (char_length(stem_en) BETWEEN 1 AND 5000),
  model_answer_bn TEXT CHECK (char_length(model_answer_bn) BETWEEN 1 AND 5000),
  model_answer_en TEXT CHECK (char_length(model_answer_en) BETWEEN 1 AND 5000),
  explanation_bn TEXT CHECK (char_length(explanation_bn) BETWEEN 1 AND 5000),
  explanation_en TEXT CHECK (char_length(explanation_en) BETWEEN 1 AND 5000),
  image_ref TEXT CHECK (char_length(image_ref) <= 300),
  requires_image BOOLEAN NOT NULL DEFAULT FALSE,
  default_marks NUMERIC(6,2) NOT NULL DEFAULT 1
    CHECK (default_marks > 0 AND default_marks <= 100),
  author_id TEXT NOT NULL,
  reviewed_by TEXT,
  published_by TEXT,
  supersedes_id UUID,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (stem_bn IS NOT NULL OR stem_en IS NOT NULL),
  CHECK (
    (type IN ('short_answer','creative') AND
      (model_answer_bn IS NOT NULL OR model_answer_en IS NOT NULL))
    OR (type IN ('mcq','true_false') AND
      model_answer_bn IS NULL AND model_answer_en IS NULL)),
  CHECK (status <> 'publishable' OR
    (explanation_bn IS NOT NULL OR explanation_en IS NOT NULL)),
  CHECK (status <> 'publishable' OR NOT requires_image OR image_ref IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES question_bank_questions (tenant_id, id)
);
CREATE INDEX question_bank_questions_scope_idx ON question_bank_questions
  (tenant_id, subject_id, chapter_id, status, difficulty);

CREATE TABLE question_bank_options (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  question_id UUID NOT NULL,
  position INT NOT NULL CHECK (position BETWEEN 1 AND 8),
  text_bn TEXT CHECK (char_length(text_bn) BETWEEN 1 AND 1000),
  text_en TEXT CHECK (char_length(text_en) BETWEEN 1 AND 1000),
  -- Answer key: teacher/manager payloads only, never student-facing.
  is_correct BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (text_bn IS NOT NULL OR text_en IS NOT NULL),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, question_id, position),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES question_bank_questions (tenant_id, id)
);
-- At most one correct option per question, in the database itself.
CREATE UNIQUE INDEX question_bank_options_one_correct_uq
  ON question_bank_options (tenant_id, question_id) WHERE is_correct;

CREATE TABLE question_bank_sources (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  question_id UUID NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  author TEXT CHECK (char_length(author) <= 200),
  licence_type TEXT NOT NULL
    CHECK (licence_type IN ('own','public_domain','licensed','unknown','restricted')),
  licence_note TEXT CHECK (char_length(licence_note) <= 500),
  -- Internal proof of permission; never in student-facing payloads.
  permission_ref TEXT CHECK (char_length(permission_ref) <= 200),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, question_id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES question_bank_questions (tenant_id, id)
);

CREATE TABLE question_bank_exam_links (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  question_id UUID NOT NULL,
  position INT NOT NULL CHECK (position BETWEEN 1 AND 10000),
  marks NUMERIC(6,2) NOT NULL CHECK (marks > 0 AND marks <= 100),
  selected_by TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, exam_id, question_id),
  UNIQUE (tenant_id, exam_id, position),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES question_bank_questions (tenant_id, id)
);

CREATE TABLE question_bank_versions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  question_id UUID NOT NULL,
  version INT NOT NULL CHECK (version >= 1),
  status TEXT NOT NULL
    CHECK (status IN ('draft','reviewed','publishable','retired')),
  action TEXT NOT NULL,
  reason TEXT CHECK (char_length(reason) <= 500),
  actor_id TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES question_bank_questions (tenant_id, id)
);

CREATE TABLE question_bank_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  question_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES question_bank_questions (tenant_id, id)
);

ALTER TABLE question_bank_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_bank_questions FORCE ROW LEVEL SECURITY;
ALTER TABLE question_bank_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_bank_options FORCE ROW LEVEL SECURITY;
ALTER TABLE question_bank_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_bank_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE question_bank_exam_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_bank_exam_links FORCE ROW LEVEL SECURITY;
ALTER TABLE question_bank_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_bank_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE question_bank_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_bank_audit FORCE ROW LEVEL SECURITY;

COMMIT;

-- Course-based assessment (steps 306-310): course_assessment_assessments,
-- course_assessment_questions, course_assessment_attempts,
-- course_assessment_attempt_answers, course_assessment_results,
-- course_assessment_marking_rubrics, course_assessment_marking_history,
-- course_assessment_audit, course_assessment_idempotency. The spec names
-- (assessments, assessment_questions, attempts, attempt_answers, results,
-- marking_rubrics) carry the course_assessment_ prefix because
-- learning_quizzes/learning_quiz_attempts and exam_attempts already exist.
-- Every row carries tenant_id; composite (tenant_id, id) foreign keys make
-- cross-tenant references impossible; RLS is forced with no permissive
-- policy for the app role (service sets app.tenant_id and the Coordinator
-- adds the scoped policy when wiring). Answer keys (correct_option_ids,
-- model_answer, rubric) live only in question/rubric rows and are never
-- selected into learner views by the service. Marks are hundredths
-- integers. Scores are computed by the service from answers + marks +
-- void state; the results table pins release state, not a cached total.
-- Marking history and audit are append-only. NOT YET RUN against a live
-- PostgreSQL in this workspace.
BEGIN;

CREATE TABLE course_assessment_assessments (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'quiz' CHECK (kind IN ('quiz','exam','written')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','closed','archived')),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  pass_percent INT NOT NULL DEFAULT 50 CHECK (pass_percent BETWEEN 0 AND 100),
  max_attempts INT NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 100),
  retake_policy TEXT NOT NULL DEFAULT 'best' CHECK (retake_policy IN ('best','latest')),
  time_limit_sec INT CHECK (time_limit_sec BETWEEN 30 AND 86400),
  grace_sec INT NOT NULL DEFAULT 0 CHECK (grace_sec BETWEEN 0 AND 3600),
  opens_at TIMESTAMPTZ,
  closes_at TIMESTAMPTZ,
  result_release TEXT NOT NULL DEFAULT 'immediate'
    CHECK (result_release IN ('immediate','manual')),
  results_released BOOLEAN NOT NULL DEFAULT FALSE,
  show_answers TEXT NOT NULL DEFAULT 'never'
    CHECK (show_answers IN ('never','after_submit','after_release')),
  requires_enrollment BOOLEAN NOT NULL DEFAULT TRUE,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (opens_at IS NULL OR closes_at IS NULL OR closes_at > opens_at),
  UNIQUE (tenant_id, id)
);
CREATE INDEX course_assessment_assessments_scope_idx
  ON course_assessment_assessments (tenant_id, course_id, status);

CREATE TABLE course_assessment_questions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  assessment_id UUID NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('mcq','true_false','written')),
  position INT NOT NULL CHECK (position BETWEEN 1 AND 10000),
  prompt_bn TEXT NOT NULL CHECK (char_length(prompt_bn) BETWEEN 1 AND 2000),
  prompt_en TEXT NOT NULL CHECK (char_length(prompt_en) BETWEEN 1 AND 2000),
  marks_hundredths INT NOT NULL CHECK (marks_hundredths > 0),
  negative_hundredths INT NOT NULL DEFAULT 0
    CHECK (negative_hundredths >= 0 AND negative_hundredths <= marks_hundredths),
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Secret: never selected into learner/guardian/ops views.
  correct_option_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  model_answer TEXT CHECK (char_length(model_answer) <= 10000),
  explanation_bn TEXT CHECK (char_length(explanation_bn) <= 2000),
  explanation_en TEXT CHECK (char_length(explanation_en) <= 2000),
  question_bank_ref TEXT,
  voided BOOLEAN NOT NULL DEFAULT FALSE,
  void_reason TEXT CHECK (char_length(void_reason) <= 500),
  CHECK (voided = FALSE OR void_reason IS NOT NULL),
  CHECK (type = 'written' OR jsonb_array_length(correct_option_ids) >= 1),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, assessment_id, position),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES course_assessment_assessments (tenant_id, id)
);

CREATE TABLE course_assessment_marking_rubrics (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  assessment_id UUID NOT NULL,
  question_id UUID NOT NULL,
  label_bn TEXT NOT NULL CHECK (char_length(label_bn) BETWEEN 1 AND 200),
  label_en TEXT NOT NULL CHECK (char_length(label_en) BETWEEN 1 AND 200),
  max_hundredths INT NOT NULL CHECK (max_hundredths > 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES course_assessment_assessments (tenant_id, id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES course_assessment_questions (tenant_id, id)
);

CREATE TABLE course_assessment_attempts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  assessment_id UUID NOT NULL,
  learner_id TEXT NOT NULL,
  attempt_no INT NOT NULL CHECK (attempt_no >= 1),
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress','submitted','expired')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deadline_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (status = 'in_progress' OR submitted_at IS NOT NULL),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, assessment_id, learner_id, attempt_no),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES course_assessment_assessments (tenant_id, id)
);
CREATE INDEX course_assessment_attempts_scope_idx
  ON course_assessment_attempts (tenant_id, assessment_id, learner_id);

CREATE TABLE course_assessment_attempt_answers (
  tenant_id TEXT NOT NULL,
  attempt_id UUID NOT NULL,
  question_id UUID NOT NULL,
  selected_option_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  answer_text TEXT CHECK (char_length(answer_text) <= 20000),
  PRIMARY KEY (tenant_id, attempt_id, question_id),
  FOREIGN KEY (tenant_id, attempt_id)
    REFERENCES course_assessment_attempts (tenant_id, id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES course_assessment_questions (tenant_id, id)
);

CREATE TABLE course_assessment_results (
  tenant_id TEXT NOT NULL,
  attempt_id UUID NOT NULL,
  assessment_id UUID NOT NULL,
  learner_id TEXT NOT NULL,
  released BOOLEAN NOT NULL DEFAULT FALSE,
  -- Release pin only; totals are recomputed by the service on read so a
  -- re-mark or question void can never leave a stale total behind.
  PRIMARY KEY (tenant_id, attempt_id),
  FOREIGN KEY (tenant_id, attempt_id)
    REFERENCES course_assessment_attempts (tenant_id, id),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES course_assessment_assessments (tenant_id, id)
);

CREATE TABLE course_assessment_marks (
  tenant_id TEXT NOT NULL,
  attempt_id UUID NOT NULL,
  question_id UUID NOT NULL,
  earned_hundredths INT NOT NULL CHECK (earned_hundredths >= 0),
  marker_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, attempt_id, question_id),
  FOREIGN KEY (tenant_id, attempt_id)
    REFERENCES course_assessment_attempts (tenant_id, id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES course_assessment_questions (tenant_id, id)
);

CREATE TABLE course_assessment_marking_history (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  assessment_id UUID NOT NULL,
  attempt_id UUID NOT NULL,
  question_id UUID NOT NULL,
  marker_id TEXT NOT NULL,
  previous_hundredths INT,
  earned_hundredths INT NOT NULL CHECK (earned_hundredths >= 0),
  comment TEXT CHECK (char_length(comment) <= 1000),
  reason TEXT CHECK (char_length(reason) <= 500),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (previous_hundredths IS NULL OR previous_hundredths = earned_hundredths
    OR reason IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES course_assessment_assessments (tenant_id, id),
  FOREIGN KEY (tenant_id, attempt_id)
    REFERENCES course_assessment_attempts (tenant_id, id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES course_assessment_questions (tenant_id, id)
);

CREATE TABLE course_assessment_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  assessment_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES course_assessment_assessments (tenant_id, id)
);

CREATE TABLE course_assessment_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE course_assessment_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_assessments FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_questions FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_marking_rubrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_marking_rubrics FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_attempt_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_attempt_answers FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_results FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_marks FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_marking_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_marking_history FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_assessment_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

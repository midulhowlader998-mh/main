-- Exam: MCQ auto-marking, manual CQ marking, honest results.
-- PostgreSQL. Mirrors validation.js / marking.js / results.js as the
-- contract; app validation is primary, these CHECKs + RLS are the backstop.
-- NOTE: there is deliberately no stored result total column — totals are
-- computed from answers + CQ marks so a re-mark can never leave a stale
-- total, and an unmarked CQ can never pose as a final result.
BEGIN;

CREATE TABLE exam_exams (
  id TEXT NOT NULL CHECK (id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  tenant_id TEXT NOT NULL CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  subject TEXT CHECK (subject IS NULL OR char_length(subject) <= 200),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','closed')),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  total_marks NUMERIC NOT NULL CHECK (total_marks > 0),
  pass_mark NUMERIC NOT NULL CHECK (pass_mark >= 0 AND pass_mark <= total_marks),
  negative_mark_per_wrong NUMERIC NOT NULL DEFAULT 0
    CHECK (negative_mark_per_wrong >= 0 AND negative_mark_per_wrong <= total_marks),
  grace_minutes NUMERIC NOT NULL DEFAULT 0 CHECK (grace_minutes BETWEEN 0 AND 1440),
  max_attempts INTEGER NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 20),
  results_published BOOLEAN NOT NULL DEFAULT FALSE,
  results_published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, id)
);

-- Questions keep their full definition (options/answer key or CQ parts)
-- as JSONB, validated by the app; marks/type are columns for CHECKs.
CREATE TABLE exam_questions (
  tenant_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  id TEXT NOT NULL CHECK (id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  type TEXT NOT NULL CHECK (type IN ('mcq','cq')),
  marks NUMERIC NOT NULL CHECK (marks > 0),
  definition JSONB NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  -- MCQ must carry an answer key; CQ must carry parts. Student-facing
  -- queries must never select definition for MCQ/CQ (answer key/rubric).
  CHECK (type <> 'mcq' OR jsonb_typeof(definition->'correctOptionIds') = 'array'),
  CHECK (type <> 'cq' OR jsonb_typeof(definition->'parts') = 'array'),
  PRIMARY KEY (tenant_id, exam_id, id),
  FOREIGN KEY (tenant_id, exam_id) REFERENCES exam_exams (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE exam_attempts (
  id TEXT NOT NULL CHECK (id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  tenant_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  student_id TEXT NOT NULL CHECK (student_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','submitted')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  CHECK ((status = 'submitted') = (submitted_at IS NOT NULL)),
  idempotency_key TEXT,
  submit_fingerprint TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, exam_id, student_id, attempt_no),
  FOREIGN KEY (tenant_id, exam_id) REFERENCES exam_exams (tenant_id, id) ON DELETE CASCADE
);
-- At most one open attempt per student per exam (resume, never duplicate).
CREATE UNIQUE INDEX exam_attempts_one_open_idx ON exam_attempts (tenant_id, exam_id, student_id)
  WHERE status = 'in_progress';

CREATE TABLE exam_answers (
  tenant_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  -- MCQ: {"selectedOptionIds":[...]}  CQ: {"partResponses":{partId:text}}
  answer JSONB NOT NULL CHECK (jsonb_typeof(answer) = 'object'),
  PRIMARY KEY (tenant_id, attempt_id, question_id),
  FOREIGN KEY (tenant_id, attempt_id) REFERENCES exam_attempts (tenant_id, id) ON DELETE CASCADE
);

-- Manual CQ marks only. No row = unmarked (result stays pending); the app
-- refuses scores above the part max and non-zero scores for blank parts.
CREATE TABLE exam_cq_marks (
  tenant_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  part_id TEXT NOT NULL,
  score NUMERIC NOT NULL CHECK (score >= 0),
  max_marks NUMERIC NOT NULL CHECK (max_marks > 0),
  CHECK (score <= max_marks),
  marker_id TEXT NOT NULL,
  comment TEXT,
  marked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, attempt_id, question_id, part_id),
  FOREIGN KEY (tenant_id, attempt_id) REFERENCES exam_attempts (tenant_id, id) ON DELETE CASCADE
);

-- Append-only marking audit: every mark/re-mark, previous score, reason.
CREATE TABLE exam_marking_audit (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  part_id TEXT NOT NULL,
  score NUMERIC NOT NULL CHECK (score >= 0),
  previous_score NUMERIC,
  marker_id TEXT NOT NULL,
  comment TEXT,
  reason TEXT,
  -- A changed score must carry a reason (mirrors service.markCq).
  CHECK (previous_score IS NULL OR previous_score = score OR reason IS NOT NULL),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX exam_marking_audit_attempt_idx ON exam_marking_audit (tenant_id, attempt_id, id);

CREATE TABLE exam_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN ('module','creation','attempts','cqMarking','resultPublishing')),
  value BOOLEAN NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT,
  CHECK (value OR reason IS NOT NULL), -- disabling requires a reason
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tenant isolation at the database layer: the app sets app.tenant_id per
-- request/transaction; unset means no rows (fail closed), never all rows.
ALTER TABLE exam_exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_exams FORCE ROW LEVEL SECURITY;
CREATE POLICY exam_exams_tenant_isolation ON exam_exams
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE exam_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_questions FORCE ROW LEVEL SECURITY;
CREATE POLICY exam_questions_tenant_isolation ON exam_questions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE exam_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY exam_attempts_tenant_isolation ON exam_attempts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE exam_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_answers FORCE ROW LEVEL SECURITY;
CREATE POLICY exam_answers_tenant_isolation ON exam_answers
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE exam_cq_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_cq_marks FORCE ROW LEVEL SECURITY;
CREATE POLICY exam_cq_marks_tenant_isolation ON exam_cq_marks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE exam_marking_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_marking_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY exam_marking_audit_tenant_isolation ON exam_marking_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

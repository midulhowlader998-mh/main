-- Institution exam (steps 261-265): institution_exams,
-- institution_exam_subjects, institution_exam_candidates,
-- institution_exam_marks, institution_exam_mark_history,
-- institution_exam_audit. The spec names (exams, exam_subjects,
-- exam_candidates, exam_marks) carry the institution_ prefix because
-- the online MCQ/CQ module already owns exam_exams/exam_cq_marks and
-- the result topic (266-270) works in the same module in parallel.
-- Every row carries tenant_id; composite (tenant_id, id) foreign keys
-- make cross-tenant references impossible, RLS is forced with no
-- permissive policy for the app role (service sets app.tenant_id and
-- the Coordinator adds the scoped policy when wiring). Mark <= full
-- marks is enforced in the service (the subject row is the source);
-- the CHECKs here pin absent XOR score and non-negative scores.
-- Mark history and audit are append-only: no UPDATE/DELETE grants are
-- issued to the app role here. NOT YET RUN against a live PostgreSQL
-- in this workspace.
BEGIN;

CREATE TABLE institution_exams (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_type TEXT NOT NULL
    CHECK (institution_type IN ('school','college','madrasa','university','polytechnic','coaching','custom')),
  class_id TEXT NOT NULL,
  academic_year INT NOT NULL CHECK (academic_year BETWEEN 2000 AND 2100),
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  exam_type TEXT NOT NULL CHECK (char_length(exam_type) BETWEEN 1 AND 60),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','running','marking','completed')),
  starts_on DATE,
  ends_on DATE,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX institution_exams_name_bn_uq ON institution_exams
  (tenant_id, institution_id, class_id, academic_year, lower(btrim(name_bn)));
CREATE UNIQUE INDEX institution_exams_name_en_uq ON institution_exams
  (tenant_id, institution_id, class_id, academic_year, lower(btrim(name_en)));
CREATE INDEX institution_exams_scope_idx ON institution_exams
  (tenant_id, institution_id, class_id, status);

CREATE TABLE institution_exam_subjects (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  exam_id UUID NOT NULL,
  subject_id TEXT NOT NULL,
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  full_marks NUMERIC(7,2) NOT NULL CHECK (full_marks > 0 AND full_marks <= 1000),
  pass_marks NUMERIC(7,2) CHECK (pass_marks >= 0 AND pass_marks <= full_marks),
  exam_date DATE,
  evaluator_teacher_id TEXT,
  -- Opaque link to the question paper in the files module. Managers
  -- only in the service; never serialised to student/guardian/teacher
  -- views, screens, audit detail or error bodies.
  question_paper_ref TEXT CHECK (char_length(question_paper_ref) <= 200),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, exam_id, subject_id),
  FOREIGN KEY (tenant_id, exam_id)
    REFERENCES institution_exams (tenant_id, id)
);

CREATE TABLE institution_exam_candidates (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  exam_id UUID NOT NULL,
  student_id TEXT NOT NULL,
  roll TEXT CHECK (char_length(roll) <= 40),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, exam_id, student_id),
  FOREIGN KEY (tenant_id, exam_id)
    REFERENCES institution_exams (tenant_id, id)
);

CREATE TABLE institution_exam_marks (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  exam_id UUID NOT NULL,
  candidate_id UUID NOT NULL,
  subject_row_id UUID NOT NULL,
  student_id TEXT NOT NULL,
  absent BOOLEAN NOT NULL DEFAULT FALSE,
  score NUMERIC(7,2) CHECK (score >= 0 AND score <= 1000),
  evaluator_teacher_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((absent AND score IS NULL) OR (NOT absent AND score IS NOT NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, exam_id, candidate_id, subject_row_id),
  FOREIGN KEY (tenant_id, exam_id)
    REFERENCES institution_exams (tenant_id, id),
  FOREIGN KEY (tenant_id, candidate_id)
    REFERENCES institution_exam_candidates (tenant_id, id),
  FOREIGN KEY (tenant_id, subject_row_id)
    REFERENCES institution_exam_subjects (tenant_id, id)
);

CREATE TABLE institution_exam_mark_history (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  exam_id UUID NOT NULL,
  mark_id UUID NOT NULL,
  candidate_id UUID NOT NULL,
  subject_row_id UUID NOT NULL,
  student_id TEXT NOT NULL,
  previous_absent BOOLEAN,
  previous_score NUMERIC(7,2),
  absent BOOLEAN NOT NULL,
  score NUMERIC(7,2),
  reason TEXT CHECK (char_length(reason) <= 500),
  evaluator_teacher_id TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((absent AND score IS NULL) OR (NOT absent AND score IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, exam_id)
    REFERENCES institution_exams (tenant_id, id),
  FOREIGN KEY (tenant_id, mark_id)
    REFERENCES institution_exam_marks (tenant_id, id)
);

CREATE TABLE institution_exam_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  exam_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, exam_id)
    REFERENCES institution_exams (tenant_id, id)
);

ALTER TABLE institution_exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_exams FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_subjects FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_candidates FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_marks FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_mark_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_mark_history FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_exam_audit FORCE ROW LEVEL SECURITY;

COMMIT;

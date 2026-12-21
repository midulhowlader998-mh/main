-- Subject (steps 221-225): academic_subjects, academic_class_subjects,
-- academic_subject_teachers, academic_student_subject_choices,
-- academic_subject_audit. Mirrors service.js. Every row carries
-- tenant_id; composite (tenant_id, id) foreign keys make cross-tenant
-- references impossible, RLS is forced with no permissive policy for
-- the app role (service sets app.tenant_id and the coordinator adds
-- the scoped policy when wiring). Subjects/links/assignments/choices
-- are never hard-deleted: status only moves active <-> inactive/ended
-- and child FKs are ON DELETE RESTRICT. class_id / teacher_id /
-- student_id are opaque host ids (TEXT, no FK): the class, account
-- and enrollment sources are other modules the coordinator merges.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE academic_subjects (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_type TEXT NOT NULL CHECK (institution_type IN (
    'kindergarten','primary_school','school','college',
    'school_and_college','madrasa','university','polytechnic',
    'coaching','custom')),
  category TEXT NOT NULL DEFAULT 'custom' CHECK (category IN (
    'language','mathematics','science','humanities','commerce',
    'religious','technical','arts','physical','vocational','custom')),
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  ordinal INT NOT NULL CHECK (ordinal >= 1),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','inactive')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  deactivated_at TIMESTAMPTZ,
  deactivation_reason TEXT CHECK (char_length(deactivation_reason) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status = 'active' OR deactivated_at IS NOT NULL),
  -- Code unique per institution catalog, inactive subjects included.
  UNIQUE (tenant_id, institution_id, code),
  UNIQUE (tenant_id, id)
);
-- Names unique per institution, normalised like the service.
CREATE UNIQUE INDEX academic_subjects_name_bn_uq ON academic_subjects
  (tenant_id, institution_id, lower(btrim(name_bn)));
CREATE UNIQUE INDEX academic_subjects_name_en_uq ON academic_subjects
  (tenant_id, institution_id, lower(btrim(name_en)));
-- Ordinal unique among active subjects in the catalog.
CREATE UNIQUE INDEX academic_subjects_ordinal_uq ON academic_subjects
  (tenant_id, institution_id, ordinal) WHERE status = 'active';
CREATE INDEX academic_subjects_scope_idx ON academic_subjects
  (tenant_id, institution_id, status, ordinal);

CREATE TABLE academic_class_subjects (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  subject_id UUID NOT NULL,
  class_id TEXT NOT NULL,
  nature TEXT NOT NULL DEFAULT 'compulsory'
    CHECK (nature IN ('compulsory','optional')),
  choice_group TEXT CHECK (choice_group ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  credit_hours NUMERIC(4,1) CHECK (credit_hours > 0 AND credit_hours <= 30),
  marks_structure JSONB NOT NULL DEFAULT
    '{"fullMarks":100,"passMarks":null,"components":[]}'::jsonb,
  ordinal INT NOT NULL CHECK (ordinal >= 1),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','ended')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (char_length(end_reason) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status = 'active' OR ended_at IS NOT NULL),
  CHECK (choice_group IS NULL OR nature = 'optional'),
  CHECK ((marks_structure->>'fullMarks')::int BETWEEN 1 AND 1000),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, subject_id)
    REFERENCES academic_subjects (tenant_id, id) ON DELETE RESTRICT
);
-- One active link per subject per class; ended links remain history.
CREATE UNIQUE INDEX academic_class_subjects_active_uq
  ON academic_class_subjects (tenant_id, class_id, subject_id)
  WHERE status = 'active';
CREATE UNIQUE INDEX academic_class_subjects_ordinal_uq
  ON academic_class_subjects (tenant_id, class_id, ordinal)
  WHERE status = 'active';
CREATE INDEX academic_class_subjects_class_idx
  ON academic_class_subjects (tenant_id, class_id, status, ordinal);

CREATE TABLE academic_subject_teachers (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  class_subject_id UUID NOT NULL,
  subject_id UUID NOT NULL,
  class_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','ended')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (char_length(end_reason) <= 300),
  assigned_by TEXT NOT NULL,
  CHECK (status = 'active' OR ended_at IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, class_subject_id)
    REFERENCES academic_class_subjects (tenant_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, subject_id)
    REFERENCES academic_subjects (tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX academic_subject_teachers_active_uq
  ON academic_subject_teachers (tenant_id, class_subject_id, teacher_id)
  WHERE status = 'active';
CREATE INDEX academic_subject_teachers_teacher_idx
  ON academic_subject_teachers (tenant_id, teacher_id, status);

CREATE TABLE academic_student_subject_choices (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  class_subject_id UUID NOT NULL,
  subject_id UUID NOT NULL,
  class_id TEXT NOT NULL,
  choice_group TEXT,
  student_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','ended')),
  chosen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (char_length(end_reason) <= 300),
  chosen_by TEXT NOT NULL,
  CHECK (status = 'active' OR ended_at IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, class_subject_id)
    REFERENCES academic_class_subjects (tenant_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, subject_id)
    REFERENCES academic_subjects (tenant_id, id) ON DELETE RESTRICT
);
-- One active choice of the same subject per student.
CREATE UNIQUE INDEX academic_student_subject_choices_active_uq
  ON academic_student_subject_choices
  (tenant_id, class_subject_id, student_id) WHERE status = 'active';
-- One active choice per choice group per class per student.
CREATE UNIQUE INDEX academic_student_subject_choices_group_uq
  ON academic_student_subject_choices
  (tenant_id, class_id, student_id, choice_group)
  WHERE status = 'active' AND choice_group IS NOT NULL;
CREATE INDEX academic_student_subject_choices_student_idx
  ON academic_student_subject_choices (tenant_id, student_id, status);

CREATE TABLE academic_subject_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  subject_id UUID,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, subject_id)
    REFERENCES academic_subjects (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX academic_subject_audit_subject_idx
  ON academic_subject_audit (tenant_id, subject_id, created_at);

ALTER TABLE academic_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_subjects FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_class_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_class_subjects FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_subject_teachers ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_subject_teachers FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_student_subject_choices ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_student_subject_choices FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_subject_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_subject_audit FORCE ROW LEVEL SECURITY;

COMMIT;

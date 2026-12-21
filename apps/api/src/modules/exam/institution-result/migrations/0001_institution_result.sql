-- Institution result (steps 266-270): institution_result_sheets,
-- institution_result_entries, institution_result_revisions,
-- institution_result_corrections, institution_result_audit. The spec
-- names (result_sheets, result_entries, grade_rules) carry the
-- institution_ prefix because parallel topics work in the same exam
-- module; grade_rules live as the grade_bands snapshot column on the
-- sheet, frozen at computation time. Every row carries tenant_id;
-- composite (tenant_id, id) foreign keys make cross-tenant references
-- impossible, RLS is forced with no permissive policy for the app
-- role (service sets app.tenant_id and the Coordinator adds the
-- scoped policy when wiring). Entries are server-computed from the
-- revision mark snapshot (marks_hash pins it); absent rows carry NULL
-- total/percentage/gpa/rank, never a fabricated 0. Revisions,
-- corrections and audit are append-only in the service. NOT YET RUN
-- against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE institution_result_sheets (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_type TEXT NOT NULL
    CHECK (institution_type IN ('school','college','madrasa','university','polytechnic','coaching','custom')),
  class_id TEXT NOT NULL,
  academic_year INT NOT NULL CHECK (academic_year BETWEEN 2000 AND 2100),
  exam_id TEXT NOT NULL,
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','withdrawn')),
  subjects JSONB NOT NULL,
  grade_bands JSONB NOT NULL,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  published_by TEXT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Four-eyes publish, enforced in the service and pinned here.
  CHECK (published_by IS NULL OR published_by <> created_by),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, institution_id, class_id, academic_year, exam_id)
);
CREATE INDEX institution_result_sheets_scope_idx
  ON institution_result_sheets (tenant_id, institution_id, class_id, status);

CREATE TABLE institution_result_revisions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  sheet_id UUID NOT NULL,
  revision INT NOT NULL CHECK (revision >= 1),
  candidates JSONB NOT NULL,
  marks_hash TEXT NOT NULL,
  reason TEXT CHECK (char_length(reason) <= 500),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sheet_id, revision),
  FOREIGN KEY (tenant_id, sheet_id)
    REFERENCES institution_result_sheets (tenant_id, id)
);

CREATE TABLE institution_result_entries (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  sheet_id UUID NOT NULL,
  revision INT NOT NULL CHECK (revision >= 1),
  student_id TEXT NOT NULL,
  roll TEXT CHECK (char_length(roll) <= 40),
  status TEXT NOT NULL CHECK (status IN ('passed','failed','absent')),
  subject_rows JSONB NOT NULL,
  total NUMERIC(9,2) CHECK (total >= 0),
  total_full NUMERIC(9,2) NOT NULL CHECK (total_full > 0),
  percentage NUMERIC(5,2) CHECK (percentage BETWEEN 0 AND 100),
  gpa NUMERIC(3,2) CHECK (gpa BETWEEN 0 AND 5),
  merit_rank INT CHECK (merit_rank >= 1),
  -- Absent: no fabricated total/gpa/rank. Failed: no GPA, no rank.
  CHECK (status <> 'absent' OR
    (total IS NULL AND percentage IS NULL AND gpa IS NULL AND merit_rank IS NULL)),
  CHECK (status <> 'failed' OR (gpa IS NULL AND merit_rank IS NULL)),
  CHECK (status <> 'passed' OR
    (total IS NOT NULL AND percentage IS NOT NULL AND gpa IS NOT NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sheet_id, revision, student_id),
  FOREIGN KEY (tenant_id, sheet_id)
    REFERENCES institution_result_sheets (tenant_id, id)
);
CREATE INDEX institution_result_entries_rank_idx
  ON institution_result_entries (tenant_id, sheet_id, revision, merit_rank);

CREATE TABLE institution_result_corrections (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  sheet_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  changes JSONB NOT NULL,
  requested_by TEXT NOT NULL,
  decided_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The requester can never approve their own correction.
  CHECK (status <> 'approved' OR decided_by <> requested_by),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, sheet_id)
    REFERENCES institution_result_sheets (tenant_id, id)
);
CREATE UNIQUE INDEX institution_result_corrections_pending_uq
  ON institution_result_corrections (tenant_id, sheet_id)
  WHERE status = 'pending';

CREATE TABLE institution_result_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  sheet_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, sheet_id)
    REFERENCES institution_result_sheets (tenant_id, id)
);

ALTER TABLE institution_result_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_result_sheets FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_result_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_result_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_result_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_result_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_result_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_result_corrections FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_result_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_result_audit FORCE ROW LEVEL SECURITY;

COMMIT;

-- Attendance (steps 241-245): academic_attendance_sessions,
-- academic_attendance_records, academic_attendance_corrections,
-- academic_attendance_notifications, academic_attendance_audit.
-- Mirrors service.js. Every row carries tenant_id; composite
-- (tenant_id, id) foreign keys make cross-tenant references
-- impossible, RLS is forced with no permissive policy for the app
-- role (service sets app.tenant_id and the coordinator adds the
-- scoped policy when wiring). A session scope is unique so the same
-- hajira cannot be submitted twice; changes go through corrections,
-- which keep old and new status. Absence/leave rows must carry a
-- reason at the database level too.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE academic_attendance_sessions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('student','teacher')),
  class_id TEXT,
  section_id TEXT,
  date DATE NOT NULL,
  period_ordinal INT NOT NULL DEFAULT 0
    CHECK (period_ordinal BETWEEN 0 AND 20),
  submitted_by TEXT NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Student sessions belong to a class; teacher sessions do not.
  CHECK ((kind = 'student' AND class_id IS NOT NULL)
      OR (kind = 'teacher' AND class_id IS NULL AND section_id IS NULL)),
  UNIQUE (tenant_id, id)
);
-- One submission per scope: resubmission is a correction, never an
-- overwrite. COALESCE folds the nullable scope parts.
CREATE UNIQUE INDEX academic_attendance_sessions_scope_uq
  ON academic_attendance_sessions
  (tenant_id, institution_id, kind, COALESCE(class_id, ''),
   COALESCE(section_id, ''), date, period_ordinal);
CREATE INDEX academic_attendance_sessions_lookup_idx
  ON academic_attendance_sessions
  (tenant_id, institution_id, kind, date);

CREATE TABLE academic_attendance_records (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id UUID NOT NULL,
  person_id TEXT NOT NULL,
  person_name_bn TEXT CHECK (char_length(person_name_bn) <= 120),
  person_name_en TEXT CHECK (char_length(person_name_en) <= 120),
  status TEXT NOT NULL
    CHECK (status IN ('present','absent','late','on_leave')),
  reason TEXT CHECK (char_length(reason) <= 500),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- No unexplained absence or leave, enforced in the database too.
  CHECK (status NOT IN ('absent','on_leave')
      OR (reason IS NOT NULL AND btrim(reason) <> '')),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, session_id, person_id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES academic_attendance_sessions (tenant_id, id)
    ON DELETE RESTRICT
);
CREATE INDEX academic_attendance_records_person_idx
  ON academic_attendance_records (tenant_id, person_id);

CREATE TABLE academic_attendance_corrections (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id UUID NOT NULL,
  record_id UUID NOT NULL,
  person_id TEXT NOT NULL,
  old_status TEXT NOT NULL
    CHECK (old_status IN ('present','absent','late','on_leave')),
  new_status TEXT NOT NULL
    CHECK (new_status IN ('present','absent','late','on_leave')),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  requested_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  decided_by TEXT,
  decision_note TEXT CHECK (char_length(decision_note) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ,
  CHECK (old_status <> new_status),
  -- No self-approval, enforced in the database too.
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK ((status = 'pending' AND decided_by IS NULL
          AND decided_at IS NULL)
      OR (status <> 'pending' AND decided_by IS NOT NULL
          AND decided_at IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES academic_attendance_sessions (tenant_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, record_id)
    REFERENCES academic_attendance_records (tenant_id, id)
    ON DELETE RESTRICT
);
-- At most one pending correction per record.
CREATE UNIQUE INDEX academic_attendance_corrections_pending_uq
  ON academic_attendance_corrections (tenant_id, record_id)
  WHERE status = 'pending';
CREATE INDEX academic_attendance_corrections_session_idx
  ON academic_attendance_corrections (tenant_id, session_id, created_at);

CREATE TABLE academic_attendance_notifications (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id UUID NOT NULL,
  record_id UUID NOT NULL,
  student_id TEXT NOT NULL,
  date DATE NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('present','absent','late','on_leave')),
  kind TEXT NOT NULL
    CHECK (kind IN ('guardian_absence','guardian_long_absence')),
  -- Outbox intent only; delivery is the host's job, never claimed.
  delivery TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery IN ('pending','sent','failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES academic_attendance_sessions (tenant_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, record_id)
    REFERENCES academic_attendance_records (tenant_id, id)
    ON DELETE RESTRICT
);
CREATE INDEX academic_attendance_notifications_pending_idx
  ON academic_attendance_notifications (tenant_id, delivery, created_at);

CREATE TABLE academic_attendance_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  session_id UUID,
  -- Counts only: absence reasons and names never enter the audit log.
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES academic_attendance_sessions (tenant_id, id)
    ON DELETE RESTRICT
);
CREATE INDEX academic_attendance_audit_session_idx
  ON academic_attendance_audit (tenant_id, session_id, created_at);

ALTER TABLE academic_attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_records FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_corrections FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_attendance_audit FORCE ROW LEVEL SECURITY;

COMMIT;

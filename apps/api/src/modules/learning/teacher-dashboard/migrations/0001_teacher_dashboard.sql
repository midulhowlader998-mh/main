-- Teacher dashboard (steps 341-345): teacher_dashboard_assignments,
-- teacher_dashboard_class_summaries,
-- teacher_dashboard_pending_marking_queue, teacher_dashboard_widgets,
-- teacher_dashboard_audit. The spec names (teacher_assignments,
-- class_summaries, pending_marking_queue, teacher_dashboard_widgets)
-- carry the teacher_dashboard_ prefix because neighbouring learning
-- topics work in the same module in parallel. Summaries are a stored
-- copy of one computation from source rows, never a second truth, and
-- the small-group suppression rule is bound at the data layer: an
-- average for fewer than 5 assessed learners cannot be stored. The
-- pending queue holds submission references only — no learner id,
-- name, contact or age column exists. Every row carries tenant_id;
-- RLS is enabled and forced with no permissive policy for the app
-- role (service sets app.tenant_id and the Coordinator adds the
-- scoped policy when wiring). NOT YET RUN against a live PostgreSQL
-- in this workspace.
BEGIN;

CREATE TABLE teacher_dashboard_assignments (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  subject_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive')),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, teacher_id, class_id, subject_id)
);
CREATE INDEX teacher_dashboard_assignments_teacher_idx
  ON teacher_dashboard_assignments (tenant_id, teacher_id, status);

CREATE TABLE teacher_dashboard_class_summaries (
  tenant_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  subject_id TEXT NOT NULL DEFAULT '',
  learner_count INT NOT NULL CHECK (learner_count >= 0),
  assessed_learners INT CHECK (assessed_learners >= 0),
  average_percent NUMERIC(5, 1)
    CHECK (average_percent BETWEEN 0 AND 100),
  pending_marking_count INT NOT NULL DEFAULT 0
    CHECK (pending_marking_count >= 0),
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, class_id, subject_id),
  -- Small-group suppression: no stored average under 5 assessed.
  CHECK (average_percent IS NULL OR assessed_learners >= 5)
);

CREATE TABLE teacher_dashboard_pending_marking_queue (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  submission_ref TEXT NOT NULL,
  class_id TEXT NOT NULL,
  subject_id TEXT,
  teacher_id TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('assignment', 'exam', 'homework', 'quiz', 'other')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'marked', 'withdrawn')),
  submitted_at TIMESTAMPTZ,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, submission_ref)
);
CREATE INDEX teacher_dashboard_pending_scope_idx
  ON teacher_dashboard_pending_marking_queue
  (tenant_id, teacher_id, status, class_id);

CREATE TABLE teacher_dashboard_widgets (
  tenant_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  widget_key TEXT NOT NULL
    CHECK (widget_key IN ('classes', 'pending_marking',
                          'weak_topics', 'upcoming')),
  position INT NOT NULL CHECK (position >= 0),
  visible BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (tenant_id, teacher_id, widget_key)
);

CREATE TABLE teacher_dashboard_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  class_id TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

ALTER TABLE teacher_dashboard_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_class_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_class_summaries FORCE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_pending_marking_queue
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_pending_marking_queue
  FORCE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_widgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_widgets FORCE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_dashboard_audit FORCE ROW LEVEL SECURITY;

COMMIT;

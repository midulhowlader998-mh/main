-- Student dashboard (steps 346-350): student_dashboard_cache,
-- next_lesson_suggestions, student_widgets, enrollment_summaries,
-- student_dashboard_audit. The cache is a stored copy of one
-- computed view, never a second truth and never served as fresh;
-- suggestions record what the recommender chose from the learner's
-- own incomplete enrollments (no sponsored/ad row type exists).
-- Every row carries tenant_id + learner_id; RLS is enabled and
-- forced with no permissive policy for the app role (service sets
-- app.tenant_id and the Coordinator adds the scoped policy when
-- wiring). Suggestions and audit are append-only: no UPDATE/DELETE
-- grants are issued to the app role here. Child-data minimisation:
-- no name, contact, age, photo, device or ranking columns exist.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE student_dashboard_cache (
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  enrolled_courses INT NOT NULL CHECK (enrolled_courses >= 0),
  active_courses INT NOT NULL CHECK (active_courses >= 0),
  completed_courses INT NOT NULL CHECK (completed_courses >= 0),
  completed_lessons INT NOT NULL CHECK (completed_lessons >= 0),
  total_lessons INT NOT NULL CHECK (total_lessons >= completed_lessons),
  partial BOOLEAN NOT NULL DEFAULT FALSE,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, learner_id)
);

CREATE TABLE next_lesson_suggestions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  course_id TEXT,
  lesson_id TEXT,
  -- Only the learner's own learning state can produce a suggestion;
  -- there is no sponsored/advertised reason value.
  reason TEXT NOT NULL CHECK (reason IN
    ('continue_course','start_course','all_completed',
     'start_path','no_next_lesson_available')),
  state TEXT NOT NULL CHECK (state IN
    ('ready','no_courses','all_completed','blocked')),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (state <> 'ready' OR (course_id IS NOT NULL AND lesson_id IS NOT NULL))
);
CREATE INDEX next_lesson_suggestions_scope_idx
  ON next_lesson_suggestions (tenant_id, learner_id, at);

-- Learner widget layout preference only; widget numbers always
-- come from their source systems, never from this table.
CREATE TABLE student_widgets (
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  widget_key TEXT NOT NULL CHECK (widget_key IN
    ('progress','streak','mistakes','languagePath')),
  position INT NOT NULL CHECK (position >= 0),
  hidden BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (tenant_id, learner_id, widget_key)
);

CREATE TABLE enrollment_summaries (
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','completed','paused')),
  total_lessons INT NOT NULL CHECK (total_lessons >= 0),
  completed_lessons INT NOT NULL
    CHECK (completed_lessons >= 0 AND completed_lessons <= total_lessons),
  next_lesson_id TEXT,
  last_activity_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, learner_id, course_id),
  CHECK (status <> 'completed' OR next_lesson_id IS NULL)
);
CREATE INDEX enrollment_summaries_scope_idx
  ON enrollment_summaries (tenant_id, learner_id, status);

CREATE TABLE student_dashboard_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  form TEXT NOT NULL CHECK (form IN ('full','guardian_summary')),
  action TEXT NOT NULL,
  partial BOOLEAN NOT NULL DEFAULT FALSE,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

ALTER TABLE student_dashboard_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_dashboard_cache FORCE ROW LEVEL SECURITY;
ALTER TABLE next_lesson_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE next_lesson_suggestions FORCE ROW LEVEL SECURITY;
ALTER TABLE student_widgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_widgets FORCE ROW LEVEL SECURITY;
ALTER TABLE enrollment_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE enrollment_summaries FORCE ROW LEVEL SECURITY;
ALTER TABLE student_dashboard_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_dashboard_audit FORCE ROW LEVEL SECURITY;

COMMIT;

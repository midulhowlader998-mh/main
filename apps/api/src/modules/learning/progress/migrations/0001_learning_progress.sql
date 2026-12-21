-- Learning progress (steps 301-305): learning_progress_events,
-- learning_progress_lesson_progress, learning_progress_course_snapshots,
-- learning_progress_recalculation_jobs, learning_progress_audit,
-- learning_progress_idempotency. The spec names (progress_events,
-- lesson_progress, course_progress_snapshots,
-- progress_recalculation_jobs) carry the learning_progress_ prefix
-- because neighbouring learning topics work in the same module in
-- parallel. Progress is derived from recorded events only; snapshots
-- are a stored copy of one recalculation, never a second truth.
-- Every row carries tenant_id; RLS is enabled and forced with no
-- permissive policy for the app role (service sets app.tenant_id and
-- the Coordinator adds the scoped policy when wiring). Events, audit
-- and snapshots are append-only: no UPDATE/DELETE grants are issued
-- to the app role here. Child-data minimisation: no name, contact,
-- age, device or evidence reference columns exist — evidence is a
-- hash only. NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE learning_progress_events (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('lesson_started','lesson_progress','lesson_completed',
                    'lesson_reopened','exercise_completed')),
  -- Partial progress is <100 by construction; completion is its own
  -- event type, so a percent can never fabricate a completion.
  percent INT CHECK (percent BETWEEN 0 AND 99),
  score INT CHECK (score BETWEEN 0 AND 100),
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL
    CHECK (source IN ('self_reported','verified','teacher_marked')),
  evidence_hash TEXT CHECK (char_length(evidence_hash) <= 128),
  occurred_at TIMESTAMPTZ,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (type <> 'lesson_progress' OR percent IS NOT NULL),
  CHECK (type <> 'exercise_completed' OR score IS NOT NULL),
  CHECK (verified = FALSE OR source IN ('verified','teacher_marked')),
  UNIQUE (tenant_id, id)
);
CREATE INDEX learning_progress_events_scope_idx ON learning_progress_events
  (tenant_id, learner_id, course_id, at);

-- Derived per-lesson rollup, rewritten only by recalculation from
-- events; kept for fast reads, never edited by callers.
CREATE TABLE learning_progress_lesson_progress (
  tenant_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  state TEXT NOT NULL
    CHECK (state IN ('not_started','in_progress','completed')),
  partial_percent INT NOT NULL DEFAULT 0 CHECK (partial_percent BETWEEN 0 AND 100),
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  last_activity_at TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, course_id, lesson_id, learner_id),
  CHECK (state <> 'completed' OR partial_percent = 100)
);

CREATE TABLE learning_progress_course_snapshots (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  total_lessons INT NOT NULL CHECK (total_lessons >= 0),
  completed_lessons INT NOT NULL CHECK (completed_lessons >= 0),
  verified_completed_lessons INT NOT NULL CHECK (verified_completed_lessons >= 0),
  percent INT NOT NULL CHECK (percent BETWEEN 0 AND 100),
  verified_percent INT NOT NULL CHECK (verified_percent BETWEEN 0 AND 100),
  edition_no INT CHECK (edition_no >= 1),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (completed_lessons <= total_lessons),
  CHECK (verified_completed_lessons <= completed_lessons),
  UNIQUE (tenant_id, id)
);
CREATE INDEX learning_progress_snapshots_scope_idx
  ON learning_progress_course_snapshots (tenant_id, learner_id, course_id, at);

CREATE TABLE learning_progress_recalculation_jobs (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  snapshot_id UUID,
  error_code TEXT CHECK (char_length(error_code) <= 80),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'failed' OR error_code IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, snapshot_id)
    REFERENCES learning_progress_course_snapshots (tenant_id, id)
);

CREATE TABLE learning_progress_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE learning_progress_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE learning_progress_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_events FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_lesson_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_lesson_progress FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_course_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_course_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_recalculation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_recalculation_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_progress_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

-- Institution dashboard (steps 351-355): institution_summaries,
-- institution_metrics_snapshots, institution_widgets,
-- institution_dashboard_audit. Mirrors service.js. Aggregate rows
-- only — no individual child/student columns exist in this schema.
-- Every row carries tenant_id + institution_id; RLS is enabled and
-- forced with no permissive policy for the app role (the service
-- sets app.tenant_id and the Coordinator adds the scoped policy
-- when wiring). Suppressed breakdowns store NULL metrics with
-- suppressed = true, enforced by CHECK. NOT YET RUN against a live
-- PostgreSQL in this workspace.
BEGIN;

CREATE TABLE institution_summaries (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready','partial','blocked')),
  is_empty BOOLEAN NOT NULL DEFAULT false,
  student_count BIGINT CHECK (student_count >= 0),
  teacher_count BIGINT CHECK (teacher_count >= 0),
  class_count BIGINT CHECK (class_count >= 0),
  course_count BIGINT CHECK (course_count >= 0),
  assessed_count BIGINT CHECK (assessed_count >= 0),
  reconciliation_matches BOOLEAN,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, institution_id)
);

CREATE TABLE institution_metrics_snapshots (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready','partial','blocked')),
  is_empty BOOLEAN NOT NULL DEFAULT false,
  student_count BIGINT CHECK (student_count >= 0),
  teacher_count BIGINT CHECK (teacher_count >= 0),
  class_count BIGINT CHECK (class_count >= 0),
  course_count BIGINT CHECK (course_count >= 0),
  -- NULL when the result breakdown is small-group suppressed.
  assessed_count BIGINT CHECK (assessed_count >= 0),
  results_suppressed BOOLEAN NOT NULL DEFAULT false,
  reconciliation_matches BOOLEAN,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT results_suppressed OR assessed_count IS NULL),
  UNIQUE (tenant_id, id)
);
CREATE INDEX institution_metrics_snapshots_scope_idx
  ON institution_metrics_snapshots
  (tenant_id, institution_id, captured_at DESC);

-- Per-class aggregate breakdown attached to a snapshot. Aggregate
-- counts only; a suppressed class stores NULL metrics.
CREATE TABLE institution_class_metrics (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  snapshot_id UUID NOT NULL,
  class_id TEXT NOT NULL,
  branch_id TEXT,
  student_count BIGINT NOT NULL CHECK (student_count >= 0),
  assessed_count BIGINT CHECK (assessed_count >= 0),
  passed_count BIGINT CHECK (passed_count >= 0),
  average_score NUMERIC(5,2) CHECK (average_score BETWEEN 0 AND 100),
  suppressed BOOLEAN NOT NULL DEFAULT false,
  CHECK (passed_count IS NULL OR assessed_count IS NULL
    OR passed_count <= assessed_count),
  CHECK (NOT suppressed OR (assessed_count IS NULL
    AND passed_count IS NULL AND average_score IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, snapshot_id, class_id),
  FOREIGN KEY (tenant_id, snapshot_id)
    REFERENCES institution_metrics_snapshots (tenant_id, id)
    ON DELETE CASCADE
);
CREATE INDEX institution_class_metrics_scope_idx
  ON institution_class_metrics (tenant_id, institution_id, snapshot_id);

CREATE TABLE institution_widgets (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  widget_key TEXT NOT NULL CHECK (widget_key IN (
    'enrollment','teachers','classes','courses','results',
    'admissions','branches','reports')),
  visible BOOLEAN NOT NULL DEFAULT true,
  position INT NOT NULL CHECK (position >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, account_id, widget_key)
);

CREATE TABLE institution_dashboard_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  institution_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX institution_dashboard_audit_idx
  ON institution_dashboard_audit (tenant_id, institution_id, created_at);

ALTER TABLE institution_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_summaries FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_metrics_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_metrics_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_class_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_class_metrics FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_widgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_widgets FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_dashboard_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_dashboard_audit FORCE ROW LEVEL SECURITY;

COMMIT;

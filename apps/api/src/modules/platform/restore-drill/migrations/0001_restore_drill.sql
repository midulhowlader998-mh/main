-- Steps 156-160: restore drills. Platform-level records: which verified
-- backup was restored into which isolated drill environment, every
-- check that ran, and the teardown record. Row data is never stored
-- here — table names and counts only. backup_artifacts belongs to the
-- backup topic (151-155); the FK to it is added by the Coordinator once
-- migration ordering is fixed, so backup_artifact_id is text + index.
CREATE TABLE IF NOT EXISTS restore_drills (
  id uuid PRIMARY KEY,
  backup_artifact_id text NOT NULL,
  environment_id text NOT NULL
    CHECK (environment_id ~ '^drill-[a-z0-9][a-z0-9-]{2,62}$'),
  status text NOT NULL CHECK (status IN
    ('running', 'passed', 'failed', 'incomplete', 'teardown_failed')),
  requested_by text NOT NULL,
  requested_by_role text NOT NULL
    CHECK (requested_by_role = 'platform_admin'),
  idempotency_key text,
  manifest jsonb NOT NULL,
  teardown_status text NOT NULL DEFAULT 'pending'
    CHECK (teardown_status IN ('pending', 'deleted', 'failed')),
  teardown_completed_at timestamptz,
  alert boolean NOT NULL DEFAULT false,
  audit_failed boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms bigint CHECK (duration_ms IS NULL OR duration_ms >= 0),
  UNIQUE (requested_by, idempotency_key)
);

CREATE TABLE IF NOT EXISTS drill_checks (
  id uuid PRIMARY KEY,
  drill_id uuid NOT NULL REFERENCES restore_drills (id) ON DELETE CASCADE,
  check_key text NOT NULL CHECK (check_key IN
    ('environment_isolation', 'secret_isolation', 'artifact_opened',
     'migration_version', 'table_counts', 'file_store', 'smoke_flow',
     'teardown')),
  status text NOT NULL CHECK (status IN ('pass', 'fail', 'blocked')),
  expected jsonb,
  actual jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drill_id, check_key)
);

CREATE INDEX IF NOT EXISTS restore_drills_backup_idx
  ON restore_drills (backup_artifact_id);
CREATE INDEX IF NOT EXISTS restore_drills_started_idx
  ON restore_drills (started_at DESC);
CREATE INDEX IF NOT EXISTS drill_checks_drill_idx
  ON drill_checks (drill_id);

-- Platform service data: RLS forced, no permissive policy for the app
-- role (tenant/member sessions can read nothing here); only the
-- platform service role writes and the admin/QA/security read paths go
-- through the service layer.
ALTER TABLE restore_drills ENABLE ROW LEVEL SECURITY;
ALTER TABLE restore_drills FORCE ROW LEVEL SECURITY;
ALTER TABLE drill_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE drill_checks FORCE ROW LEVEL SECURITY;

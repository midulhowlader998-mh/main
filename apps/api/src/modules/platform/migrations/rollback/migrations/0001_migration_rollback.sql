-- Steps 186-190: down migration / rollback. Platform-level records:
-- hash-bound rollback plans (ordered steps, classification, declared
-- data loss, drill result) and rollback runs (approval, completed /
-- remaining steps, post-rollback verification). Row data and SQL are
-- never stored here. schema_migrations / migration_runs belong to the
-- migrations topic (181-185) and backup_artifacts to the backup topic
-- (151-155); FKs to them are added by the Coordinator once migration
-- ordering is fixed, so those references are text + index for now.
CREATE TABLE IF NOT EXISTS migration_rollback_plans (
  id uuid PRIMARY KEY,
  plan_hash text NOT NULL CHECK (plan_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN
    ('planned', 'drill_passed', 'drill_failed', 'executed',
     'partial_failed', 'verification_failed')),
  decision text NOT NULL CHECK (decision IN
    ('down_migration', 'restore_from_backup')),
  from_version text NOT NULL,
  target_version text,
  data_loss jsonb NOT NULL DEFAULT '[]'::jsonb,
  requires_backup boolean NOT NULL DEFAULT false,
  backup_artifact_id text,
  drill jsonb,
  audit_failed boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_by_role text NOT NULL
    CHECK (created_by_role IN ('architect', 'platform_admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A destructive or irreversible plan without a backup is invalid
  -- at the data layer too, not only in the service.
  CHECK (requires_backup = false OR backup_artifact_id IS NOT NULL),
  CHECK (decision <> 'restore_from_backup'
         OR backup_artifact_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS migration_rollback_steps (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL
    REFERENCES migration_rollback_plans (id) ON DELETE CASCADE,
  step_order integer NOT NULL CHECK (step_order >= 1),
  version text NOT NULL,
  sequence integer NOT NULL CHECK (sequence >= 1),
  classification text NOT NULL CHECK (classification IN
    ('reversible', 'reversible_with_data_loss', 'irreversible')),
  data_loss jsonb NOT NULL DEFAULT '[]'::jsonb,
  down_ref text,
  down_checksum text,
  UNIQUE (plan_id, step_order),
  UNIQUE (plan_id, version)
);

CREATE TABLE IF NOT EXISTS migration_rollback_runs (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL
    REFERENCES migration_rollback_plans (id) ON DELETE RESTRICT,
  plan_hash text NOT NULL CHECK (plan_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN
    ('running', 'succeeded', 'partial_failed', 'verification_failed')),
  completed_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  remaining_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  data_loss jsonb NOT NULL DEFAULT '[]'::jsonb,
  backup_artifact_id text,
  requested_by text NOT NULL,
  approved_by text NOT NULL,
  approved_by_role text NOT NULL
    CHECK (approved_by_role IN ('architect', 'platform_admin')),
  idempotency_key text,
  alert boolean NOT NULL DEFAULT false,
  audit_failed boolean NOT NULL DEFAULT false,
  error_code text,
  verification jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  -- Nobody approves their own rollback, enforced in the data layer.
  CHECK (approved_by <> requested_by),
  UNIQUE (requested_by, idempotency_key)
);

CREATE INDEX IF NOT EXISTS migration_rollback_plans_created_idx
  ON migration_rollback_plans (created_at DESC);
CREATE INDEX IF NOT EXISTS migration_rollback_plans_backup_idx
  ON migration_rollback_plans (backup_artifact_id);
CREATE INDEX IF NOT EXISTS migration_rollback_steps_plan_idx
  ON migration_rollback_steps (plan_id, step_order);
CREATE INDEX IF NOT EXISTS migration_rollback_runs_plan_idx
  ON migration_rollback_runs (plan_id);
CREATE INDEX IF NOT EXISTS migration_rollback_runs_started_idx
  ON migration_rollback_runs (started_at DESC);

-- Platform service data: RLS forced, no permissive policy for the app
-- role (tenant/member sessions can read nothing here); only the
-- platform service role writes and the admin/architect/QA/security
-- read paths go through the service layer. In particular a rollback
-- can never delete these records to erase its own history: the
-- service rejects protected targets and runs reference plans with
-- ON DELETE RESTRICT.
ALTER TABLE migration_rollback_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_rollback_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE migration_rollback_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_rollback_steps FORCE ROW LEVEL SECURITY;
ALTER TABLE migration_rollback_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_rollback_runs FORCE ROW LEVEL SECURITY;

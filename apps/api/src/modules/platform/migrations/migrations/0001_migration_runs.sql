-- Migration gate + record (steps 181-185).
-- schema_migrations(id, checksum, applied_at, execution_ms) already
-- exists and is owned by the packages/db runner -- it is NOT
-- recreated or altered here. This migration adds migration_runs:
-- one row per apply attempt (applied / up-to-date / blocked /
-- failed), so a blocked or half-finished run is on record with its
-- honest outcome, never silently absent and never marked success.
-- Run with scope "platform_migrations" via packages/db cli.
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE migration_runs (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope ~ '^[a-z][a-z0-9_-]{0,62}$'),
  environment TEXT NOT NULL
    CHECK (environment IN ('production','staging','copy')),
  status TEXT NOT NULL
    CHECK (status IN ('running','applied','up-to-date','blocked','failed')),
  actor_id TEXT NOT NULL,
  reviewer_id TEXT,
  backup_run_id TEXT,
  plan_hash TEXT NOT NULL CHECK (plan_hash ~ '^[0-9a-f]{64}$'),
  planned_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  applied_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  failed_id TEXT,
  error_code TEXT,
  partial_ddl_possible BOOLEAN NOT NULL DEFAULT FALSE,
  planned_count INT NOT NULL DEFAULT 0 CHECK (planned_count >= 0),
  applied_count INT NOT NULL DEFAULT 0 CHECK (applied_count >= 0),
  already_applied_count INT NOT NULL DEFAULT 0
    CHECK (already_applied_count >= 0),
  CHECK (applied_count <= planned_count),
  -- A failed/blocked run must say why; an applied run must not
  -- carry an error code. Success is never faked in the record.
  CHECK ((status IN ('failed','blocked')) = (error_code IS NOT NULL)),
  CHECK (status <> 'applied' OR applied_count = planned_count),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  CHECK (finished_at IS NULL OR finished_at >= started_at)
);
CREATE INDEX migration_runs_scope_started_idx
  ON migration_runs (scope, started_at DESC);
CREATE INDEX migration_runs_status_idx
  ON migration_runs (status, started_at DESC);

-- RLS: service-role only (no permissive policy for the app role
-- under FORCE). Migration state is platform-level, carries no
-- tenant column and no tenant data; admins read it through the
-- status API, never the table directly.
ALTER TABLE migration_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_runs FORCE ROW LEVEL SECURITY;

COMMIT;

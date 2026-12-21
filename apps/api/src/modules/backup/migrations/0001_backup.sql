-- Backup (steps 151-155): run record, artifact metadata and
-- verification results for platform/backup. Deliberately NO column
-- for key material, backup content or storage credentials, and no
-- download URL: the encryption key lives in the secret vault apart
-- from the artifact, and only its key_id is recorded here. A run is
-- 'verified' only after a passed backup_verification row; stored
-- alone ('awaiting_verification') is not success. NOT YET RUN against
-- a live PostgreSQL in this workspace -- static reading only.
BEGIN;

CREATE TABLE backup_runs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('running',
    'awaiting_verification', 'verified', 'verification_failed',
    'failed', 'pruned')),
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('manual', 'scheduled')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  error_code TEXT,
  CHECK (status <> 'verified' OR verified_at IS NOT NULL),
  CHECK (status <> 'awaiting_verification' OR finished_at IS NOT NULL)
);
CREATE INDEX backup_runs_started_idx ON backup_runs (started_at DESC);
CREATE INDEX backup_runs_status_idx ON backup_runs (status);

CREATE TABLE backup_artifacts (
  run_id TEXT PRIMARY KEY REFERENCES backup_runs(id),
  status TEXT NOT NULL CHECK (status IN ('stored', 'incomplete', 'pruned')),
  storage_key TEXT,
  size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  file_count INT NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  total_plain_bytes BIGINT NOT NULL DEFAULT 0 CHECK (total_plain_bytes >= 0),
  sha256 TEXT,
  key_id TEXT NOT NULL,
  encryption TEXT NOT NULL CHECK (encryption = 'aes-256-gcm'),
  CHECK (status <> 'stored' OR (storage_key IS NOT NULL
    AND sha256 IS NOT NULL AND size_bytes > 0))
);

CREATE TABLE backup_verification (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES backup_runs(id),
  result TEXT NOT NULL CHECK (result IN ('passed', 'failed', 'error')),
  code TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (result = 'passed' OR code IS NOT NULL)
);
CREATE INDEX backup_verification_run_idx ON backup_verification (run_id);

-- RLS: platform-level tables, service-role only. No permissive policy
-- for the app role under FORCE: tenant sessions can neither read nor
-- write backup metadata, matching the runtime rule that only
-- platform_admin (and the scheduled system job) touches backups.
ALTER TABLE backup_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE backup_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE backup_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE backup_artifacts FORCE ROW LEVEL SECURITY;
ALTER TABLE backup_verification ENABLE ROW LEVEL SECURITY;
ALTER TABLE backup_verification FORCE ROW LEVEL SECURITY;

COMMIT;

-- File verification jobs (steps 86-90). Owner: files/verification only.
-- One row per (file, content hash) verification. Honesty in SQL too:
-- 'cleared' requires a named scanner, scanned_at, and the scanned hash
-- equal to the content hash; 'blocked' requires a reason. Bytes and
-- scanner detail are not user-visible columns (detail is ops-only).
BEGIN;
CREATE TABLE files_verification_jobs (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL,
  owner_id      text NOT NULL,
  file_id       text NOT NULL,
  sha256        text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  declared_ext  text NOT NULL CHECK (declared_ext ~ '^[a-z0-9]{1,10}$'),
  detected_type text,
  status        text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','cleared','blocked','unavailable')),
  reason        text,
  scanner       text,
  scanned_sha256 text CHECK (scanned_sha256 IS NULL OR scanned_sha256 ~ '^[a-f0-9]{64}$'),
  scanned_at    timestamptz,
  scan_detail   text CHECK (scan_detail IS NULL OR char_length(scan_detail) <= 500),
  attempts      integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  manual_revalidations integer NOT NULL DEFAULT 0 CHECK (manual_revalidations >= 0),
  next_attempt_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, file_id, sha256),
  CHECK (status <> 'cleared' OR (scanner IS NOT NULL AND scanned_at IS NOT NULL
                                  AND scanned_sha256 = sha256)),
  CHECK (status <> 'blocked' OR reason IS NOT NULL),
  CHECK (status <> 'unavailable' OR reason IS NOT NULL)
);
CREATE INDEX files_verification_due ON files_verification_jobs (status, next_attempt_at)
  WHERE status IN ('queued','unavailable');
ALTER TABLE files_verification_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE files_verification_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY files_verification_tenant_isolation ON files_verification_jobs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
COMMIT;

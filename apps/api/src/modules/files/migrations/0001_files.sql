-- Files module schema (PostgreSQL). Owner: files module only.
-- Metadata/lifecycle only: file bytes live in host object storage under
-- storage_key; there is deliberately no bytea/content column and no signing
-- secret column. Scan honesty is enforced in SQL too: scan_status defaults
-- to 'pending', and 'clean'/'infected' require scanner + scanned_at, so no
-- row can claim a verdict nobody produced. tenant_id + RLS on tenant tables.

BEGIN;

CREATE TABLE files_files (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  owner_id        text NOT NULL,
  visibility      text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','tenant')),
  filename        text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255
                    AND filename !~ '[/\\]' AND filename !~ '[[:cntrl:]]'),
  extension       text NOT NULL CHECK (extension ~ '^[a-z0-9]{1,10}$'),
  content_type    text NOT NULL,
  category        text NOT NULL CHECK (category IN
                    ('image','document','archive','audio','video')),
  size_bytes      bigint NOT NULL CHECK (size_bytes >= 1),
  sha256          text CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  storage_key     text NOT NULL UNIQUE,  -- opaque tenant-scoped key, never the filename
  status          text NOT NULL DEFAULT 'pending_upload' CHECK (status IN
                    ('pending_upload','uploaded','available','quarantined',
                     'rejected','expired','deleted')),
  scan_status     text NOT NULL DEFAULT 'pending' CHECK (scan_status IN
                    ('pending','clean','infected','error')),
  scanner         text,
  scanned_at      timestamptz,
  scan_detail     text CHECK (scan_detail IS NULL OR char_length(scan_detail) <= 500),
  declaration_hash text NOT NULL,
  idempotency_key text,
  upload_expires_at timestamptz NOT NULL,
  completed_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- A verdict requires a named scanner and a time; 'available' requires clean.
  CHECK (scan_status = 'pending' OR (scanner IS NOT NULL AND scanned_at IS NOT NULL)),
  CHECK (status <> 'available' OR scan_status = 'clean'),
  CHECK (status <> 'quarantined' OR scan_status = 'infected'),
  CHECK (status NOT IN ('uploaded','available','quarantined') OR completed_at IS NOT NULL)
);
CREATE UNIQUE INDEX files_idempotency_once
  ON files_files (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX files_tenant_listing ON files_files (tenant_id, created_at, id)
  WHERE status <> 'deleted';
CREATE INDEX files_pending_scan ON files_files (scan_status, created_at)
  WHERE status = 'uploaded';
CREATE INDEX files_pending_expiry ON files_files (upload_expires_at)
  WHERE status = 'pending_upload';

-- Quota accounting mirrors quota.js: reserved (pending) + stored both count.
CREATE TABLE files_quota_usage (
  tenant_id      text PRIMARY KEY,
  reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  stored_bytes   bigint NOT NULL DEFAULT 0 CHECK (stored_bytes >= 0),
  file_count     integer NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  pending_count  integer NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
  limits         jsonb NOT NULL DEFAULT '{}',  -- {maxStorageBytes,maxFiles,maxPendingUploads}
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Signed links are stateless HMAC tokens; only revocations/redemptions persist.
CREATE TABLE files_link_revocations (
  jti        text PRIMARY KEY,
  tenant_id  text NOT NULL,
  file_id    text NOT NULL REFERENCES files_files(id),
  revoked_by text,
  revoked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE files_link_redemptions (
  jti            text PRIMARY KEY,
  tenant_id      text NOT NULL,
  file_id        text NOT NULL REFERENCES files_files(id),
  downloads_used integer NOT NULL DEFAULT 0 CHECK (downloads_used >= 0),
  last_used_at   timestamptz
);

CREATE TABLE files_kill_switches (
  scope      text PRIMARY KEY CHECK (scope IN ('module','uploads','downloads','signedLinks')),
  enabled    boolean NOT NULL DEFAULT true,
  updated_by text,
  reason     text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO files_kill_switches (scope) VALUES
  ('module'), ('uploads'), ('downloads'), ('signedLinks');

CREATE TABLE files_audit_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor      text,
  action     text NOT NULL,
  tenant_id  text,
  file_id    text,
  detail     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- files_kill_switches / files_audit_log are platform ops state, reachable
-- only through the ops/admin path, never user APIs.

ALTER TABLE files_files            ENABLE ROW LEVEL SECURITY;
ALTER TABLE files_quota_usage      ENABLE ROW LEVEL SECURITY;
ALTER TABLE files_link_revocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE files_link_redemptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY files_tenant_isolation ON files_files
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY files_tenant_isolation ON files_quota_usage
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY files_tenant_isolation ON files_link_revocations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY files_tenant_isolation ON files_link_redemptions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

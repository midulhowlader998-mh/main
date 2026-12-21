-- Offline drafts (steps 371-375): synced draft copies, the recorded
-- sync queue, conflicts holding both versions, and an audit trail.
-- The device copy lives in DraftStore; offline_drafts here is the
-- server copy a sync applied. A queue row is recorded before any
-- apply attempt, so queued/retryable rows are proof of "not saved
-- yet", never a success claim. Content storage is honest: either
-- plaintext columns (encryption_at_rest = false) or AES-256-GCM
-- ciphertext columns with plaintext NULL -- never both, never a
-- claim without ciphertext. NOT YET RUN against a live PostgreSQL
-- in this workspace -- static reading only, see README.
BEGIN;

CREATE TABLE offline_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL CHECK (char_length(tenant_id) BETWEEN 3 AND 128),
  owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 3 AND 128),
  client_draft_id TEXT NOT NULL
    CHECK (client_draft_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'),
  kind TEXT NOT NULL CHECK (kind IN ('answer','comment','post','message','note')),
  target_ref TEXT CHECK (target_ref IS NULL OR
    target_ref ~ '^[A-Za-z0-9][A-Za-z0-9/_-]{0,127}$'),
  version INTEGER NOT NULL CHECK (version >= 1),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  encryption_at_rest BOOLEAN NOT NULL DEFAULT false,
  content_plaintext TEXT,
  content_ciphertext TEXT,
  content_iv TEXT,
  content_tag TEXT,
  CHECK ((encryption_at_rest AND content_plaintext IS NULL
          AND content_ciphertext IS NOT NULL AND content_iv IS NOT NULL
          AND content_tag IS NOT NULL)
      OR (NOT encryption_at_rest AND content_plaintext IS NOT NULL
          AND content_ciphertext IS NULL AND content_iv IS NULL
          AND content_tag IS NULL)),
  CHECK (content_plaintext IS NULL
         OR octet_length(content_plaintext) <= 100000),
  last_device_id TEXT NOT NULL
    CHECK (last_device_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, owner_id, client_draft_id)
);
CREATE INDEX offline_drafts_owner_idx
  ON offline_drafts (tenant_id, owner_id);

CREATE TABLE draft_sync_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq BIGINT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL CHECK (char_length(tenant_id) BETWEEN 3 AND 128),
  owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 3 AND 128),
  client_draft_id TEXT NOT NULL
    CHECK (client_draft_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'),
  client_mutation_id TEXT NOT NULL
    CHECK (client_mutation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'),
  kind TEXT NOT NULL CHECK (kind IN ('answer','comment','post','message','note')),
  target_ref TEXT CHECK (target_ref IS NULL OR
    target_ref ~ '^[A-Za-z0-9][A-Za-z0-9/_-]{0,127}$'),
  device_id TEXT NOT NULL
    CHECK (device_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'),
  base_version INTEGER NOT NULL CHECK (base_version >= 0),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  encryption_at_rest BOOLEAN NOT NULL DEFAULT false,
  content_plaintext TEXT,
  content_ciphertext TEXT,
  content_iv TEXT,
  content_tag TEXT,
  CHECK ((encryption_at_rest AND content_plaintext IS NULL
          AND content_ciphertext IS NOT NULL AND content_iv IS NOT NULL
          AND content_tag IS NOT NULL)
      OR (NOT encryption_at_rest AND content_plaintext IS NOT NULL
          AND content_ciphertext IS NULL AND content_iv IS NULL
          AND content_tag IS NULL)),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN
    ('queued','retryable_failed','synced','conflict','failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  resulting_version INTEGER CHECK (resulting_version IS NULL OR resulting_version >= 1),
  conflict_id UUID,
  error_code TEXT CHECK (error_code IS NULL OR char_length(error_code) <= 64),
  CHECK (status <> 'synced' OR resulting_version IS NOT NULL),
  CHECK (status <> 'conflict' OR conflict_id IS NOT NULL),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, owner_id, client_mutation_id)
);
CREATE INDEX draft_sync_queue_pending_idx
  ON draft_sync_queue (status, seq);
CREATE INDEX draft_sync_queue_owner_idx
  ON draft_sync_queue (tenant_id, owner_id, client_draft_id, seq);

CREATE TABLE draft_conflicts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL CHECK (char_length(tenant_id) BETWEEN 3 AND 128),
  owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 3 AND 128),
  client_draft_id TEXT NOT NULL
    CHECK (client_draft_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'),
  base_version INTEGER NOT NULL CHECK (base_version >= 0),
  server_version INTEGER NOT NULL CHECK (server_version >= 1),
  server_content_hash TEXT NOT NULL CHECK (server_content_hash ~ '^[0-9a-f]{64}$'),
  client_content_hash TEXT NOT NULL CHECK (client_content_hash ~ '^[0-9a-f]{64}$'),
  encryption_at_rest BOOLEAN NOT NULL DEFAULT false,
  server_content_plaintext TEXT,
  server_content_ciphertext TEXT,
  server_content_iv TEXT,
  server_content_tag TEXT,
  client_content_plaintext TEXT,
  client_content_ciphertext TEXT,
  client_content_iv TEXT,
  client_content_tag TEXT,
  CHECK ((encryption_at_rest
          AND server_content_plaintext IS NULL
          AND server_content_ciphertext IS NOT NULL
          AND client_content_plaintext IS NULL
          AND client_content_ciphertext IS NOT NULL)
      OR (NOT encryption_at_rest
          AND server_content_plaintext IS NOT NULL
          AND server_content_ciphertext IS NULL
          AND client_content_plaintext IS NOT NULL
          AND client_content_ciphertext IS NULL)),
  device_id TEXT NOT NULL
    CHECK (device_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolution TEXT CHECK (resolution IS NULL OR resolution IN
    ('keep_mine','keep_server','keep_both','merged')),
  resolved_version INTEGER CHECK (resolved_version IS NULL OR resolved_version >= 1),
  copy_client_draft_id TEXT CHECK (copy_client_draft_id IS NULL OR
    copy_client_draft_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'),
  CHECK ((status = 'open') = (resolution IS NULL)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX draft_conflicts_owner_idx
  ON draft_conflicts (tenant_id, owner_id, status);

ALTER TABLE draft_sync_queue
  ADD CONSTRAINT draft_sync_queue_conflict_fk
  FOREIGN KEY (conflict_id) REFERENCES draft_conflicts(id);

CREATE TABLE draft_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq BIGINT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL CHECK (char_length(tenant_id) BETWEEN 3 AND 128),
  owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 3 AND 128),
  event_type TEXT NOT NULL CHECK (event_type IN
    ('sync_queued','sync_applied','sync_duplicate_content',
     'sync_retryable_failed','sync_failed','sync_rejected',
     'conflict_created','conflict_resolved')),
  client_draft_id TEXT,
  queue_id UUID,
  conflict_id UUID,
  version INTEGER,
  error_code TEXT CHECK (error_code IS NULL OR char_length(error_code) <= 64),
  -- Audit never carries draft content: there is no content column.
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX draft_audit_events_owner_idx
  ON draft_audit_events (tenant_id, owner_id, seq);

-- RLS: a row is visible/writable only under its own tenant AND owner
-- settings. No admin-read policy: drafts are private to their owner,
-- so a platform admin session sees zero rows here.
ALTER TABLE offline_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE offline_drafts FORCE ROW LEVEL SECURITY;
ALTER TABLE draft_sync_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE draft_sync_queue FORCE ROW LEVEL SECURITY;
ALTER TABLE draft_conflicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE draft_conflicts FORCE ROW LEVEL SECURITY;
ALTER TABLE draft_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE draft_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY offline_drafts_owner ON offline_drafts
  USING (tenant_id = current_setting('app.tenant_id', true)
     AND owner_id = current_setting('app.account_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
     AND owner_id = current_setting('app.account_id', true));
CREATE POLICY draft_sync_queue_owner ON draft_sync_queue
  USING (tenant_id = current_setting('app.tenant_id', true)
     AND owner_id = current_setting('app.account_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
     AND owner_id = current_setting('app.account_id', true));
CREATE POLICY draft_conflicts_owner ON draft_conflicts
  USING (tenant_id = current_setting('app.tenant_id', true)
     AND owner_id = current_setting('app.account_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
     AND owner_id = current_setting('app.account_id', true));
CREATE POLICY draft_audit_events_owner ON draft_audit_events
  FOR SELECT USING (tenant_id = current_setting('app.tenant_id', true)
     AND owner_id = current_setting('app.account_id', true));
CREATE POLICY draft_audit_events_insert ON draft_audit_events
  FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
     AND owner_id = current_setting('app.account_id', true));

COMMIT;

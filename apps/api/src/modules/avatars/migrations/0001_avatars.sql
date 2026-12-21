-- Steps 56-60: profile photo (avatar) metadata. Bytes live in the host
-- object-storage provider (not yet configured); this schema stores only
-- metadata. There is deliberately NO column for the original image, EXIF,
-- GPS/location, filename, or any user-supplied path: originals are never
-- kept and metadata is stripped before processing.
BEGIN;
CREATE TABLE IF NOT EXISTS media_assets (
  asset_id          UUID PRIMARY KEY,
  account_id        TEXT NOT NULL,
  kind              TEXT NOT NULL DEFAULT 'avatar'
                    CHECK (kind = 'avatar'),
  status            TEXT NOT NULL CHECK (status IN (
                      'published','rejected_infected','blocked_scan_pending',
                      'blocked_storage_unconfigured',
                      'blocked_processor_unconfigured',
                      'failed_processing','failed_storage',
                      'superseded','deleted')),
  format            TEXT NOT NULL CHECK (format IN ('jpeg','png','webp')),
  width             INTEGER NOT NULL CHECK (width BETWEEN 32 AND 8000),
  height            INTEGER NOT NULL CHECK (height BETWEEN 32 AND 8000),
  orientation       INTEGER NOT NULL DEFAULT 1
                    CHECK (orientation BETWEEN 1 AND 8),
  source_sha256     CHAR(64) NOT NULL
                    CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  source_byte_length INTEGER NOT NULL
                    CHECK (source_byte_length BETWEEN 1 AND 5242880),
  scan_status       TEXT NOT NULL DEFAULT 'pending'
                    CHECK (scan_status IN
                      ('pending','clean','infected','error')),
  scanner_name      TEXT,
  scan_waived       BOOLEAN NOT NULL DEFAULT FALSE,
  -- [{size,width,height,format,content_type,byte_length,sha256,storage_key}]
  variants          JSONB NOT NULL DEFAULT '[]'::jsonb,
  idempotency_key   TEXT NOT NULL,
  deletion_pending_keys TEXT[] NOT NULL DEFAULT '{}',
  orphaned_keys     TEXT[] NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key),
  -- Scan honesty in SQL: publishing requires a clean scan or an explicit
  -- host waiver; an infected asset can never be published.
  CHECK (status <> 'published'
         OR scan_status = 'clean' OR scan_waived),
  CHECK (scan_status <> 'infected' OR status = 'rejected_infected'),
  CHECK (scan_status = 'pending' OR scanner_name IS NOT NULL),
  CHECK (status <> 'published' OR jsonb_array_length(variants) = 3)
);

-- Exactly one current avatar per account; the publish swap updates this
-- row in the same transaction that marks the asset published.
CREATE TABLE IF NOT EXISTS avatar_current (
  account_id  TEXT PRIMARY KEY,
  asset_id    UUID NOT NULL REFERENCES media_assets(asset_id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS media_assets_account_idx
  ON media_assets (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS media_assets_deletion_pending_idx
  ON media_assets (account_id)
  WHERE cardinality(deletion_pending_keys) > 0
     OR cardinality(orphaned_keys) > 0;
COMMIT;

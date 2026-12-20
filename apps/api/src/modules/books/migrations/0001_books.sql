-- Ebook library module schema.
-- Mirrors service.js/access.js: the paid gate is an entitlement row granted
-- only after verified payment (parent app); chapter bodies must be selected
-- ONLY after the same decideAccess() predicate passes in SQL. Metadata/TOC
-- queries must never select book_chapters.body.
-- Money is integer minor units. Soft delete only (status='archived').
-- NOT YET RUN against a live PostgreSQL in this workspace — see README.

BEGIN;

CREATE TABLE books (
  id TEXT PRIMARY KEY,
  tenant_id UUID,
  owner_id UUID NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) <= 300),
  subtitle TEXT,
  author TEXT NOT NULL CHECK (char_length(author) <= 200),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 10000),
  category TEXT,
  language TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  isbn13 TEXT CHECK (isbn13 IS NULL OR isbn13 ~ '^97[89][0-9]{10}$'),
  price_minor BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency TEXT CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','archived')),
  visibility TEXT NOT NULL DEFAULT 'public'
    CHECK (visibility IN ('public','tenant')),
  preview_chapters INT NOT NULL DEFAULT 1 CHECK (preview_chapters >= 0),
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (price_minor = 0 OR currency IS NOT NULL),
  CHECK (visibility <> 'tenant' OR tenant_id IS NOT NULL)
);
CREATE INDEX books_catalog_idx ON books (status, visibility, category, language);
CREATE INDEX books_owner_idx ON books (owner_id, status);
CREATE INDEX books_tenant_idx ON books (tenant_id, status) WHERE tenant_id IS NOT NULL;
CREATE INDEX books_tags_idx ON books USING GIN (tags);

CREATE TABLE book_chapters (
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) <= 300),
  -- Plain text chapter body. No DRM/file hosting in this module; a future
  -- object-storage move replaces body with a signed-URL reference and must
  -- keep the same entitlement check before issuing any URL.
  body TEXT NOT NULL CHECK (char_length(body) <= 500000),
  sort_order INT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (book_id, id)
);
CREATE INDEX book_chapters_order_idx ON book_chapters (book_id, sort_order);

-- The paid gate. Granted only by system/admin after server-side verified
-- payment; (source, source_ref) uniqueness makes webhook replays idempotent
-- and prevents resurrecting a revoked (refunded) grant.
CREATE TABLE book_entitlements (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id),
  source TEXT NOT NULL
    CHECK (source IN ('purchase','subscription','admin_grant','promo')),
  source_ref TEXT,
  expires_at TIMESTAMPTZ,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  granted_by TEXT NOT NULL CHECK (granted_by IN ('system','admin')),
  revoked_at TIMESTAMPTZ,
  revoke_reason TEXT,
  CHECK (source <> 'purchase' OR source_ref IS NOT NULL)
);
CREATE UNIQUE INDEX book_entitlements_source_ref_uq
  ON book_entitlements (source, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX book_entitlements_user_idx
  ON book_entitlements (user_id, book_id) WHERE revoked_at IS NULL;

CREATE TABLE book_progress (
  user_id UUID NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL,
  position_chars INT NOT NULL DEFAULT 0 CHECK (position_chars >= 0),
  current_percent NUMERIC(5,2) NOT NULL DEFAULT 0
    CHECK (current_percent BETWEEN 0 AND 100),
  furthest_percent NUMERIC(5,2) NOT NULL DEFAULT 0
    CHECK (furthest_percent BETWEEN 0 AND 100),
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  completed_at TIMESTAMPTZ,
  reading_seconds BIGINT NOT NULL DEFAULT 0 CHECK (reading_seconds >= 0),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, book_id),
  CHECK (furthest_percent >= current_percent OR completed)
);
CREATE INDEX book_progress_continue_idx
  ON book_progress (user_id, completed, last_read_at DESC);

CREATE TABLE book_bookmarks (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL,
  position_chars INT NOT NULL DEFAULT 0 CHECK (position_chars >= 0),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 1000),
  label TEXT CHECK (label IS NULL OR char_length(label) <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, book_id, chapter_id, position_chars)
);
CREATE INDEX book_bookmarks_user_idx ON book_bookmarks (user_id, book_id);

CREATE TABLE book_library_saves (
  user_id UUID NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, book_id)
);

-- Kill switch: one global row (all-zero UUID sentinel) plus per-tenant rows.
CREATE TABLE books_settings (
  tenant_id UUID PRIMARY KEY,
  killed BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID
);
INSERT INTO books_settings (tenant_id, killed) VALUES
  ('00000000-0000-0000-0000-000000000000', FALSE);

COMMIT;

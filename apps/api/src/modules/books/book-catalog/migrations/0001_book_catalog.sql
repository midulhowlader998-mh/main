-- Book catalog (steps 296-300): book_catalog_books,
-- book_catalog_chapters, book_catalog_access,
-- book_catalog_publication_reviews, book_catalog_versions,
-- book_catalog_audit, book_catalog_idempotency. The spec names
-- (books, book_chapters, book_access) carry the book_catalog_ prefix
-- because the books core beside this submodule already owns
-- books/book_chapters/book_entitlements. Every row carries tenant_id;
-- composite (tenant_id, id) foreign keys make cross-tenant references
-- impossible, RLS is forced with no permissive policy for the app
-- role (service sets app.tenant_id and the Coordinator adds the
-- scoped policy when wiring). Publish gate, rights declaration,
-- sample limit, reviewer separation and child suitability are
-- enforced in the service; the CHECKs here pin money, status, rights
-- and suitability shapes. Reviews, versions and audit are
-- append-only: no UPDATE/DELETE grants are issued to the app role
-- here. NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE book_catalog_books (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,119}$'),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  author_name TEXT CHECK (char_length(author_name) <= 200),
  publisher_name TEXT CHECK (char_length(publisher_name) <= 200),
  description_bn TEXT CHECK (char_length(description_bn) <= 5000),
  description_en TEXT CHECK (char_length(description_en) <= 5000),
  language TEXT NOT NULL DEFAULT 'bn'
    CHECK (language IN ('bn','en','other')),
  category TEXT CHECK (char_length(category) <= 120),
  cover_ref TEXT CHECK (char_length(cover_ref) <= 500),
  isbn13 TEXT CHECK (isbn13 ~ '^[0-9]{13}$'),
  price_minor BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  child_suitability TEXT
    CHECK (child_suitability IN ('all_ages','guardian_required','adults_only')),
  min_age INT NOT NULL DEFAULT 0 CHECK (min_age BETWEEN 0 AND 25),
  rights_basis TEXT
    CHECK (rights_basis IN ('own_work','licensed','public_domain')),
  rights_statement TEXT CHECK (char_length(rights_statement) <= 2000),
  licence_ref TEXT CHECK (char_length(licence_ref) <= 500),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','published','archived')),
  withdrawn_reason TEXT CHECK (char_length(withdrawn_reason) <= 1000),
  owner_id TEXT NOT NULL,
  edition_no INT NOT NULL DEFAULT 1 CHECK (edition_no >= 1),
  supersedes_id UUID,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A published book always carries its publish-gate fields, rights
  -- declaration included; licensed works always name the licence.
  CHECK (status <> 'published' OR (
    cover_ref IS NOT NULL AND description_bn IS NOT NULL AND
    description_en IS NOT NULL AND author_name IS NOT NULL AND
    publisher_name IS NOT NULL AND rights_basis IS NOT NULL AND
    rights_statement IS NOT NULL AND child_suitability IS NOT NULL AND
    (rights_basis <> 'licensed' OR licence_ref IS NOT NULL))),
  CHECK (status <> 'archived' OR withdrawn_reason IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES book_catalog_books (tenant_id, id)
);
CREATE UNIQUE INDEX book_catalog_books_slug_uq ON book_catalog_books
  (tenant_id, slug) WHERE status <> 'archived';
CREATE UNIQUE INDEX book_catalog_books_isbn_uq ON book_catalog_books
  (tenant_id, isbn13) WHERE status <> 'archived' AND isbn13 IS NOT NULL;
CREATE INDEX book_catalog_books_scope_idx ON book_catalog_books
  (tenant_id, status, language, category);

CREATE TABLE book_catalog_chapters (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  book_id UUID NOT NULL,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  position INT NOT NULL CHECK (position BETWEEN 1 AND 10000),
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  -- Opaque link into the files module. Service redacts it for readers
  -- without access except sample chapters of a published book; file
  -- delivery goes through the host port, never this raw reference.
  content_ref TEXT CHECK (char_length(content_ref) <= 500),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, book_id, position),
  FOREIGN KEY (tenant_id, book_id)
    REFERENCES book_catalog_books (tenant_id, id)
);

CREATE TABLE book_catalog_access (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  book_id UUID NOT NULL,
  reader_id TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('active','pending_payment','revoked')),
  -- Snapshot at acquisition: later price/edition changes never move it.
  price_minor_snapshot BIGINT NOT NULL CHECK (price_minor_snapshot >= 0),
  currency_snapshot TEXT NOT NULL CHECK (currency_snapshot ~ '^[A-Z]{3}$'),
  edition_no_snapshot INT NOT NULL CHECK (edition_no_snapshot >= 1),
  total_chapters_snapshot INT NOT NULL CHECK (total_chapters_snapshot >= 0),
  read_chapter_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, book_id, reader_id),
  FOREIGN KEY (tenant_id, book_id)
    REFERENCES book_catalog_books (tenant_id, id)
);

CREATE TABLE book_catalog_publication_reviews (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  book_id UUID NOT NULL,
  reviewer_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  reason TEXT CHECK (char_length(reason) <= 1000),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (decision <> 'reject' OR reason IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, book_id)
    REFERENCES book_catalog_books (tenant_id, id)
);

CREATE TABLE book_catalog_versions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  book_id UUID NOT NULL,
  edition_no INT NOT NULL CHECK (edition_no >= 1),
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rights_basis TEXT NOT NULL
    CHECK (rights_basis IN ('own_work','licensed','public_domain')),
  child_suitability TEXT NOT NULL
    CHECK (child_suitability IN ('all_ages','guardian_required','adults_only')),
  chapter_count INT NOT NULL CHECK (chapter_count >= 1),
  published_by TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, book_id, edition_no),
  FOREIGN KEY (tenant_id, book_id)
    REFERENCES book_catalog_books (tenant_id, id)
);

CREATE TABLE book_catalog_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  book_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, book_id)
    REFERENCES book_catalog_books (tenant_id, id)
);

CREATE TABLE book_catalog_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE book_catalog_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_books FORCE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_chapters FORCE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_access FORCE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_publication_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_publication_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_catalog_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

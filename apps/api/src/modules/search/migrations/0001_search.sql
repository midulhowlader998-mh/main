-- Search/discovery module schema.
-- Mirrors the in-memory reference index in service.js: documents carry
-- visibility/status/owner/shared_with so the SAME canView() rules can be
-- enforced in SQL; postings are the inverted index (normalized, stemmed
-- terms produced by normalize.js at index time — never raw user text).
-- Money is integer minor units. Soft delete only (status='archived').
-- NOT YET RUN against a live PostgreSQL in this workspace — see README.

BEGIN;

CREATE TABLE search_documents (
  id TEXT PRIMARY KEY,
  tenant_id UUID,
  owner_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'published'
    CHECK (status IN ('published','draft','archived')),
  visibility TEXT NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('public','tenant','shared','private')),
  shared_with UUID[] NOT NULL DEFAULT '{}',
  doc_type TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) <= 500),
  body TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 100000),
  tags TEXT[] NOT NULL DEFAULT '{}',
  category TEXT,
  language TEXT,
  level TEXT,
  price_minor BIGINT CHECK (price_minor IS NULL OR price_minor >= 0),
  -- Caller-normalized reputation input, 0..1. Search never invents it.
  reputation NUMERIC(4,3) NOT NULL DEFAULT 0 CHECK (reputation BETWEEN 0 AND 1),
  title_len INT NOT NULL DEFAULT 0 CHECK (title_len >= 0),
  tags_len INT NOT NULL DEFAULT 0 CHECK (tags_len >= 0),
  body_len INT NOT NULL DEFAULT 0 CHECK (body_len >= 0),
  published_at TIMESTAMPTZ,
  version_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (visibility <> 'tenant' OR tenant_id IS NOT NULL)
);
CREATE INDEX search_documents_filter_idx
  ON search_documents (status, visibility, doc_type, category, language);
CREATE INDEX search_documents_tenant_idx
  ON search_documents (tenant_id, status) WHERE tenant_id IS NOT NULL;
CREATE INDEX search_documents_owner_idx ON search_documents (owner_id, status);
CREATE INDEX search_documents_tags_idx ON search_documents USING GIN (tags);

-- Inverted index: one row per (term, document, field) with term frequency.
-- Queries MUST join search_documents and apply the visibility predicate
-- (owner / shared_with / tenant / public + status) before counting,
-- faceting or scoring, exactly as service.js does.
CREATE TABLE search_postings (
  term TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES search_documents(id) ON DELETE CASCADE,
  field TEXT NOT NULL CHECK (field IN ('title','tags','body')),
  tf INT NOT NULL CHECK (tf >= 1),
  PRIMARY KEY (term, document_id, field)
);
CREATE INDEX search_postings_document_idx ON search_postings (document_id);

-- Kill switch: one global row (all-zero UUID sentinel) plus per-tenant rows.
CREATE TABLE search_settings (
  tenant_id UUID PRIMARY KEY,
  killed BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID
);
-- Global row uses the all-zero UUID sentinel as tenant_id.
INSERT INTO search_settings (tenant_id, killed) VALUES
  ('00000000-0000-0000-0000-000000000000', FALSE);

COMMIT;

-- Search core (steps 136-140): index state, index-update queue and
-- tenant visibility beside the existing search_documents table
-- (search/migrations/0001). Queue rows carry document identity and
-- version only, never document content, so a private title cannot sit
-- in the queue table. NOT YET RUN against a live PostgreSQL in this
-- workspace -- static reading only, see README.
BEGIN;

CREATE TABLE search_index_state (
  scope TEXT PRIMARY KEY,
  tenant_id UUID,
  pending_jobs INT NOT NULL DEFAULT 0 CHECK (pending_jobs >= 0),
  documents INT NOT NULL DEFAULT 0 CHECK (documents >= 0),
  last_processed_at TIMESTAMPTZ,
  last_reindex_at TIMESTAMPTZ,
  last_error_code TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE search_index_jobs (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('upsert', 'remove')),
  version_no INT NOT NULL CHECK (version_no >= 1),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error_code TEXT,
  enqueued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (document_id)
);
CREATE INDEX search_index_jobs_enqueued_idx ON search_index_jobs (enqueued_at);

CREATE TABLE tenant_visibility (
  tenant_id UUID NOT NULL,
  document_id TEXT NOT NULL REFERENCES search_documents(id) ON DELETE CASCADE,
  visibility TEXT NOT NULL
    CHECK (visibility IN ('public', 'tenant', 'shared', 'private')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, document_id)
);
CREATE INDEX tenant_visibility_document_idx ON tenant_visibility (document_id);

-- RLS: state and jobs are service-role only (no permissive policy for
-- the app role under FORCE). tenant_visibility is readable only for
-- the caller's own tenant; writes are service-role only, mirroring the
-- runtime rule that visibility is decided server-side, never by client.
ALTER TABLE search_index_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_index_state FORCE ROW LEVEL SECURITY;
ALTER TABLE search_index_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_index_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_visibility ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_visibility FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_visibility_own_select ON tenant_visibility FOR SELECT
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));

COMMIT;

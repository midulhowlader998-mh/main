-- Steps 506-510 search quality. Prefixed names avoid collisions with the
-- existing search tables. There is deliberately no column for bought
-- placement or invented activity counts: ranking cannot be bought or filled
-- with invented activity. Sponsored rows require advertiser + disclosure
-- labels. Zero-result rows keep scrubbed normalised tokens and a count
-- only -- no raw query, actor or address column exists. NOT applied to
-- any live database by this change.
CREATE TABLE search_quality_documents (
  tenant_id text, id text NOT NULL, owner_id text NOT NULL,
  doc_type text NOT NULL CHECK (doc_type IN ('course','book','institution','theme','plugin','service','content')),
  title_bn text, title_en text, body_bn text NOT NULL DEFAULT '', body_en text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}', category text, level text, slug text,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','tenant','shared','private')),
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('published','draft','archived','deleted')),
  shared_with text[] NOT NULL DEFAULT '{}',
  verified_rating_average numeric(3,2) CHECK (verified_rating_average BETWEEN 1 AND 5),
  verified_rating_count integer NOT NULL DEFAULT 0 CHECK (verified_rating_count >= 0),
  sponsored_advertiser_id text, sponsored_label_bn text, sponsored_label_en text,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  published_at timestamptz, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK (visibility <> 'tenant' OR tenant_id IS NOT NULL),
  CHECK ((sponsored_advertiser_id IS NULL) = (sponsored_label_bn IS NULL)),
  CHECK ((sponsored_advertiser_id IS NULL) = (sponsored_label_en IS NULL)),
  CHECK (verified_rating_count > 0 OR verified_rating_average IS NULL)
);
CREATE TABLE search_quality_postings (
  tenant_id text, document_id text NOT NULL, term text NOT NULL,
  field text NOT NULL CHECK (field IN ('title','tags','body')),
  tf integer NOT NULL CHECK (tf >= 1),
  PRIMARY KEY (tenant_id, document_id, term, field),
  FOREIGN KEY (tenant_id, document_id)
    REFERENCES search_quality_documents (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX search_quality_postings_term ON search_quality_postings (term);
CREATE TABLE search_quality_synonyms (
  tenant_id text, id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('synonym','transliteration')),
  terms text[] NOT NULL CHECK (cardinality(terms) BETWEEN 2 AND 8),
  seq bigint NOT NULL, PRIMARY KEY (tenant_id, id)
);
CREATE TABLE search_quality_zero_results (
  tenant_id text, signature text NOT NULL,
  tokens text[] NOT NULL DEFAULT '{}', redacted boolean NOT NULL DEFAULT false,
  search_count bigint NOT NULL DEFAULT 0 CHECK (search_count >= 0),
  last_seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, signature),
  CHECK (NOT redacted OR cardinality(tokens) = 0)
);
CREATE TABLE search_quality_index_jobs (
  tenant_id text, id text NOT NULL, idempotency_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('upsert','delete')),
  document_id text, version integer,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error_code text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, idempotency_key)
);
CREATE TABLE search_quality_tombstones (
  tenant_id text, document_id text NOT NULL, version integer NOT NULL CHECK (version >= 1),
  seq bigint NOT NULL, PRIMARY KEY (tenant_id, document_id)
);
CREATE TABLE search_quality_events (
  tenant_id text, seq bigint NOT NULL, event_type text NOT NULL,
  document_id text, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: own-tenant rows plus platform public documents only.
-- Private/shared/owner reads run on the service role after the same
-- visibility predicate as the service; unset tenant matches no tenant row.
ALTER TABLE search_quality_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_quality_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY search_quality_documents_select ON search_quality_documents FOR SELECT
  USING ((status = 'published' AND visibility = 'public')
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY search_quality_documents_write ON search_quality_documents FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE search_quality_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_quality_postings FORCE ROW LEVEL SECURITY;
CREATE POLICY search_quality_postings_select ON search_quality_postings FOR SELECT
  USING (EXISTS (SELECT 1 FROM search_quality_documents d
    WHERE d.tenant_id IS NOT DISTINCT FROM search_quality_postings.tenant_id
      AND d.id = search_quality_postings.document_id
      AND ((d.status = 'published' AND d.visibility = 'public')
        OR d.tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))));
ALTER TABLE search_quality_synonyms ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_quality_synonyms FORCE ROW LEVEL SECURITY;
CREATE POLICY search_quality_synonyms_tenant ON search_quality_synonyms FOR ALL
  USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE search_quality_zero_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_quality_zero_results FORCE ROW LEVEL SECURITY;
CREATE POLICY search_quality_zero_results_tenant ON search_quality_zero_results FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE search_quality_index_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_quality_index_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY search_quality_index_jobs_tenant ON search_quality_index_jobs FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE search_quality_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_quality_tombstones FORCE ROW LEVEL SECURITY;
CREATE POLICY search_quality_tombstones_tenant ON search_quality_tombstones FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE search_quality_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_quality_events FORCE ROW LEVEL SECURITY;
CREATE POLICY search_quality_events_tenant ON search_quality_events FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

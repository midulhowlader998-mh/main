-- Steps 966-970 SEO. Prefixed names avoid collisions with other
-- modules (chunk names seo_page_meta/seo_structured_data/
-- seo_sitemap_entries/seo_audit_findings map onto these). Honest
-- SEO only: no rank, visitor-count or indexed-claim column
-- anywhere; no concealed-text, keyword-stuffing or cloaking column;
-- structured payloads must not carry fake review/rating/price
-- keys (the service checks recursively, these checks are the
-- at-rest backstop for top-level keys). A sitemap marked
-- submitted must carry the submission port's reference;
-- not_submitted/pending carries none, so an unconnected port can
-- never look submitted at rest. No clock column anywhere;
-- ordering is seq and last_change_label is a revision label.
-- NOT applied to any live database by this change.
CREATE TABLE platform_seo_settings (
  tenant_id text PRIMARY KEY,
  site_origin text CHECK (site_origin ~ '^https://[a-z0-9]+([.-][a-z0-9]+)+(:[0-9]{1,5})?$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
CREATE TABLE platform_seo_page_meta (
  tenant_id text NOT NULL,
  page_ref text NOT NULL CHECK (page_ref ~ '^[a-z][a-z0-9-]{1,127}$'),
  url_path text NOT NULL CHECK (url_path ~ '^/(?:[a-z0-9]+(?:[-_][a-z0-9]+)*/?)*$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  visibility text NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('public','private')),
  noindex boolean NOT NULL DEFAULT false,
  title_bn text, title_en text,
  description_bn text, description_en text,
  canonical_url text NOT NULL
    CHECK (canonical_url ~ '^/(?:[a-z0-9]+(?:[-_][a-z0-9]+)*/?)*$'),
  alternates jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(alternates) = 'array'),
  internal_links jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(internal_links) = 'array'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, page_ref),
  UNIQUE (tenant_id, url_path)
);
CREATE INDEX platform_seo_page_meta_order
  ON platform_seo_page_meta (tenant_id, status, visibility, seq);
CREATE TABLE platform_seo_structured_data (
  tenant_id text NOT NULL,
  page_ref text NOT NULL,
  schema_kind text NOT NULL
    CHECK (schema_kind IN ('WebPage','Article','BreadcrumbList',
                           'FAQPage','Organization')),
  payload_json jsonb NOT NULL
    CHECK (jsonb_typeof(payload_json) = 'object'),
  validation_status text NOT NULL DEFAULT 'validated'
    CHECK (validation_status = 'validated'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, page_ref, schema_kind),
  FOREIGN KEY (tenant_id, page_ref)
    REFERENCES platform_seo_page_meta (tenant_id, page_ref),
  -- Fake review/rating/price markers never rest here.
  CHECK (NOT (payload_json ?| ARRAY['aggregateRating','review',
    'reviews','ratingValue','reviewCount','offers','price',
    'priceCurrency','hiddenText','keywords']))
);
CREATE TABLE platform_seo_sitemap_state (
  tenant_id text PRIMARY KEY,
  content_hash text,
  submission_status text NOT NULL DEFAULT 'not_submitted'
    CHECK (submission_status IN ('not_submitted',
      'pending_port_declined','pending_port_failed',
      'pending_port_mismatch','submitted')),
  submission_ref text,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  -- Submitted requires the port's reference; anything else has none.
  CHECK ((submission_status = 'submitted'
          AND submission_ref IS NOT NULL)
         OR (submission_status <> 'submitted'
             AND submission_ref IS NULL))
);
CREATE TABLE platform_seo_sitemap_entries (
  tenant_id text NOT NULL,
  url text NOT NULL,
  page_ref text NOT NULL,
  last_change_label text NOT NULL,
  PRIMARY KEY (tenant_id, url),
  FOREIGN KEY (tenant_id, page_ref)
    REFERENCES platform_seo_page_meta (tenant_id, page_ref)
);
CREATE TABLE platform_seo_audit_findings (
  tenant_id text NOT NULL,
  page_ref text NOT NULL,
  finding_kind text NOT NULL
    CHECK (finding_kind IN ('missing_title_bn','missing_title_en',
      'missing_description_bn','missing_description_en',
      'title_too_long','description_too_long','duplicate_title',
      'broken_internal_link','canonical_broken',
      'canonical_elsewhere','hreflang_one_way',
      'hreflang_missing_target','missing_structured_data')),
  severity text NOT NULL CHECK (severity IN ('error','warning','info')),
  status text NOT NULL DEFAULT 'open' CHECK (status = 'open'),
  PRIMARY KEY (tenant_id, page_ref, finding_kind),
  FOREIGN KEY (tenant_id, page_ref)
    REFERENCES platform_seo_page_meta (tenant_id, page_ref)
);
CREATE TABLE platform_seo_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's page meta does
-- not exist). Staff roles have no policy path into tenant rows;
-- membership role checks stay in the service. With no tenant
-- setting present, no row matches.
ALTER TABLE platform_seo_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_page_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_page_meta FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_structured_data ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_structured_data FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_sitemap_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_sitemap_state FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_sitemap_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_sitemap_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_audit_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_audit_findings FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_seo_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_seo_settings_tenant
  ON platform_seo_settings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_seo_page_meta_tenant
  ON platform_seo_page_meta
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_seo_structured_data_tenant
  ON platform_seo_structured_data
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_seo_sitemap_state_tenant
  ON platform_seo_sitemap_state
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_seo_sitemap_entries_tenant
  ON platform_seo_sitemap_entries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_seo_audit_findings_tenant
  ON platform_seo_audit_findings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_seo_audit_tenant ON platform_seo_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

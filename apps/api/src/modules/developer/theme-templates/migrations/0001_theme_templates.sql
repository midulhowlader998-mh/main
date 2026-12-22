-- Steps 671-675 theme templates (starter templates). NOT applied to any
-- live database by this change. A template row stores a declarative
-- manifest only: there is no column for server code, scripts, raw
-- HTML/CSS, external assets, permissions or payment rules, so a template
-- cannot carry them at rest. Original-work attestation is a CHECK, the
-- review gate is kept by CHECKs (published/yanked implies approved,
-- copy-held versions cannot publish without a cleared copy review), and
-- an assignment is a record only: is_live is pinned false because the
-- materialization port is not connected.
CREATE TABLE theme_templates_templates (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9-]{2,39}$'
    AND slug NOT IN ('screen','categories','sites','admin')),
  owner_tenant_id text NOT NULL,
  owner_id text NOT NULL,
  category text NOT NULL CHECK (category IN
    ('education','shop','portfolio','community','creator','business','event','general')),
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  current_published_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE theme_templates_versions (
  slug text NOT NULL REFERENCES theme_templates_templates (slug),
  version text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  manifest jsonb NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','approved','rejected','published','yanked')),
  original_work_attestation boolean NOT NULL CHECK (original_work_attestation = true),
  source_declaration text NOT NULL CHECK (char_length(trim(source_declaration)) >= 10),
  price_minor bigint NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency text CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  copy_hold_of text,
  reviewer_id text,
  review_decision text CHECK (review_decision IN ('approved','rejected')),
  review_reason text,
  copy_review_cleared boolean NOT NULL DEFAULT false,
  yank_reason text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, version),
  CHECK (price_minor = 0 OR currency IS NOT NULL),
  CHECK (status NOT IN ('approved','published','yanked') OR review_decision = 'approved'),
  CHECK (status <> 'rejected' OR (review_decision = 'rejected' AND review_reason IS NOT NULL)),
  CHECK (status <> 'yanked' OR yank_reason IS NOT NULL),
  CHECK (copy_hold_of IS NULL OR status <> 'published' OR copy_review_cleared),
  CHECK (reviewer_id IS NULL OR review_decision IS NOT NULL)
);
CREATE INDEX theme_templates_versions_status ON theme_templates_versions (status);
CREATE INDEX theme_templates_versions_fingerprint ON theme_templates_versions (fingerprint);
CREATE TABLE theme_templates_sites (
  tenant_id text NOT NULL, id text NOT NULL,
  owner_id text NOT NULL,
  site_type text NOT NULL CHECK (site_type IN
    ('institution','course','ebook','shop','creator','community','portfolio','event','general')),
  platform_version text NOT NULL CHECK (platform_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  name_bn text, name_en text,
  content_fingerprint text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CHECK (name_bn IS NOT NULL OR name_en IS NOT NULL)
);
-- One assignment per site; apply replaces it in one transaction so a
-- half-applied template cannot be written. Previous is kept for return.
CREATE TABLE theme_templates_assignments (
  tenant_id text NOT NULL, site_id text NOT NULL,
  slug text NOT NULL, version text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_slug text, previous_version text,
  previous_settings jsonb,
  fallback_required boolean NOT NULL DEFAULT false,
  is_live boolean NOT NULL DEFAULT false CHECK (is_live = false),
  applied_by text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, site_id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES theme_templates_sites (tenant_id, id),
  FOREIGN KEY (slug, version) REFERENCES theme_templates_versions (slug, version)
);
-- Previews are tenant- and site-bound snapshots; they never write to the
-- assignment table, so preview data cannot leak into the live site.
CREATE TABLE theme_templates_previews (
  id text PRIMARY KEY,
  tenant_id text NOT NULL, site_id text NOT NULL, actor_id text NOT NULL,
  slug text NOT NULL, version text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot jsonb NOT NULL,
  content_fingerprint text NOT NULL,
  is_live boolean NOT NULL DEFAULT false CHECK (is_live = false),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, site_id) REFERENCES theme_templates_sites (tenant_id, id),
  FOREIGN KEY (slug, version) REFERENCES theme_templates_versions (slug, version)
);
CREATE INDEX theme_templates_previews_site ON theme_templates_previews (tenant_id, site_id);
CREATE TABLE theme_templates_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing. Catalogue rows are
-- readable for public templates or the owner tenant; the service still
-- enforces published-only visibility for other tenants.
ALTER TABLE theme_templates_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_templates_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY theme_templates_templates_read ON theme_templates_templates
  USING (visibility = 'public'
    OR owner_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (owner_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE theme_templates_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_templates_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY theme_templates_versions_read ON theme_templates_versions
  USING (EXISTS (SELECT 1 FROM theme_templates_templates t
    WHERE t.slug = theme_templates_versions.slug
      AND (t.visibility = 'public'
        OR t.owner_tenant_id = current_setting('app.tenant_id', true))))
  WITH CHECK (EXISTS (SELECT 1 FROM theme_templates_templates t
    WHERE t.slug = theme_templates_versions.slug
      AND t.owner_tenant_id = current_setting('app.tenant_id', true)));
ALTER TABLE theme_templates_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_templates_sites FORCE ROW LEVEL SECURITY;
CREATE POLICY theme_templates_sites_tenant ON theme_templates_sites
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE theme_templates_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_templates_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY theme_templates_assignments_tenant ON theme_templates_assignments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE theme_templates_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_templates_previews FORCE ROW LEVEL SECURITY;
CREATE POLICY theme_templates_previews_tenant ON theme_templates_previews
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE theme_templates_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_templates_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY theme_templates_audit_tenant ON theme_templates_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

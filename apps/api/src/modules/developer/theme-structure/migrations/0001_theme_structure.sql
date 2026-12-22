-- Steps 551-555 theme structure. Prefixed names avoid collisions with the
-- existing developer tables. A theme row stores a declarative manifest
-- only: there is no column for server code, scripts, raw HTML/CSS,
-- permissions or payment rules, so a theme cannot carry them at rest.
-- Review gate in the database: only an approved version can become
-- published, and a yanked version can never be installed anew (service
-- checks status inside the apply transaction; the CHECKs below keep the
-- state machine honest even for a buggy caller).
-- NOT applied to any live database by this change.
CREATE TABLE theme_structure_themes (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9-]{2,39}$'),
  owner_tenant_id text NOT NULL,
  owner_id text NOT NULL,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  current_published_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE theme_structure_versions (
  slug text NOT NULL REFERENCES theme_structure_themes (slug),
  version text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  manifest jsonb NOT NULL,
  fingerprint text NOT NULL,
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','approved','rejected','published','yanked')),
  copy_suspect_of text,
  reviewer_id text,
  review_decision text CHECK (review_decision IN ('approved','rejected')),
  review_reason text,
  copy_review_cleared boolean NOT NULL DEFAULT false,
  yank_reason text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, version),
  -- Published/yanked implies a reviewer approved it first; the owner is
  -- never the reviewer (also enforced by the service).
  CHECK (status NOT IN ('approved','published','yanked') OR review_decision = 'approved'),
  CHECK (status <> 'rejected' OR (review_decision = 'rejected' AND review_reason IS NOT NULL)),
  CHECK (status <> 'yanked' OR yank_reason IS NOT NULL),
  CHECK (copy_suspect_of IS NULL OR status <> 'published' OR copy_review_cleared)
);
CREATE INDEX theme_structure_versions_status ON theme_structure_versions (status);
CREATE INDEX theme_structure_versions_fingerprint ON theme_structure_versions (fingerprint);
CREATE TABLE theme_structure_sites (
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
-- One live installation per site; apply replaces it in one transaction so
-- a half-applied look cannot be written. Previous look is kept for return.
CREATE TABLE theme_structure_installations (
  tenant_id text NOT NULL, site_id text NOT NULL,
  slug text NOT NULL, version text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_slug text, previous_version text,
  previous_settings jsonb,
  fallback_required boolean NOT NULL DEFAULT false,
  applied_by text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, site_id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES theme_structure_sites (tenant_id, id),
  FOREIGN KEY (slug, version) REFERENCES theme_structure_versions (slug, version)
);
-- Previews are tenant- and site-bound snapshots; they never write to the
-- installation table, so preview data cannot leak into the live site.
CREATE TABLE theme_structure_previews (
  id text PRIMARY KEY,
  tenant_id text NOT NULL, site_id text NOT NULL, actor_id text NOT NULL,
  slug text NOT NULL, version text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, site_id) REFERENCES theme_structure_sites (tenant_id, id),
  FOREIGN KEY (slug, version) REFERENCES theme_structure_versions (slug, version)
);
CREATE INDEX theme_structure_previews_site ON theme_structure_previews (tenant_id, site_id);
CREATE TABLE theme_structure_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
-- Row-level security is the production tenant boundary: the host sets
-- app.tenant_id per request and policies below scope site, installation
-- and preview rows to it. Theme catalogue rows are read through the
-- service visibility rules (public published, private owner-tenant only).
ALTER TABLE theme_structure_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_structure_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_structure_previews ENABLE ROW LEVEL SECURITY;
CREATE POLICY theme_structure_sites_tenant ON theme_structure_sites
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY theme_structure_installations_tenant ON theme_structure_installations
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY theme_structure_previews_tenant ON theme_structure_previews
  USING (tenant_id = current_setting('app.tenant_id', true));

-- Steps 866-870 page builder. Prefixed names avoid collisions with
-- other modules (chunk names pages/page_blocks/page_versions/
-- page_publications map onto these). Block-composed digital pages:
-- draft and published versions are separate, block text is plain
-- text only (no script/HTML/external links at rest either: block
-- payloads are validated in the service), images are internal
-- references only. Published requires a publication reference from
-- the bound publish port; publish_pending carries none, so an
-- unconnected port can never look published at rest. Child safety
-- class is bound in the page row (child_directed is never public;
-- adult_only is always entitled). No calendar/clock column anywhere.
-- NOT applied to any live database by this change.
CREATE TABLE page_builder_pages (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','publish_pending','published',
                      'withdrawn')),
  review_status text NOT NULL DEFAULT 'none'
    CHECK (review_status IN ('none','in_review','changes_requested')),
  title_bn text NOT NULL, title_en text NOT NULL,
  audience_class text NOT NULL
    CHECK (audience_class IN ('general','teen','child_directed',
                              'adult_only')),
  access_class text NOT NULL DEFAULT 'members'
    CHECK (access_class IN ('public','members','entitled')),
  safeguarding_note_bn text, safeguarding_note_en text,
  author_id text NOT NULL,
  last_edited_by text NOT NULL,
  reviewed_by text,
  current_version integer NOT NULL DEFAULT 1
    CHECK (current_version >= 1),
  published_version integer CHECK (published_version >= 1),
  pending_version integer CHECK (pending_version >= 1),
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  CHECK (audience_class <> 'child_directed'
         OR access_class <> 'public'),
  CHECK (audience_class <> 'adult_only'
         OR access_class = 'entitled'),
  CHECK (audience_class NOT IN ('child_directed','teen')
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL)),
  -- A published version must carry the publish port's reference and
  -- a reviewer different from the author; pending never does.
  CHECK (published_version IS NULL
         OR (publication_ref IS NOT NULL
             AND reviewed_by IS NOT NULL
             AND reviewed_by <> author_id)),
  CHECK (status <> 'publish_pending'
         OR (published_version IS NULL AND publication_ref IS NULL)),
  CHECK (status <> 'published' OR published_version IS NOT NULL)
);
CREATE TABLE page_builder_versions (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  edited_by text NOT NULL,
  blocks jsonb NOT NULL
    CHECK (jsonb_typeof(blocks) = 'array'),
  PRIMARY KEY (tenant_id, slug, version),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES page_builder_pages (tenant_id, slug)
);
CREATE TABLE page_builder_blocks (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  position integer NOT NULL CHECK (position >= 1),
  block_id text NOT NULL CHECK (block_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  block_type text NOT NULL
    CHECK (block_type IN ('heading','paragraph','image','list',
                          'quote','divider','internal_link')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  PRIMARY KEY (tenant_id, slug, version, position),
  UNIQUE (tenant_id, slug, version, block_id),
  FOREIGN KEY (tenant_id, slug, version)
    REFERENCES page_builder_versions (tenant_id, slug, version)
);
CREATE TABLE page_builder_publications (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  author_id text NOT NULL,
  published_by text NOT NULL,
  publication_ref text NOT NULL,
  PRIMARY KEY (tenant_id, slug, version),
  FOREIGN KEY (tenant_id, slug, version)
    REFERENCES page_builder_versions (tenant_id, slug, version),
  -- Publishing permission is separate from author permission.
  CHECK (published_by <> author_id)
);
CREATE INDEX page_builder_pages_status
  ON page_builder_pages (tenant_id, status);
CREATE TABLE page_builder_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's page or draft does
-- not exist). Staff roles have no policy path into tenant rows;
-- membership role checks stay in the service. With no tenant
-- setting present, no row matches.
ALTER TABLE page_builder_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_builder_pages FORCE ROW LEVEL SECURITY;
ALTER TABLE page_builder_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_builder_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE page_builder_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_builder_blocks FORCE ROW LEVEL SECURITY;
ALTER TABLE page_builder_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_builder_publications FORCE ROW LEVEL SECURITY;
ALTER TABLE page_builder_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_builder_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY page_builder_pages_tenant ON page_builder_pages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY page_builder_versions_tenant ON page_builder_versions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY page_builder_blocks_tenant ON page_builder_blocks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY page_builder_publications_tenant
  ON page_builder_publications
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY page_builder_audit_tenant ON page_builder_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

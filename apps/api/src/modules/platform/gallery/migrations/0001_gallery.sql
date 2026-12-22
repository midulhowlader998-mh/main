-- Steps 906-910 gallery. Prefixed names avoid collisions with
-- other modules (chunk names gallery_albums/gallery_items/
-- gallery_item_variants/gallery_access_grants map onto these).
-- Albums in the owner's own order only: no feed ordering,
-- no viral ranking, no comments or popularity counts;
-- no popularity column anywhere and no clock column anywhere.
-- A ready item must carry both a storage reference and a scan
-- reference with metadata stripped, so an unconnected storage or
-- scan port can never look ready at rest; pending and quarantined
-- items carry no usable reference. Child-directed albums are
-- never public, and a photo depicting a child requires guardian
-- consent. Credit, licence and rights basis are mandatory.
-- NOT applied to any live database by this change.
CREATE TABLE platform_gallery_albums (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  owner_id text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  visibility text NOT NULL DEFAULT 'draft'
    CHECK (visibility IN ('draft','restricted','public')),
  intended_visibility text NOT NULL DEFAULT 'restricted'
    CHECK (intended_visibility IN ('restricted','public')),
  pending_visibility text
    CHECK (pending_visibility IN ('restricted','public')),
  review_state text NOT NULL DEFAULT 'not_required'
    CHECK (review_state IN ('not_required','pending','approved',
                            'changes_requested')),
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','teen','child_directed')),
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text, description_en text,
  safeguarding_note_bn text, safeguarding_note_en text,
  cover_item_id text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  CHECK (audience_class <> 'child_directed'
         OR (visibility <> 'public'
             AND intended_visibility <> 'public'
             AND (pending_visibility IS NULL
                  OR pending_visibility <> 'public'))),
  CHECK (audience_class = 'general'
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL)),
  CHECK (review_state = 'pending'
         OR pending_visibility IS NULL),
  CHECK (status <> 'withdrawn' OR visibility = 'draft')
);
CREATE INDEX platform_gallery_albums_order
  ON platform_gallery_albums (tenant_id, visibility, seq);
CREATE TABLE platform_gallery_items (
  tenant_id text NOT NULL,
  album_slug text NOT NULL,
  item_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  owner_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending_storage'
    CHECK (status IN ('pending_storage','pending_scan',
                      'quarantined','ready','withdrawn')),
  processing_status text NOT NULL DEFAULT 'pending_storage',
  sort_order integer NOT NULL CHECK (sort_order >= 1),
  file_name text NOT NULL,
  mime_type text NOT NULL
    CHECK (mime_type IN ('image/jpeg','image/png',
                         'image/webp','image/avif')),
  byte_size bigint NOT NULL
    CHECK (byte_size >= 1 AND byte_size <= 25000000),
  width integer NOT NULL CHECK (width >= 1 AND width <= 20000),
  height integer NOT NULL CHECK (height >= 1 AND height <= 20000),
  content_digest text NOT NULL
    CHECK (content_digest ~ '^[a-f0-9]{64}$'),
  caption_bn text NOT NULL, caption_en text NOT NULL,
  alt_text_bn text NOT NULL, alt_text_en text NOT NULL,
  credit_text text NOT NULL,
  license_note text NOT NULL,
  rights_basis text NOT NULL
    CHECK (rights_basis IN ('own_work','licensed','public_domain')),
  rights_attested boolean NOT NULL CHECK (rights_attested = true),
  depicts_child boolean NOT NULL,
  guardian_consent boolean NOT NULL DEFAULT false,
  storage_ref text,
  scan_ref text,
  metadata_stripped boolean NOT NULL DEFAULT false,
  variant_status text NOT NULL DEFAULT 'not_started',
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, album_slug, item_id),
  -- The same photo cannot be re-uploaded to fill space, and cannot
  -- reappear under another owner inside the tenant.
  UNIQUE (tenant_id, content_digest),
  FOREIGN KEY (tenant_id, album_slug)
    REFERENCES platform_gallery_albums (tenant_id, slug),
  CHECK (depicts_child = false OR guardian_consent = true),
  -- Ready requires the storage port's reference, the scan port's
  -- reference and stripped metadata; pending/quarantined carry
  -- no usable reference.
  CHECK (status <> 'ready'
         OR (storage_ref IS NOT NULL AND scan_ref IS NOT NULL
             AND metadata_stripped = true)),
  CHECK (status NOT IN ('pending_storage','quarantined')
         OR (storage_ref IS NULL AND scan_ref IS NULL)),
  CHECK (status <> 'pending_scan' OR scan_ref IS NULL)
);
CREATE INDEX platform_gallery_items_order
  ON platform_gallery_items (tenant_id, album_slug, status, sort_order);
CREATE TABLE platform_gallery_item_variants (
  tenant_id text NOT NULL,
  album_slug text NOT NULL,
  item_id text NOT NULL,
  variant_kind text NOT NULL
    CHECK (variant_kind IN ('thumbnail','medium')),
  variant_ref text NOT NULL,
  width integer NOT NULL CHECK (width >= 1),
  height integer NOT NULL CHECK (height >= 1),
  PRIMARY KEY (tenant_id, album_slug, item_id, variant_kind),
  FOREIGN KEY (tenant_id, album_slug, item_id)
    REFERENCES platform_gallery_items (tenant_id, album_slug, item_id)
);
CREATE TABLE platform_gallery_access_grants (
  tenant_id text NOT NULL,
  album_slug text NOT NULL,
  grantee_user_id text NOT NULL,
  granted_by text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','revoked')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, album_slug, grantee_user_id),
  FOREIGN KEY (tenant_id, album_slug)
    REFERENCES platform_gallery_albums (tenant_id, slug)
);
CREATE TABLE platform_gallery_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's restricted album
-- or photo does not exist). Staff roles have no policy path into
-- tenant rows; membership role checks stay in the service. With
-- no tenant setting present, no row matches.
ALTER TABLE platform_gallery_albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_albums FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_items FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_item_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_item_variants FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_access_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_gallery_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_gallery_albums_tenant
  ON platform_gallery_albums
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_gallery_items_tenant
  ON platform_gallery_items
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_gallery_item_variants_tenant
  ON platform_gallery_item_variants
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_gallery_access_grants_tenant
  ON platform_gallery_access_grants
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_gallery_audit_tenant
  ON platform_gallery_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

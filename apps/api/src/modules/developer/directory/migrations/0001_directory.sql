-- Steps 581-585 directory. NOT applied to any live database by this change.
-- Public rows are only public+approved+published with approval evidence;
-- the database rejects published-without-approval too. No download or
-- install-count column exists anywhere: no source, no invented numbers.
CREATE TABLE directory_listings (
  tenant_id text NOT NULL, slug text NOT NULL
    CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 64),
  kind text NOT NULL CHECK (kind IN ('theme','plugin','app')),
  title_bn text NOT NULL, title_en text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('public','private')),
  review_state text NOT NULL CHECK (review_state IN ('draft','approved','rejected')),
  publish_state text NOT NULL
    CHECK (publish_state IN ('unpublished','published','yanked','withdrawn')),
  approval_ref text,
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
  platform_min text, platform_max text,
  price_type text NOT NULL CHECK (price_type IN ('free','paid')),
  price_amount_minor bigint NOT NULL DEFAULT 0
    CHECK (price_amount_minor BETWEEN 0 AND 100000000),
  price_currency text CHECK (price_currency ~ '^[A-Z]{3}$'),
  developer_slug text NOT NULL, developer_name text NOT NULL,
  owner_actor_id text, withdraw_reason text, idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug),
  CHECK ((review_state = 'approved') = (approval_ref IS NOT NULL)),
  CHECK (publish_state <> 'published' OR review_state = 'approved'),
  CHECK ((price_type = 'free' AND price_amount_minor = 0 AND price_currency IS NULL)
      OR (price_type = 'paid' AND price_amount_minor >= 1 AND price_currency IS NOT NULL))
);
CREATE TABLE directory_categories (
  tenant_id text NOT NULL, slug text NOT NULL REFERENCES directory_listings (slug),
  category text NOT NULL CHECK (category ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  PRIMARY KEY (slug, category)
);
CREATE TABLE directory_listing_tags (
  tenant_id text NOT NULL, slug text NOT NULL REFERENCES directory_listings (slug),
  tag text NOT NULL CHECK (tag ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  PRIMARY KEY (slug, tag)
);
CREATE TABLE directory_listing_media (
  tenant_id text NOT NULL, slug text NOT NULL REFERENCES directory_listings (slug),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 7),
  url text NOT NULL CHECK (url LIKE 'https://%'),
  PRIMARY KEY (slug, position)
);
CREATE TABLE directory_listing_history (
  tenant_id text NOT NULL, slug text NOT NULL REFERENCES directory_listings (slug),
  seq bigint NOT NULL, event text NOT NULL
    CHECK (event IN ('created','updated','version','price','state','withdrawn')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, seq)
);
CREATE TABLE directory_reviews (
  tenant_id text NOT NULL, -- listing tenant
  reviewer_tenant_id text NOT NULL, reviewer_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES directory_listings (slug),
  stars integer NOT NULL CHECK (stars BETWEEN 1 AND 5),
  body text, hidden boolean NOT NULL DEFAULT false,
  verified_install boolean NOT NULL CHECK (verified_install),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref),
  UNIQUE (slug, reviewer_tenant_id, reviewer_actor_id)
);
CREATE TABLE directory_reports (
  tenant_id text NOT NULL, -- listing tenant
  reporter_tenant_id text NOT NULL, reporter_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES directory_listings (slug),
  reason text NOT NULL
    CHECK (reason IN ('spam','malware','copyright','misleading','broken','other')),
  details text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','reviewed','actioned','dismissed')),
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref)
);
CREATE TABLE directory_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_slug text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing private. The only
-- cross-tenant read is a genuinely public listing row.
ALTER TABLE directory_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_listings FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_listings_read ON directory_listings FOR SELECT
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR (visibility = 'public' AND review_state = 'approved'
        AND publish_state = 'published' AND approval_ref IS NOT NULL));
CREATE POLICY directory_listings_write ON directory_listings
  FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY directory_listings_update ON directory_listings FOR UPDATE
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY directory_listings_delete ON directory_listings FOR DELETE
  USING (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE directory_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_categories_tenant ON directory_categories
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM directory_listings l WHERE l.slug = directory_categories.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE directory_listing_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_listing_tags FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_listing_tags_tenant ON directory_listing_tags
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM directory_listings l WHERE l.slug = directory_listing_tags.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE directory_listing_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_listing_media FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_listing_media_tenant ON directory_listing_media
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM directory_listings l WHERE l.slug = directory_listing_media.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE directory_listing_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_listing_history FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_listing_history_tenant ON directory_listing_history
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE directory_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_reviews_tenant ON directory_reviews
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR reviewer_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (reviewer_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE directory_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_reports_tenant ON directory_reports
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR reporter_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (reporter_tenant_id = current_setting('app.tenant_id', true)
      OR tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE directory_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_audit_tenant ON directory_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

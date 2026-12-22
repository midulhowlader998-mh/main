-- Steps 611-615 mini-app market. NOT applied to any live database.
-- Public rows are only public+approved+published with approval evidence;
-- the database rejects published-without-approval too. No download or
-- install-count column exists anywhere: no source, no invented numbers.
-- Age filtering (unknown age = most restricted) is enforced in the
-- service layer from the host session; RLS here guards tenant isolation.


CREATE TABLE mini_app_market_listings (
  tenant_id text NOT NULL, slug text NOT NULL
    CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 64),
  title_bn text NOT NULL, title_en text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('public','private')),
  review_state text NOT NULL CHECK (review_state IN ('draft','approved','rejected')),
  publish_state text NOT NULL
    CHECK (publish_state IN ('unpublished','published','yanked','withdrawn')),
  approval_ref text,
  age_rating text NOT NULL CHECK (age_rating IN ('everyone','teen','adult')),
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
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

CREATE TABLE mini_app_market_categories (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES mini_app_market_listings (slug),
  category text NOT NULL CHECK (category ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  PRIMARY KEY (slug, category)
);

CREATE TABLE mini_app_market_tags (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES mini_app_market_listings (slug),
  tag text NOT NULL CHECK (tag ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  PRIMARY KEY (slug, tag)
);

CREATE TABLE mini_app_market_permissions (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES mini_app_market_listings (slug),
  permission text NOT NULL CHECK (permission IN ('profile.read','notifications.send','storage.private','network.external','identity.verify','location.read','camera.capture','microphone.capture','contacts.read','files.read','payments.request')),
  PRIMARY KEY (slug, permission)
);
-- Child safety in the database too: an everyone-rated listing can never
-- hold a non-safe permission, a teen listing never payments.request.
-- (Enforced by trigger because it spans two tables.)
CREATE FUNCTION mini_app_market_permission_guard() RETURNS trigger AS $$
DECLARE rating text;
BEGIN
  SELECT age_rating INTO rating FROM mini_app_market_listings WHERE slug = NEW.slug;
  IF rating = 'everyone' AND NEW.permission IN ('location.read','camera.capture','microphone.capture','contacts.read','files.read','payments.request','network.external','identity.verify') THEN
    RAISE EXCEPTION 'everyone-rated mini-app cannot request non-safe permission';
  END IF;
  IF rating = 'teen' AND NEW.permission = 'payments.request' THEN
    RAISE EXCEPTION 'teen-rated mini-app cannot request payments';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER mini_app_market_permission_guard
  BEFORE INSERT OR UPDATE ON mini_app_market_permissions
  FOR EACH ROW EXECUTE FUNCTION mini_app_market_permission_guard();
CREATE TABLE mini_app_market_media (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES mini_app_market_listings (slug),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 7),
  url text NOT NULL CHECK (url LIKE 'https://%'),
  PRIMARY KEY (slug, position)
);
CREATE TABLE mini_app_market_history (
  tenant_id text NOT NULL,
  slug text NOT NULL REFERENCES mini_app_market_listings (slug),
  seq bigint NOT NULL, event text NOT NULL
    CHECK (event IN ('created','updated','version','price','permissions','age_rating','state','withdrawn')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, seq)
);
CREATE TABLE mini_app_market_installs (
  tenant_id text NOT NULL, -- listing tenant
  installer_tenant_id text NOT NULL, installer_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES mini_app_market_listings (slug),
  version text NOT NULL,
  consented_permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref),
  UNIQUE (slug, installer_tenant_id, installer_actor_id)
);
CREATE TABLE mini_app_market_reviews (
  tenant_id text NOT NULL, -- listing tenant
  reviewer_tenant_id text NOT NULL, reviewer_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES mini_app_market_listings (slug),
  stars integer NOT NULL CHECK (stars BETWEEN 1 AND 5),
  body text, hidden boolean NOT NULL DEFAULT false,
  verified_install boolean NOT NULL CHECK (verified_install),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref),
  UNIQUE (slug, reviewer_tenant_id, reviewer_actor_id)
);
CREATE TABLE mini_app_market_reports (
  tenant_id text NOT NULL, -- listing tenant
  reporter_tenant_id text NOT NULL, reporter_actor_id text NOT NULL,
  ref text NOT NULL, slug text NOT NULL REFERENCES mini_app_market_listings (slug),
  reason text NOT NULL
    CHECK (reason IN ('spam','malware','copyright','misleading','broken','child_safety','other')),
  details text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','reviewed','actioned','dismissed')),
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref)
);
CREATE TABLE mini_app_market_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_slug text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing private. The only
-- cross-tenant read is a genuinely public listing row (age filtering
-- still applies in the service layer before anything is shown).
ALTER TABLE mini_app_market_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_listings FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_listings_read ON mini_app_market_listings FOR SELECT
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR (visibility = 'public' AND review_state = 'approved'
        AND publish_state = 'published' AND approval_ref IS NOT NULL));
CREATE POLICY mini_app_market_listings_write ON mini_app_market_listings
  FOR INSERT WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY mini_app_market_listings_update ON mini_app_market_listings FOR UPDATE
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY mini_app_market_listings_delete ON mini_app_market_listings FOR DELETE
  USING (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE mini_app_market_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_categories_tenant ON mini_app_market_categories
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM mini_app_market_listings l WHERE l.slug = mini_app_market_categories.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE mini_app_market_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_tags FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_tags_tenant ON mini_app_market_tags
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM mini_app_market_listings l WHERE l.slug = mini_app_market_tags.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE mini_app_market_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_permissions_tenant ON mini_app_market_permissions
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM mini_app_market_listings l WHERE l.slug = mini_app_market_permissions.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE mini_app_market_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_media FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_media_tenant ON mini_app_market_media
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR EXISTS (SELECT 1 FROM mini_app_market_listings l WHERE l.slug = mini_app_market_media.slug
      AND l.visibility = 'public' AND l.review_state = 'approved'
      AND l.publish_state = 'published' AND l.approval_ref IS NOT NULL))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE mini_app_market_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_history FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_history_tenant ON mini_app_market_history
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE mini_app_market_installs ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_installs FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_installs_tenant ON mini_app_market_installs
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR installer_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (installer_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE mini_app_market_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_reviews_tenant ON mini_app_market_reviews
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR reviewer_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (reviewer_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE mini_app_market_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_reports_tenant ON mini_app_market_reports
  USING (tenant_id = current_setting('app.tenant_id', true)
      OR reporter_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (reporter_tenant_id = current_setting('app.tenant_id', true)
      OR tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE mini_app_market_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_market_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_market_audit_tenant ON mini_app_market_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

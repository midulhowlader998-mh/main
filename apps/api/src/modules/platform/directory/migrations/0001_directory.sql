-- Steps 921-925 general directory. Prefixed names avoid collisions
-- with other modules (chunk names directory_categories,
-- directory_listings, directory_claims, directory_corrections map
-- onto these). Scope (Midul's correction, no digital-only bar):
-- digital services, online institutions, professionals and
-- physical businesses/shops. A physical business may have no
-- website (website_url NULL, verification stays unverified);
-- every other kind requires an https website. There is no
-- rating column and no paid or
-- featured flag: a listing is not an endorsement and verification
-- cannot be bought. A verified level requires an evidence reference
-- from the bound verification port; 'unverified' keeps no evidence,
-- so there is no self-declared verified flag. Contact details exist
-- only with separate consent. No date/time column, so no backdated
-- listing or verification can be claimed at rest.
-- NOT applied to any live database by this change.
CREATE TABLE platform_directory_categories (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  parent_slug text,
  name_bn text NOT NULL, name_en text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
    CHECK (sort_order >= 0 AND sort_order <= 100000),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  FOREIGN KEY (tenant_id, parent_slug)
    REFERENCES platform_directory_categories (tenant_id, slug),
  CHECK (parent_slug IS NULL OR parent_slug <> slug)
);
CREATE TABLE platform_directory_listings (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  category_slug text NOT NULL,
  owner_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN
    ('digital_service','online_institution','professional',
     'physical_business')),
  title_bn text NOT NULL, title_en text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  website_url text
    CHECK (website_url IS NULL
      OR website_url LIKE 'https://%'),
  public_consent boolean NOT NULL CHECK (public_consent = true),
  contact_consent boolean NOT NULL DEFAULT false,
  contact_email text,
  contact_phone text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN
      ('pending','published','rejected','suspended','withdrawn')),
  verification_level text NOT NULL DEFAULT 'unverified'
    CHECK (verification_level IN
      ('unverified','domain_verified','identity_verified')),
  verification_evidence_ref text,
  verification_reason text,
  link_state text NOT NULL DEFAULT 'unknown'
    CHECK (link_state IN ('unknown','alive','dead')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  FOREIGN KEY (tenant_id, category_slug)
    REFERENCES platform_directory_categories (tenant_id, slug),
  CHECK (contact_consent = true
    OR (contact_email IS NULL AND contact_phone IS NULL)),
  CHECK ((verification_level = 'unverified'
      AND verification_evidence_ref IS NULL)
    OR (verification_level <> 'unverified'
      AND verification_evidence_ref IS NOT NULL)),
  CHECK (link_state <> 'dead'
    OR verification_level = 'unverified'),
  CHECK (kind = 'physical_business' OR website_url IS NOT NULL)
);
CREATE INDEX platform_directory_listings_category
  ON platform_directory_listings (tenant_id, category_slug, status);
CREATE TABLE platform_directory_claims (
  tenant_id text NOT NULL,
  id text NOT NULL,
  listing_slug text NOT NULL,
  claimant_id text NOT NULL,
  evidence_ref text NOT NULL,
  statement text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  review_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, listing_slug)
    REFERENCES platform_directory_listings (tenant_id, slug)
);
CREATE TABLE platform_directory_corrections (
  tenant_id text NOT NULL,
  id text NOT NULL,
  listing_slug text NOT NULL,
  reporter_id text NOT NULL,
  field_name text NOT NULL CHECK (field_name IN
    ('titleBn','titleEn','summaryBn','summaryEn','websiteUrl',
     'categorySlug')),
  suggested_value text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  review_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, listing_slug)
    REFERENCES platform_directory_listings (tenant_id, slug)
);
CREATE TABLE platform_directory_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound directory staff grant
-- (app.directory_staff). With no setting present, no row matches.
ALTER TABLE platform_directory_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_categories FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_listings FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_claims FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_corrections FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_directory_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_directory_categories_tenant
  ON platform_directory_categories
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_directory_listings_tenant
  ON platform_directory_listings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_directory_claims_tenant
  ON platform_directory_claims
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_directory_corrections_tenant
  ON platform_directory_corrections
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_directory_audit_staff
  ON platform_directory_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.directory_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.directory_staff', true) = 'true');

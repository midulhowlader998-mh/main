-- Product catalog (steps 386-390): product_catalog_products,
-- product_catalog_assets, product_catalog_prices,
-- product_catalog_versions, product_catalog_reviews,
-- product_catalog_audit, product_catalog_idempotency. The spec names
-- (products, product_versions, product_assets, product_prices,
-- product_licenses) carry the product_catalog_ prefix because the
-- shop core beside this submodule already owns shop_products etc.;
-- licence terms live on the product row and are hashed into each
-- version snapshot. Digital only: no shipping/weight/stock-location
-- columns exist, and no compare-at/discount/sales-count/rating
-- columns exist either — fake discounts and counts cannot be stored.
-- Every row carries tenant_id; composite (tenant_id, id) foreign
-- keys make cross-tenant references impossible, RLS is forced with
-- no permissive policy for the app role (service sets app.tenant_id
-- and the Coordinator adds the scoped policy when wiring). Publish
-- gate, rights declaration, reviewer separation and audience rules
-- are enforced in the service; the CHECKs here pin money, status,
-- rights and audience shapes. Prices, versions, reviews and audit
-- are append-only: no UPDATE/DELETE grants are issued here.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE product_catalog_products (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,119}$'),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  description_bn TEXT CHECK (char_length(description_bn) <= 5000),
  description_en TEXT CHECK (char_length(description_en) <= 5000),
  kind TEXT NOT NULL CHECK (kind IN (
    'file','course_access','service_access','software','template',
    'audio','video','document','dataset','licence')),
  delivery_type TEXT NOT NULL
    CHECK (delivery_type IN ('download','access_grant','licence_key')),
  category TEXT CHECK (char_length(category) <= 120),
  cover_ref TEXT CHECK (char_length(cover_ref) <= 500),
  price_minor BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  is_free BOOLEAN NOT NULL DEFAULT FALSE,
  licence_terms_bn TEXT CHECK (char_length(licence_terms_bn) <= 2000),
  licence_terms_en TEXT CHECK (char_length(licence_terms_en) <= 2000),
  rights_basis TEXT
    CHECK (rights_basis IN ('own_work','licensed','public_domain')),
  rights_statement TEXT CHECK (char_length(rights_statement) <= 2000),
  licence_ref TEXT CHECK (char_length(licence_ref) <= 500),
  audience TEXT
    CHECK (audience IN ('all_ages','guardian_required','adults_only')),
  min_age INT NOT NULL DEFAULT 0 CHECK (min_age BETWEEN 0 AND 25),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','in_review','published','paused','suspended','archived')),
  archive_reason TEXT CHECK (char_length(archive_reason) <= 1000),
  suspend_reason TEXT CHECK (char_length(suspend_reason) <= 1000),
  owner_id TEXT NOT NULL,
  edition_no INT NOT NULL DEFAULT 1 CHECK (edition_no >= 1),
  supersedes_id UUID,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Free is an explicit declaration, never an accidental zero.
  CHECK ((price_minor = 0) = is_free),
  -- A published product always carries its publish-gate fields,
  -- rights declaration included; licensed works name the licence.
  CHECK (status <> 'published' OR (
    description_bn IS NOT NULL AND description_en IS NOT NULL AND
    licence_terms_bn IS NOT NULL AND licence_terms_en IS NOT NULL AND
    rights_basis IS NOT NULL AND rights_statement IS NOT NULL AND
    audience IS NOT NULL AND
    (rights_basis <> 'licensed' OR licence_ref IS NOT NULL))),
  CHECK (status <> 'archived' OR archive_reason IS NOT NULL),
  CHECK (status <> 'suspended' OR suspend_reason IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES product_catalog_products (tenant_id, id)
);
CREATE UNIQUE INDEX product_catalog_products_slug_uq
  ON product_catalog_products (tenant_id, slug) WHERE status <> 'archived';
CREATE INDEX product_catalog_products_scope_idx
  ON product_catalog_products (tenant_id, status, kind, category);
CREATE INDEX product_catalog_products_owner_idx
  ON product_catalog_products (tenant_id, owner_id, status);

CREATE TABLE product_catalog_assets (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id UUID NOT NULL,
  -- Opaque link into the files/course/service module. Never returned
  -- by the service to anyone; delivery goes through the host port.
  asset_ref TEXT NOT NULL CHECK (char_length(asset_ref) BETWEEN 1 AND 500),
  file_name TEXT CHECK (char_length(file_name) <= 255),
  mime_type TEXT CHECK (char_length(mime_type) <= 120),
  size_bytes BIGINT CHECK (size_bytes >= 0),
  checksum_sha256 TEXT CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One asset belongs to one product in a tenant: copying another
  -- product's asset is impossible at the database level too.
  UNIQUE (tenant_id, asset_ref),
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES product_catalog_products (tenant_id, id)
);

CREATE TABLE product_catalog_prices (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id UUID NOT NULL,
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  is_free BOOLEAN NOT NULL DEFAULT FALSE,
  set_by TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((price_minor = 0) = is_free),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES product_catalog_products (tenant_id, id)
);

CREATE TABLE product_catalog_versions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id UUID NOT NULL,
  edition_no INT NOT NULL CHECK (edition_no >= 1),
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  is_free BOOLEAN NOT NULL DEFAULT FALSE,
  rights_basis TEXT NOT NULL
    CHECK (rights_basis IN ('own_work','licensed','public_domain')),
  audience TEXT NOT NULL
    CHECK (audience IN ('all_ages','guardian_required','adults_only')),
  asset_count INT NOT NULL CHECK (asset_count >= 1),
  licence_terms_hash TEXT NOT NULL,
  published_by TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((price_minor = 0) = is_free),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, edition_no),
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES product_catalog_products (tenant_id, id)
);

CREATE TABLE product_catalog_reviews (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id UUID NOT NULL,
  reviewer_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  reason TEXT CHECK (char_length(reason) <= 1000),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (decision <> 'reject' OR reason IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES product_catalog_products (tenant_id, id)
);

CREATE TABLE product_catalog_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id)
    REFERENCES product_catalog_products (tenant_id, id)
);

CREATE TABLE product_catalog_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE product_catalog_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_products FORCE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_assets FORCE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_prices FORCE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_catalog_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

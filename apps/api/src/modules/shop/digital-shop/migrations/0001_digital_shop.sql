-- Digital shop storefront (steps 381-385). PostgreSQL.
-- Digital only: kinds are course/book/template/plugin/service and no
-- weight/shipping/stock/address column exists — physical goods cannot be
-- modelled. No sales/revenue/rating/customer-count column exists either
-- (customers 0, revenue 0, pilot 0); nothing here can back such a claim.
-- Purchase intents start pending_payment and only complete with a real
-- payment_ref + entitlement_id from host-bound ports.
-- Every row carries tenant_id; RLS is enabled and forced with a
-- tenant-scoped policy keyed on app.tenant_id (host sets it per request).
-- Audit is append-only for the app role (no UPDATE/DELETE policy).
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE digital_shop_stores (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 2 AND 100),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 2 AND 100),
  description_bn TEXT,
  description_en TEXT,
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','open','closed','suspended')),
  seller_verification TEXT NOT NULL DEFAULT 'unverified'
    CHECK (seller_verification IN ('unverified','pending','verified','rejected')),
  verification_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- An open store must belong to a verified seller.
  CHECK (status <> 'open' OR seller_verification = 'verified')
);
CREATE UNIQUE INDEX digital_shop_stores_slug_live_idx
  ON digital_shop_stores (tenant_id, slug) WHERE status <> 'closed';
CREATE INDEX digital_shop_stores_owner_idx
  ON digital_shop_stores (tenant_id, owner_id);

CREATE TABLE digital_shop_store_settings (
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  default_locale TEXT NOT NULL DEFAULT 'bn' CHECK (default_locale IN ('bn','en')),
  support_email TEXT,
  refund_policy_bn TEXT,
  refund_policy_en TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES digital_shop_stores (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE digital_shop_categories (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) <= 80),
  name_en TEXT NOT NULL CHECK (char_length(name_en) <= 80),
  sort_order INT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, slug),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES digital_shop_stores (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE digital_shop_listings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  category_id TEXT,
  kind TEXT NOT NULL
    CHECK (kind IN ('course','book','template','plugin','service')),
  delivery_type TEXT NOT NULL DEFAULT 'access_grant'
    CHECK (delivery_type IN ('download','access_grant','license_key')),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 2 AND 160),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 2 AND 160),
  description_bn TEXT,
  description_en TEXT,
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  asset_ref TEXT, -- private; never in public responses
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','pending_review','approved','published','rejected','paused','archived')),
  review_reason TEXT,
  reviewed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES digital_shop_stores (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, category_id)
    REFERENCES digital_shop_categories (tenant_id, id) ON DELETE RESTRICT,
  -- Reviewer is never the seller; rejection carries a reason.
  CHECK (reviewed_by IS NULL OR reviewed_by <> seller_id),
  CHECK (status <> 'rejected' OR review_reason IS NOT NULL)
);
CREATE INDEX digital_shop_listings_store_idx
  ON digital_shop_listings (tenant_id, store_id, status);
CREATE INDEX digital_shop_listings_public_idx
  ON digital_shop_listings (tenant_id, store_id, category_id)
  WHERE status = 'published';

CREATE TABLE digital_shop_purchase_intents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL CHECK (buyer_id <> seller_id),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment','completed','cancelled')),
  payment_ref TEXT,
  entitlement_id TEXT,
  idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, buyer_id, idempotency_key),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES digital_shop_stores (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, listing_id)
    REFERENCES digital_shop_listings (tenant_id, id) ON DELETE RESTRICT,
  -- Completed means a real payment and a real entitlement behind it.
  CHECK (status <> 'completed'
    OR (payment_ref IS NOT NULL AND entitlement_id IS NOT NULL))
);
CREATE INDEX digital_shop_intents_buyer_idx
  ON digital_shop_purchase_intents (tenant_id, buyer_id, status);

CREATE TABLE digital_shop_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX digital_shop_audit_tenant_idx
  ON digital_shop_audit (tenant_id, entity_id);

-- Row-level tenant isolation on every table.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'digital_shop_stores','digital_shop_store_settings',
    'digital_shop_categories','digital_shop_listings',
    'digital_shop_purchase_intents','digital_shop_audit']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) '
      || 'WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))',
      t || '_tenant_isolation', t);
  END LOOP;
END $$;

COMMIT;

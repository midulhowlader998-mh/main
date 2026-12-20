-- Shop (digital-only products, orders, escrow, refunds). PostgreSQL.
-- Mirrors service.js: same statuses, integer-minor money, digital kinds only.
-- No shipping/address/weight columns exist — physical goods cannot be modelled.
BEGIN;

CREATE TABLE shop_shops (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  suspended_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX shop_shops_slug_live_idx ON shop_shops (slug) WHERE status <> 'closed';
CREATE INDEX shop_shops_owner_idx ON shop_shops (owner_id);

CREATE TABLE shop_products (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shop_shops(id) ON DELETE RESTRICT,
  seller_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 160),
  description TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('ebook','course','software','template','audio',
    'video','document','dataset','license','other_digital')),
  delivery_type TEXT NOT NULL CHECK (delivery_type IN ('download','access_grant','license_key')),
  asset_ref TEXT,
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  license_stock BIGINT CHECK (license_stock >= 0), -- NULL = unlimited
  reserved_stock BIGINT NOT NULL DEFAULT 0 CHECK (reserved_stock >= 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','paused','archived','suspended')),
  sale_starts_at TIMESTAMPTZ,
  sale_ends_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (delivery_type = 'license_key' OR asset_ref IS NOT NULL),
  CHECK (sale_starts_at IS NULL OR sale_ends_at IS NULL OR sale_starts_at < sale_ends_at)
);
CREATE INDEX shop_products_shop_idx ON shop_products (shop_id, status);
CREATE INDEX shop_products_catalog_idx ON shop_products (status, kind) WHERE status = 'published';

CREATE TABLE shop_orders (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shop_shops(id) ON DELETE RESTRICT,
  seller_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL CHECK (buyer_id <> seller_id),
  items JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
  refunded_minor BIGINT NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= total_minor),
  status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN (
    'pending_payment','paid_escrow','delivered','completed','disputed',
    'cancelled','refunded','partially_refunded')),
  escrow_status TEXT NOT NULL DEFAULT 'none' CHECK (escrow_status IN (
    'none','held','frozen_dispute','released','refunded','partially_refunded')),
  escrow_gross_minor BIGINT NOT NULL DEFAULT 0 CHECK (escrow_gross_minor >= 0),
  escrow_fee_minor BIGINT NOT NULL DEFAULT 0 CHECK (escrow_fee_minor >= 0),
  escrow_seller_net_minor BIGINT NOT NULL DEFAULT 0 CHECK (escrow_seller_net_minor >= 0),
  escrow_held_minor BIGINT NOT NULL DEFAULT 0 CHECK (escrow_held_minor >= 0),
  escrow_released_minor BIGINT NOT NULL DEFAULT 0 CHECK (escrow_released_minor >= 0),
  escrow_refunded_minor BIGINT NOT NULL DEFAULT 0 CHECK (escrow_refunded_minor >= 0),
  release_due_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  payment_ref TEXT UNIQUE,
  paid_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  buyer_confirmed_at TIMESTAMPTZ,
  dispute JSONB,
  idempotency_key TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (buyer_id, idempotency_key),
  CHECK (status = 'pending_payment' OR status = 'cancelled' OR paid_at IS NOT NULL),
  CHECK (escrow_held_minor + escrow_released_minor + escrow_refunded_minor <= escrow_gross_minor)
);
CREATE INDEX shop_orders_buyer_idx ON shop_orders (buyer_id, created_at DESC);
CREATE INDEX shop_orders_seller_idx ON shop_orders (seller_id, status);
CREATE INDEX shop_orders_release_idx ON shop_orders (release_due_at)
  WHERE escrow_status = 'held';

CREATE TABLE shop_entitlements (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES shop_orders(id) ON DELETE RESTRICT,
  product_id TEXT NOT NULL REFERENCES shop_products(id) ON DELETE RESTRICT,
  buyer_id TEXT NOT NULL,
  delivery_type TEXT NOT NULL CHECK (delivery_type IN ('download','access_grant','license_key')),
  asset_ref TEXT,
  license_key_hash TEXT, -- SHA-256 only; plaintext shown once at delivery
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);
CREATE INDEX shop_entitlements_buyer_idx ON shop_entitlements (buyer_id, status);

CREATE TABLE shop_refunds (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES shop_orders(id) ON DELETE RESTRICT,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN (
    'requested','approved','rejected','processed','failed')),
  requested_by TEXT NOT NULL,
  approved_by TEXT,
  decision_reason TEXT,
  failure_reason TEXT,
  refund_ref TEXT UNIQUE,
  decided_at TIMESTAMPTZ,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'processed' OR (refund_ref IS NOT NULL AND processed_at IS NOT NULL))
);
CREATE INDEX shop_refunds_order_idx ON shop_refunds (order_id, status);

-- Append-only accounting record. Amounts are signed integer minor units;
-- real payout/refund execution is the parent app's gateway job.
CREATE TABLE shop_ledger (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('escrow_held','escrow_release','escrow_refund',
    'seller_payout','platform_fee','buyer_refund','refund_clawback','platform_fee_reversal')),
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  order_id TEXT NOT NULL REFERENCES shop_orders(id) ON DELETE RESTRICT,
  ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX shop_ledger_order_idx ON shop_ledger (order_id);
CREATE INDEX shop_ledger_account_idx ON shop_ledger (account, currency);

CREATE TABLE shop_audit (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX shop_audit_entity_idx ON shop_audit (entity_id);

COMMIT;

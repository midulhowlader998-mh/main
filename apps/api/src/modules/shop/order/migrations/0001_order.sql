-- Order (steps 396-400): shop_order_orders, shop_order_items,
-- shop_order_entitlements, shop_order_receipts,
-- shop_order_refund_requests, shop_order_audit,
-- shop_order_idempotency. The spec names (orders, order_items,
-- entitlements, receipts, refund_requests) carry the shop_order_
-- prefix because the shop core beside this submodule already
-- owns shop_orders etc. Digital only: no shipping/address/
-- tracking columns exist, and no delivered state exists —
-- fulfilment means a granted entitlement, nothing else.
-- Every row carries tenant_id; composite (tenant_id, id) foreign
-- keys make cross-tenant references impossible, RLS is forced
-- with no permissive policy for the app role (the Coordinator
-- adds the scoped policy when wiring). State machine, verified-
-- payment and refund rules are enforced in the service; the
-- CHECKs here pin status, money and party shapes. Audit is
-- append-only: no UPDATE/DELETE grants are issued here.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE shop_order_orders (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_number TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  checkout_ref TEXT NOT NULL,
  -- Internal only: never returned by the service (receipt shows
  -- a masked form). One payment reference funds one order.
  payment_ref TEXT,
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
  refunded_minor BIGINT NOT NULL DEFAULT 0
    CHECK (refunded_minor >= 0 AND refunded_minor <= total_minor),
  is_free BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN (
    'pending_payment','payment_failed','paid_pending_fulfilment',
    'fulfilment_failed','fulfilled','refund_requested',
    'refund_pending','partially_refunded','refunded','cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'unverified' CHECK (
    payment_status IN ('unverified','verified','failed','not_required')),
  fulfilment_failed BOOLEAN NOT NULL DEFAULT FALSE,
  dispute_status TEXT NOT NULL DEFAULT 'none'
    CHECK (dispute_status IN ('none','open','resolved')),
  dispute_reason TEXT CHECK (char_length(dispute_reason) <= 1000),
  dispute_resolution TEXT
    CHECK (dispute_resolution IN ('restore','refund')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Free is an explicit declaration, never an accidental zero,
  -- and a free order carries no payment reference.
  CHECK ((total_minor = 0) = is_free),
  CHECK (NOT is_free OR payment_ref IS NULL),
  CHECK (is_free OR payment_ref IS NOT NULL),
  CHECK (buyer_id <> seller_id),
  -- Fulfilled/refunded states require verified (or not-required)
  -- payment: access and refunds cannot precede payment truth.
  CHECK (status NOT IN ('fulfilled','partially_refunded','refunded',
      'paid_pending_fulfilment','fulfilment_failed')
    OR payment_status IN ('verified','not_required')),
  CHECK (status <> 'refunded' OR refunded_minor = total_minor),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_number)
);
CREATE UNIQUE INDEX shop_order_orders_payment_ref_uq
  ON shop_order_orders (tenant_id, payment_ref)
  WHERE payment_ref IS NOT NULL;
CREATE INDEX shop_order_orders_buyer_idx
  ON shop_order_orders (tenant_id, buyer_id, status);
CREATE INDEX shop_order_orders_seller_idx
  ON shop_order_orders (tenant_id, seller_id, status);

CREATE TABLE shop_order_items (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id UUID NOT NULL,
  product_id TEXT NOT NULL,
  product_version TEXT NOT NULL,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  delivery_type TEXT NOT NULL
    CHECK (delivery_type IN ('download','access_grant','licence_key')),
  quantity INT NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 100),
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  line_total_minor BIGINT NOT NULL CHECK (line_total_minor >= 0),
  audience TEXT NOT NULL DEFAULT 'all_ages'
    CHECK (audience IN ('all_ages','guardian_required','adults_only')),
  min_age INT NOT NULL DEFAULT 0 CHECK (min_age BETWEEN 0 AND 25),
  refunded BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (line_total_minor = quantity * unit_price_minor),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, product_id),
  FOREIGN KEY (tenant_id, order_id)
    REFERENCES shop_order_orders (tenant_id, id)
);

CREATE TABLE shop_order_entitlements (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id UUID NOT NULL,
  item_id UUID NOT NULL,
  buyer_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','suspended','revoked')),
  -- Opaque host reference. Never returned by the service.
  entitlement_ref TEXT NOT NULL,
  revocation_pending BOOLEAN NOT NULL DEFAULT FALSE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, item_id),
  FOREIGN KEY (tenant_id, order_id)
    REFERENCES shop_order_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)
    REFERENCES shop_order_items (tenant_id, id)
);

CREATE TABLE shop_order_receipts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id UUID NOT NULL,
  receipt_number TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
  is_free BOOLEAN NOT NULL DEFAULT FALSE,
  items JSONB NOT NULL,
  payment_ref_masked TEXT,
  integrity_hash TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One immutable receipt per order; refunds are adjustments
  -- read from refund requests, never edits to this row.
  UNIQUE (tenant_id, order_id),
  UNIQUE (tenant_id, receipt_number),
  FOREIGN KEY (tenant_id, order_id)
    REFERENCES shop_order_orders (tenant_id, id)
);

CREATE TABLE shop_order_refund_requests (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id UUID NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  item_ids JSONB NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  status TEXT NOT NULL DEFAULT 'pending_decision' CHECK (status IN (
    'pending_decision','approved_pending_refund','refunded','rejected')),
  decision_reason TEXT CHECK (char_length(decision_reason) <= 1000),
  decided_by TEXT,
  -- Internal only: never returned by the service.
  refund_ref TEXT,
  processing_error TEXT,
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'rejected' OR decision_reason IS NOT NULL),
  CHECK (status <> 'refunded' OR refund_ref IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id)
    REFERENCES shop_order_orders (tenant_id, id)
);
CREATE INDEX shop_order_refund_requests_order_idx
  ON shop_order_refund_requests (tenant_id, order_id, status);

CREATE TABLE shop_order_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id UUID NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id)
    REFERENCES shop_order_orders (tenant_id, id)
);

CREATE TABLE shop_order_idempotency (
  tenant_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  order_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, buyer_id, operation, key)
);

ALTER TABLE shop_order_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_order_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_order_items FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_order_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_order_entitlements FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_order_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_order_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_order_refund_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_order_refund_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_order_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_order_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_order_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_order_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

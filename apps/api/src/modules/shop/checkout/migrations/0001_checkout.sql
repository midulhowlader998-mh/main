-- Checkout (steps 391-395): checkout_carts, checkout_cart_items,
-- checkout_sessions, checkout_session_items, checkout_payment_attempts,
-- checkout_coupons, checkout_coupon_redemptions, checkout_audit,
-- checkout_idempotency. The spec names (carts, cart_items,
-- checkout_sessions, payment_attempts, coupons) carry the checkout_
-- prefix because the shop core beside this submodule already owns its
-- own tables. No price is owned here: cart lines keep only the
-- add-time price for change detection, session lines snapshot the
-- catalog price at session creation, and payment attempts record what
-- the host payment port verified. Digital only: no shipping/weight/
-- address columns exist. Every row carries tenant_id; composite
-- (tenant_id, id) foreign keys make cross-tenant references
-- impossible, RLS is forced with no permissive policy for the app
-- role (service sets app.tenant_id and the Coordinator adds the
-- scoped policy when wiring). Totals arithmetic, the paid-requires-
-- verification rule and coupon shapes are pinned by CHECKs; the rest
-- is enforced in the service. Attempts, redemptions and audit are
-- append-only: no UPDATE/DELETE grants are issued here.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE checkout_carts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, buyer_id)
);

CREATE TABLE checkout_cart_items (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  cart_id UUID NOT NULL,
  product_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  quantity INT NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  -- Add-time catalog price, only for price-changed detection; the
  -- charged amount is always re-read from the catalog.
  price_at_add_minor BIGINT NOT NULL CHECK (price_at_add_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, cart_id, product_id),
  FOREIGN KEY (tenant_id, cart_id)
    REFERENCES checkout_carts (tenant_id, id)
);

CREATE TABLE checkout_coupons (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  code TEXT NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'),
  kind TEXT NOT NULL CHECK (kind IN ('percent', 'fixed')),
  percent INT CHECK (percent BETWEEN 1 AND 100),
  amount_minor BIGINT CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  min_subtotal_minor BIGINT NOT NULL DEFAULT 0
    CHECK (min_subtotal_minor >= 0),
  max_redemptions INT NOT NULL CHECK (max_redemptions >= 1),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Exactly one discount kind, with its own field present.
  CHECK ((kind = 'percent') = (percent IS NOT NULL)),
  CHECK ((kind = 'fixed') = (amount_minor IS NOT NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE checkout_sessions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN (
    'pending_payment', 'payment_verified', 'paid', 'cancelled',
    'expired')),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  subtotal_minor BIGINT NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
  coupon_id UUID,
  coupon_code TEXT CHECK (coupon_code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'),
  verified_amount_minor BIGINT CHECK (verified_amount_minor >= 0),
  verified_currency TEXT CHECK (verified_currency ~ '^[A-Z]{3}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  -- Server arithmetic is pinned in the database too.
  CHECK (subtotal_minor - discount_minor = total_minor),
  CHECK (discount_minor <= subtotal_minor),
  -- Paid requires proof: a verified amount equal to the total, or a
  -- zero total. There is no paid-without-verification row shape.
  CHECK (status <> 'paid' OR paid_at IS NOT NULL),
  CHECK (status <> 'paid' OR total_minor = 0 OR (
    verified_amount_minor = total_minor AND
    verified_currency = currency)),
  CHECK (status <> 'payment_verified' OR (
    verified_amount_minor = total_minor AND
    verified_currency = currency)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, coupon_id)
    REFERENCES checkout_coupons (tenant_id, id)
);
CREATE INDEX checkout_sessions_buyer_idx
  ON checkout_sessions (tenant_id, buyer_id, status);

CREATE TABLE checkout_session_items (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id UUID NOT NULL,
  product_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  quantity INT NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  -- Catalog price snapshot at session creation; payment re-checks it
  -- against the live catalog before any verification.
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  entitlement_id TEXT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, session_id, product_id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES checkout_sessions (tenant_id, id)
);

CREATE TABLE checkout_payment_attempts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'port_unbound', 'verified', 'amount_mismatch', 'not_verified',
    'grant_failed', 'price_changed', 'coupon_invalid')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- Provider reference; never returned in buyer/seller views.
  payment_ref TEXT CHECK (char_length(payment_ref) <= 256),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES checkout_sessions (tenant_id, id)
);

CREATE TABLE checkout_coupon_redemptions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  coupon_id UUID NOT NULL,
  session_id UUID NOT NULL,
  buyer_id TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One redemption per buyer per coupon, and one per session.
  UNIQUE (tenant_id, coupon_id, buyer_id),
  UNIQUE (tenant_id, session_id),
  FOREIGN KEY (tenant_id, coupon_id)
    REFERENCES checkout_coupons (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES checkout_sessions (tenant_id, id)
);

CREATE TABLE checkout_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id UUID,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id)
    REFERENCES checkout_sessions (tenant_id, id)
);

CREATE TABLE checkout_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

ALTER TABLE checkout_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_carts FORCE ROW LEVEL SECURITY;
ALTER TABLE checkout_cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_cart_items FORCE ROW LEVEL SECURITY;
ALTER TABLE checkout_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_coupons FORCE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE checkout_session_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_session_items FORCE ROW LEVEL SECURITY;
ALTER TABLE checkout_payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_payment_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE checkout_coupon_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_coupon_redemptions FORCE ROW LEVEL SECURITY;
ALTER TABLE checkout_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE checkout_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

-- Earning module schema (PostgreSQL). Owner: earning module only.
-- Mirrors types.ts/listings.ts/orders.ts/coupons.ts/ledger.ts/reviews.ts:
-- digital-only listings, orders, coupons, affiliate accounts, an
-- append-only ledger, payouts, entitlements, verified-purchase reviews
-- and refunds. There is deliberately no physical-goods category, stock
-- or shipping column anywhere.
--
-- Money honesty in the schema:
--   * Integer minor units only; no float column touches an amount.
--     Order splits sum exactly (list - discount = total =
--     platform + affiliate + seller) as CHECKs, not service hope.
--   * An order is paid/partially_refunded/refunded only with a provider
--     reference and paid_at recorded; unpaid states carry neither.
--     Free orders settle with provider_ref 'free' (orders.ts), so the
--     one-order-per-provider-reference unique index excludes that value.
--   * Checkout and refund idempotency keys are UNIQUE per buyer/order,
--     so a retried call replays instead of double-charging/refunding.
--   * The ledger is append-only: a trigger refuses DELETE and refuses
--     UPDATE of anything except shortening available_at (buyer receipt
--     confirmation ending the hold early, orders.ts). Balances are
--     always derived from entries; there is no stored balance to drift.
--   * A payout is 'paid' only with a provider reference and paid_at;
--     rejection requires the reason. Payout request debits and
--     rejection reversals are ledger rows (ledger.ts).
--   * Coupon reserved + redeemed can never exceed max_redemptions, so
--     parallel checkouts cannot oversell a limited coupon; the adapter
--     must still lock the coupon row while reserving (the CHECK is the
--     backstop, the lock is what makes the count update serial).
--   * No self-purchase / self-review / self-or-seller affiliate, as
--     CHECKs where the row itself proves it.
-- What stays in the service/adapter transaction: exact-amount payment
-- confirmation, balance sufficiency for a payout (serialise per account
-- with an advisory transaction lock before summing the ledger -- a
-- CHECK cannot sum other rows), refund split convergence, and rating
-- aggregate refresh (rating_count/rating_average below are derived from
-- visible reviews, never an independent source of truth).
--
-- Platform-level marketplace: no tenant_id in the domain, so tenant RLS
-- does not apply. Tables are reachable only through the earning service
-- path (buyers have no route to confirm their own payment), never
-- directly from user APIs; that role separation is server/coordinator
-- work and is not claimed by this migration.

BEGIN;

CREATE TABLE earning_listings (
  id              text PRIMARY KEY,
  seller_id       text NOT NULL CHECK (char_length(btrim(seller_id)) > 0),
  slug            text NOT NULL UNIQUE
                    CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
                    CHECK (char_length(slug) <= 80),
  title           text NOT NULL
                    CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  description     text NOT NULL DEFAULT ''
                    CHECK (char_length(description) <= 10000),
  category        text NOT NULL CHECK (category IN (
                    'course','ebook','software','template','theme','plugin',
                    'audio','video','design_asset','consulting',
                    'other_digital')),
  price_minor     bigint NOT NULL CHECK (price_minor >= 0),
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  affiliate_bps   integer NOT NULL DEFAULT 0
                    CHECK (affiliate_bps BETWEEN 0 AND 10000),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN (
                    'draft','in_review','published','rejected','suspended',
                    'archived')),
  review_note     text NOT NULL DEFAULT '',
  rating_count    integer NOT NULL DEFAULT 0 CHECK (rating_count >= 0),
  rating_average  numeric(3,2) NOT NULL DEFAULT 0
                    CHECK (rating_average = 0
                           OR rating_average BETWEEN 1 AND 5),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  CHECK (updated_at >= created_at),
  -- A listing that reached the public catalog remembers when, even
  -- after suspension/archiving; entitlements survive both.
  CHECK (status NOT IN ('published','suspended')
         OR published_at IS NOT NULL),
  CHECK (status NOT IN ('rejected','suspended')
         OR char_length(btrim(review_note)) > 0),
  CHECK (rating_count > 0 OR rating_average = 0)
);
CREATE INDEX earning_listings_catalog
  ON earning_listings (category, published_at DESC) WHERE status = 'published';
CREATE INDEX earning_listings_seller
  ON earning_listings (seller_id, created_at DESC);

CREATE TABLE earning_coupons (
  id               text PRIMARY KEY,
  seller_id        text NOT NULL CHECK (char_length(btrim(seller_id)) > 0),
  listing_id       text REFERENCES earning_listings(id) ON DELETE RESTRICT,
  code             text NOT NULL
                     CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]*$')
                     CHECK (char_length(code) <= 40),
  kind             text NOT NULL CHECK (kind IN ('percent','fixed')),
  -- percent: basis points 1..10000. fixed: minor units >= 1.
  value            bigint NOT NULL CHECK (value >= 1),
  currency         text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  min_spend_minor  bigint NOT NULL DEFAULT 0 CHECK (min_spend_minor >= 0),
  max_redemptions  integer CHECK (max_redemptions >= 1),
  reserved_count   integer NOT NULL DEFAULT 0 CHECK (reserved_count >= 0),
  redeemed_count   integer NOT NULL DEFAULT 0 CHECK (redeemed_count >= 0),
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz NOT NULL,
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (seller_id, code),
  CHECK (kind <> 'percent' OR value <= 10000),
  CHECK (ends_at > starts_at),
  CHECK (max_redemptions IS NULL
         OR reserved_count + redeemed_count <= max_redemptions)
);
CREATE INDEX earning_coupons_seller
  ON earning_coupons (seller_id, active);
CREATE INDEX earning_coupons_listing
  ON earning_coupons (listing_id) WHERE listing_id IS NOT NULL;

-- A listing-scoped coupon belongs to that listing's seller and currency
-- (coupons.ts); cross-row, so a trigger, checked on write.
CREATE OR REPLACE FUNCTION earning_guard_coupon_listing() RETURNS trigger AS $$
DECLARE
  listing_seller text;
  listing_currency text;
BEGIN
  IF NEW.listing_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT seller_id, currency INTO listing_seller, listing_currency
    FROM earning_listings WHERE id = NEW.listing_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'coupon listing % does not exist', NEW.listing_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF listing_seller <> NEW.seller_id OR listing_currency <> NEW.currency THEN
    RAISE EXCEPTION 'coupon seller/currency must match its listing'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER earning_coupons_listing_guard
  BEFORE INSERT OR UPDATE OF seller_id, listing_id, currency
  ON earning_coupons
  FOR EACH ROW EXECUTE FUNCTION earning_guard_coupon_listing();

CREATE TABLE earning_affiliate_accounts (
  user_id    text PRIMARY KEY CHECK (char_length(btrim(user_id)) > 0),
  code       text NOT NULL UNIQUE
               CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{2,23}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE earning_orders (
  id                  text PRIMARY KEY,
  buyer_id            text NOT NULL CHECK (char_length(btrim(buyer_id)) > 0),
  seller_id           text NOT NULL CHECK (char_length(btrim(seller_id)) > 0),
  listing_id          text NOT NULL
                        REFERENCES earning_listings(id) ON DELETE RESTRICT,
  listing_title       text NOT NULL,  -- snapshot; later edits never rewrite it
  currency            text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  list_price_minor    bigint NOT NULL CHECK (list_price_minor >= 0),
  discount_minor      bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  total_minor         bigint NOT NULL CHECK (total_minor >= 0),
  platform_fee_minor  bigint NOT NULL CHECK (platform_fee_minor >= 0),
  affiliate_minor     bigint NOT NULL DEFAULT 0 CHECK (affiliate_minor >= 0),
  seller_minor        bigint NOT NULL CHECK (seller_minor >= 0),
  affiliate_id        text REFERENCES earning_affiliate_accounts(user_id)
                        ON DELETE RESTRICT,
  coupon_id           text REFERENCES earning_coupons(id) ON DELETE RESTRICT,
  status              text NOT NULL DEFAULT 'pending_payment' CHECK (status IN (
                        'pending_payment','paid','cancelled','expired',
                        'partially_refunded','refunded')),
  refunded_minor      bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  provider_ref        text CHECK (provider_ref IS NULL
                                  OR char_length(btrim(provider_ref)) > 0),
  idempotency_key     text NOT NULL
                        CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  paid_at             timestamptz,
  receipt_confirmed_at timestamptz,
  UNIQUE (buyer_id, idempotency_key),
  -- Composite-FK targets for entitlements and reviews below.
  UNIQUE (id, buyer_id, listing_id),
  UNIQUE (id, buyer_id, seller_id, listing_id),
  CHECK (expires_at > created_at),
  CHECK (buyer_id <> seller_id),
  CHECK (affiliate_id IS NULL
         OR (affiliate_id <> buyer_id AND affiliate_id <> seller_id)),
  CHECK (affiliate_id IS NOT NULL OR affiliate_minor = 0),
  CHECK (list_price_minor - discount_minor = total_minor),
  CHECK (platform_fee_minor + affiliate_minor + seller_minor = total_minor),
  CHECK (refunded_minor <= total_minor),
  -- Paid states are only reachable with provider proof recorded;
  -- unpaid states carry no proof and no refund.
  CHECK (status NOT IN ('paid','partially_refunded','refunded')
         OR (provider_ref IS NOT NULL AND paid_at IS NOT NULL)),
  CHECK (status NOT IN ('pending_payment','cancelled','expired')
         OR (provider_ref IS NULL AND paid_at IS NULL
             AND refunded_minor = 0 AND receipt_confirmed_at IS NULL)),
  CHECK (status <> 'paid' OR refunded_minor = 0),
  CHECK (status <> 'partially_refunded'
         OR (refunded_minor > 0 AND refunded_minor < total_minor)),
  CHECK (status <> 'refunded'
         OR (total_minor > 0 AND refunded_minor = total_minor)),
  CHECK (receipt_confirmed_at IS NULL OR paid_at IS NOT NULL)
);
-- One real provider payment settles exactly one order. 'free' is the
-- shared no-provider marker for zero-total orders (orders.ts).
CREATE UNIQUE INDEX earning_orders_provider_ref_once
  ON earning_orders (provider_ref)
  WHERE provider_ref IS NOT NULL AND provider_ref <> 'free';
CREATE INDEX earning_orders_buyer ON earning_orders (buyer_id, created_at DESC);
CREATE INDEX earning_orders_seller ON earning_orders (seller_id, created_at DESC);
CREATE INDEX earning_orders_expiry
  ON earning_orders (expires_at) WHERE status = 'pending_payment';

CREATE TABLE earning_entitlements (
  id         text PRIMARY KEY,
  buyer_id   text NOT NULL,
  listing_id text NOT NULL,
  order_id   text NOT NULL UNIQUE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  -- Set only on full refund; archiving/suspending a listing never does.
  revoked_at timestamptz,
  FOREIGN KEY (order_id, buyer_id, listing_id)
    REFERENCES earning_orders (id, buyer_id, listing_id) ON DELETE RESTRICT,
  CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE INDEX earning_entitlements_buyer_live
  ON earning_entitlements (buyer_id, granted_at DESC) WHERE revoked_at IS NULL;

CREATE TABLE earning_payouts (
  id              text PRIMARY KEY,
  user_id         text NOT NULL CHECK (char_length(btrim(user_id)) > 0),
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- Masked destination reference supplied by the user; never a secret.
  destination_ref text NOT NULL
                    CHECK (char_length(btrim(destination_ref)) BETWEEN 1 AND 120),
  status          text NOT NULL DEFAULT 'requested' CHECK (status IN
                    ('requested','approved','paid','rejected')),
  provider_ref    text CHECK (provider_ref IS NULL
                              OR char_length(btrim(provider_ref)) > 0),
  decision_note   text NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  paid_at         timestamptz,
  CHECK (status <> 'requested'
         OR (decided_at IS NULL AND paid_at IS NULL
             AND provider_ref IS NULL)),
  CHECK (status <> 'approved'
         OR (decided_at IS NOT NULL AND paid_at IS NULL
             AND provider_ref IS NULL)),
  -- 'paid' only on real provider proof, never the platform's own word.
  CHECK (status <> 'paid'
         OR (provider_ref IS NOT NULL AND paid_at IS NOT NULL
             AND decided_at IS NOT NULL)),
  CHECK (status <> 'rejected'
         OR (decided_at IS NOT NULL AND paid_at IS NULL
             AND provider_ref IS NULL
             AND char_length(btrim(decision_note)) > 0))
);
CREATE INDEX earning_payouts_user ON earning_payouts (user_id, created_at DESC);
CREATE INDEX earning_payouts_queue
  ON earning_payouts (created_at) WHERE status IN ('requested','approved');

-- Append-only ledger. Signed minor units: credits positive, debits
-- negative. available_at is the escrow-style hold release; debits count
-- immediately in balanceOf() regardless of it.
CREATE TABLE earning_ledger_entries (
  id           text PRIMARY KEY,
  account_id   text NOT NULL CHECK (char_length(btrim(account_id)) > 0),
  type         text NOT NULL CHECK (type IN (
                 'sale_credit','platform_fee','affiliate_commission',
                 'refund_debit','payout_debit','payout_reversal')),
  amount_minor bigint NOT NULL,
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  order_id     text REFERENCES earning_orders(id) ON DELETE RESTRICT,
  payout_id    text REFERENCES earning_payouts(id) ON DELETE RESTRICT,
  available_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  note         text NOT NULL DEFAULT '',
  CHECK (type NOT IN ('sale_credit','platform_fee','affiliate_commission',
                      'payout_reversal') OR amount_minor >= 0),
  CHECK (type NOT IN ('refund_debit','payout_debit') OR amount_minor < 0),
  CHECK (type NOT IN ('sale_credit','platform_fee','affiliate_commission',
                      'refund_debit')
         OR (order_id IS NOT NULL AND payout_id IS NULL)),
  CHECK (type NOT IN ('payout_debit','payout_reversal')
         OR (payout_id IS NOT NULL AND order_id IS NULL))
);
CREATE INDEX earning_ledger_account
  ON earning_ledger_entries (account_id, currency, available_at);
CREATE INDEX earning_ledger_order
  ON earning_ledger_entries (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX earning_ledger_payout
  ON earning_ledger_entries (payout_id) WHERE payout_id IS NOT NULL;

-- Append-only enforcement. The single permitted mutation is shortening
-- available_at (receipt confirmation ends the hold early for positive
-- entries); amount/account/type/references can never be rewritten and
-- rows can never be deleted. Corrections are new entries.
CREATE OR REPLACE FUNCTION earning_guard_ledger_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'earning ledger is append-only; entries cannot be deleted'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.account_id IS DISTINCT FROM OLD.account_id
     OR NEW.type IS DISTINCT FROM OLD.type
     OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.payout_id IS DISTINCT FROM OLD.payout_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.available_at > OLD.available_at THEN
    RAISE EXCEPTION 'earning ledger entries are immutable except hold release'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER earning_ledger_append_only
  BEFORE UPDATE OR DELETE ON earning_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION earning_guard_ledger_mutation();

CREATE TABLE earning_refunds (
  id              text PRIMARY KEY,
  order_id        text NOT NULL
                    REFERENCES earning_orders(id) ON DELETE RESTRICT,
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  reason          text NOT NULL
                    CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  actor_id        text NOT NULL CHECK (char_length(btrim(actor_id)) > 0),
  idempotency_key text NOT NULL
                    CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, idempotency_key)
);
CREATE INDEX earning_refunds_order ON earning_refunds (order_id, created_at);

CREATE TABLE earning_reviews (
  id           text PRIMARY KEY,
  order_id     text NOT NULL UNIQUE,
  listing_id   text NOT NULL,
  buyer_id     text NOT NULL,
  seller_id    text NOT NULL,
  rating       integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text         text NOT NULL DEFAULT '' CHECK (char_length(text) <= 2000),
  seller_reply text NOT NULL DEFAULT ''
                 CHECK (char_length(seller_reply) <= 2000),
  visible      boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  -- Verified purchase only: the review's buyer/seller/listing must be
  -- the order's, proven by the composite FK, and never a self-review.
  FOREIGN KEY (order_id, buyer_id, seller_id, listing_id)
    REFERENCES earning_orders (id, buyer_id, seller_id, listing_id)
    ON DELETE RESTRICT,
  CHECK (buyer_id <> seller_id),
  CHECK (updated_at >= created_at)
);
CREATE INDEX earning_reviews_listing_visible
  ON earning_reviews (listing_id, created_at DESC) WHERE visible;

COMMIT;

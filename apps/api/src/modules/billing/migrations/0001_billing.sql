-- Billing module schema (PostgreSQL). Owner: billing module only.
-- tenant_id + RLS on every tenant table (ADR-004), integer minor units
-- (architecture 03), idempotency + webhook-event uniqueness (ADR-009),
-- one DB transaction per money movement incl. the wallet ledger write
-- (ADR-008). Webhook rows are the dedupe/replay guard: a second delivery
-- of (gateway_id, event_id) can never credit twice.

BEGIN;

CREATE TABLE billing_prices (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL,
  product_ref   text NOT NULL,
  currency      char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  interval      text NOT NULL CHECK (interval IN ('one_time','month','year')),
  tax_rate_bps  integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  tax_inclusive boolean NOT NULL DEFAULT false,
  -- Seller-set trial offer (never buyer-chosen); once per account+product.
  trial_days    integer NOT NULL DEFAULT 0 CHECK (trial_days BETWEEN 0 AND 90),
  active        boolean NOT NULL DEFAULT true,
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, product_ref, interval, currency, version)
);
CREATE INDEX billing_prices_tenant_product ON billing_prices (tenant_id, product_ref, active);

CREATE TABLE billing_subscriptions (
  id                   text PRIMARY KEY,
  tenant_id            text NOT NULL,
  account_id           text NOT NULL,
  price_id             text NOT NULL REFERENCES billing_prices(id),
  status               text NOT NULL CHECK (status IN
                         ('incomplete','trialing','active','past_due','cancelled','expired')),
  current_period_start timestamptz NOT NULL,
  current_period_end   timestamptz NOT NULL,
  trial_ends_at        timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  failed_renewals      integer NOT NULL DEFAULT 0 CHECK (failed_renewals >= 0),
  idempotency_key      text NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE billing_checkout_sessions (
  id               text PRIMARY KEY,
  tenant_id        text NOT NULL,
  buyer_account_id text NOT NULL,
  price_id         text NOT NULL REFERENCES billing_prices(id),
  subscription_id  text REFERENCES billing_subscriptions(id),
  currency         char(3) NOT NULL,
  subtotal_minor   bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor        bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor      bigint NOT NULL CHECK (total_minor > 0),
  status           text NOT NULL CHECK (status IN ('open','completed','expired','cancelled')),
  expires_at       timestamptz NOT NULL,
  idempotency_key  text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (subtotal_minor + tax_minor = total_minor)
);

CREATE TABLE billing_payment_intents (
  id                  text PRIMARY KEY,
  tenant_id           text NOT NULL,
  checkout_session_id text NOT NULL REFERENCES billing_checkout_sessions(id),
  gateway_id          text NOT NULL,
  gateway_ref         text,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  currency            char(3) NOT NULL,
  status              text NOT NULL CHECK (status IN
                        ('requires_payment','processing','succeeded','failed','cancelled')),
  idempotency_key     text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (status <> 'succeeded' OR gateway_ref IS NOT NULL)
);
CREATE UNIQUE INDEX billing_payment_intents_gateway_ref
  ON billing_payment_intents (gateway_id, gateway_ref) WHERE gateway_ref IS NOT NULL;

CREATE TABLE billing_webhook_events (
  id           text PRIMARY KEY,
  gateway_id   text NOT NULL,
  event_id     text NOT NULL,
  type         text NOT NULL,
  gateway_ref  text NOT NULL,
  status       text NOT NULL CHECK (status IN
                 ('processed','duplicate','amount_mismatch','unknown_payment')),
  received_at  timestamptz NOT NULL DEFAULT now()
);
-- Exactly one processed row per gateway event; replays land as 'duplicate'.
CREATE UNIQUE INDEX billing_webhook_events_processed_once
  ON billing_webhook_events (gateway_id, event_id) WHERE status = 'processed';

CREATE TABLE billing_invoices (
  id                   text PRIMARY KEY,
  tenant_id            text NOT NULL,
  account_id           text NOT NULL,
  number               text NOT NULL,
  subscription_id      text REFERENCES billing_subscriptions(id),
  checkout_session_id  text REFERENCES billing_checkout_sessions(id),
  payment_intent_id    text REFERENCES billing_payment_intents(id),
  currency             char(3) NOT NULL,
  lines                jsonb NOT NULL,
  subtotal_minor       bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor            bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor          bigint NOT NULL CHECK (total_minor >= 0),
  amount_paid_minor    bigint NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  amount_refunded_minor bigint NOT NULL DEFAULT 0 CHECK (amount_refunded_minor >= 0),
  status               text NOT NULL CHECK (status IN
                         ('draft','open','paid','void','uncollectible')),
  issued_at            timestamptz NOT NULL DEFAULT now(),
  void_reason          text,
  replaces_invoice_id  text REFERENCES billing_invoices(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number),
  CHECK (subtotal_minor + tax_minor = total_minor),
  CHECK (amount_refunded_minor <= amount_paid_minor),
  CHECK (status <> 'void' OR void_reason IS NOT NULL)
);

CREATE TABLE billing_refunds (
  id                 text PRIMARY KEY,
  tenant_id          text NOT NULL,
  payment_intent_id  text NOT NULL REFERENCES billing_payment_intents(id),
  invoice_id         text REFERENCES billing_invoices(id),
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  currency           char(3) NOT NULL,
  status             text NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  reason             text NOT NULL,
  gateway_refund_ref text,
  failure_reason     text,
  idempotency_key    text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (status <> 'succeeded' OR gateway_refund_ref IS NOT NULL)
);

CREATE TABLE billing_ledger_splits (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  order_ref       text NOT NULL,
  total_minor     bigint NOT NULL CHECK (total_minor > 0),
  currency        char(3) NOT NULL,
  parts           jsonb NOT NULL,  -- [{partyId, bps, amountMinor}], sums to total_minor
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, order_ref)
);

ALTER TABLE billing_prices            ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_subscriptions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_payment_intents   ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_invoices          ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_refunds           ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_ledger_splits     ENABLE ROW LEVEL SECURITY;
-- billing_webhook_events has no tenant_id (gateway-scoped); it is only
-- reachable through the signature-verified webhook path, never user APIs.

CREATE POLICY billing_tenant_isolation ON billing_prices
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_tenant_isolation ON billing_subscriptions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_tenant_isolation ON billing_checkout_sessions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_tenant_isolation ON billing_payment_intents
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_tenant_isolation ON billing_invoices
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_tenant_isolation ON billing_refunds
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_tenant_isolation ON billing_ledger_splits
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

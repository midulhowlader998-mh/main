-- Payments gateway framework. PostgreSQL.
-- Mirrors service.js: exact integer-minor amounts (no float columns),
-- one settlement per payment (UNIQUE), webhook dedupe by
-- (provider_id, event_id), refund reservation enforced by trigger.
-- Provider secrets are NEVER stored here; they live in the parent app's
-- secret store and are handed to registerProvider() at boot.
BEGIN;

CREATE TABLE payments_providers (
  id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  currencies TEXT[] NOT NULL DEFAULT '{}',
  webhook_configured BOOLEAN NOT NULL DEFAULT FALSE,
  supports_refund BOOLEAN NOT NULL DEFAULT FALSE,
  supports_reconcile BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE payments_payments (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES payments_providers(id) ON DELETE RESTRICT,
  provider_charge_id TEXT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reference TEXT NOT NULL,
  payer_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending','requires_action','pending_verification','succeeded',
    'partially_refunded','refunded','failed','provider_error','quarantined')),
  redirect_url TEXT CHECK (redirect_url IS NULL OR redirect_url LIKE 'https://%'),
  mismatch JSONB,
  last_error TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  idempotency_fingerprint TEXT NOT NULL,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Settled-family statuses must carry a settlement timestamp; the
  -- payments_settlements row is the actual proof (see below).
  CHECK (status NOT IN ('succeeded','partially_refunded','refunded') OR settled_at IS NOT NULL),
  UNIQUE (provider_id, provider_charge_id)
);
CREATE INDEX payments_payments_status_idx ON payments_payments (status, created_at);
CREATE INDEX payments_payments_reference_idx ON payments_payments (reference);

-- Exactly one settlement per payment: duplicate webhooks / duplicate
-- success claims hit this UNIQUE constraint instead of settling twice.
-- amount_minor/currency are copied from the payment only after the exact
-- provider echo matched; the FK + app check keep them identical.
CREATE TABLE payments_settlements (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL UNIQUE REFERENCES payments_payments(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES payments_providers(id) ON DELETE RESTRICT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  source TEXT NOT NULL CHECK (source IN ('provider_response','webhook','reconcile')),
  event_id TEXT,
  settled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE payments_refunds (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments_payments(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES payments_providers(id) ON DELETE RESTRICT,
  provider_refund_id TEXT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending','pending_verification','succeeded','failed',
    'provider_error','quarantined')),
  reason TEXT,
  actor_id TEXT NOT NULL,
  mismatch JSONB,
  last_error TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  idempotency_fingerprint TEXT NOT NULL,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'succeeded' OR settled_at IS NOT NULL),
  UNIQUE (provider_id, provider_refund_id)
);
CREATE INDEX payments_refunds_payment_idx ON payments_refunds (payment_id, status);

-- Reserved (non-failed) refunds for a payment may never exceed the settled
-- amount. Mirrors the service reservation rule at the database level.
CREATE OR REPLACE FUNCTION payments_refund_cap() RETURNS trigger AS $$
DECLARE
  settled BIGINT;
  reserved BIGINT;
BEGIN
  SELECT amount_minor INTO settled FROM payments_settlements WHERE payment_id = NEW.payment_id;
  IF settled IS NULL THEN
    RAISE EXCEPTION 'refund for unsettled payment %', NEW.payment_id;
  END IF;
  SELECT COALESCE(SUM(amount_minor), 0) INTO reserved
    FROM payments_refunds
   WHERE payment_id = NEW.payment_id
     AND status IN ('pending','pending_verification','quarantined','provider_error','succeeded')
     AND id <> NEW.id;
  IF NEW.status IN ('pending','pending_verification','quarantined','provider_error','succeeded')
     AND reserved + NEW.amount_minor > settled THEN
    RAISE EXCEPTION 'refund exceeds settled amount for payment %', NEW.payment_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payments_refunds_cap
  BEFORE INSERT OR UPDATE ON payments_refunds
  FOR EACH ROW EXECUTE FUNCTION payments_refund_cap();

-- Verified webhook events only (signature checked before insert).
-- (provider_id, event_id) is the dedupe key; body_fingerprint detects a
-- redelivery with a different body. Unverified/unknown events are rejected
-- and never recorded, so provider retries are processed, not deduped away.
CREATE TABLE payments_webhook_events (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES payments_providers(id) ON DELETE RESTRICT,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'payment.succeeded','payment.failed','refund.succeeded','refund.failed')),
  payment_id TEXT REFERENCES payments_payments(id) ON DELETE RESTRICT,
  refund_id TEXT REFERENCES payments_refunds(id) ON DELETE RESTRICT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  outcome TEXT NOT NULL CHECK (outcome IN (
    'settled','duplicate_settlement','failed_recorded','ignored_out_of_order',
    'pending_verification','quarantined_amount_mismatch','quarantined_contradiction',
    'refund_settled','duplicate_refund_settlement','refund_failed_recorded','pending')),
  body_fingerprint TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider_id, event_id)
);
CREATE INDEX payments_webhook_events_payment_idx ON payments_webhook_events (payment_id, received_at);

CREATE TABLE payments_audit_log (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payments_audit_entity_idx ON payments_audit_log (entity_id, created_at);

COMMIT;

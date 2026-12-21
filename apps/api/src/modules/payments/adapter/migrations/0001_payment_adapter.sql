-- Steps 111-115 payment adapter: adapter-owned tables only.
-- ledger_entries / idempotency_keys belong to the wallet/shared topics;
-- this module reaches them through ports and keeps its idempotency claim
-- as UNIQUE(tenant_id, payer_id, idempotency_key) on the attempt itself.
-- No provider secret column exists anywhere: secrets stay in the host
-- secret store / adapter closure. Not applied to a live database here.
CREATE TABLE IF NOT EXISTS payment_attempts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_session_id TEXT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL CHECK (status IN (
    'awaiting_provider','awaiting_verification','pending_verification',
    'settlement_pending','verified_paid','failed','cancelled','expired',
    'provider_error','quarantined')),
  idempotency_key TEXT NOT NULL,
  mismatch_category TEXT CHECK (mismatch_category IN
    ('amount','currency','reference','session')),
  quarantine_reason TEXT CHECK (quarantine_reason IN ('mismatch','contradiction')),
  last_error_category TEXT,
  redirect_url TEXT CHECK (redirect_url IS NULL OR redirect_url LIKE 'https://%'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ,
  CHECK (status <> 'verified_paid' OR (verified_at IS NOT NULL AND provider_session_id IS NOT NULL)),
  CHECK (status <> 'quarantined' OR quarantine_reason IS NOT NULL),
  UNIQUE (tenant_id, payer_id, idempotency_key)
);
-- One live attempt per invoice: money may already have moved beside a
-- blocking attempt, so a second charge must not start.
CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_one_blocking_per_invoice
  ON payment_attempts (tenant_id, invoice_id)
  WHERE status IN ('awaiting_provider','awaiting_verification',
    'pending_verification','settlement_pending','provider_error',
    'quarantined','verified_paid');
CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_provider_session
  ON payment_attempts (provider_id, provider_session_id)
  WHERE provider_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_attempts_tenant_payer
  ON payment_attempts (tenant_id, payer_id, created_at DESC);

-- Append-only provider observations: status + echoed amount only,
-- never raw payloads or secrets.
CREATE TABLE IF NOT EXISTS payment_provider_events (
  seq BIGSERIAL PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES payment_attempts(id),
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL,
  provider_status TEXT,
  amount_minor BIGINT CHECK (amount_minor IS NULL OR amount_minor > 0),
  category TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_provider_events_attempt
  ON payment_provider_events (attempt_id, seq);

ALTER TABLE payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_attempts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payment_attempts_tenant ON payment_attempts;
CREATE POLICY payment_attempts_tenant ON payment_attempts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE payment_provider_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_provider_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payment_provider_events_tenant ON payment_provider_events;
CREATE POLICY payment_provider_events_tenant ON payment_provider_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

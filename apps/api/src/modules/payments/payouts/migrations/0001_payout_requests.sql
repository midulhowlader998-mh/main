-- Steps 126-130 (payout): payout requests, batches, approvals.
-- The earnings ledger (ledger_entries / creator_balances, wallet and
-- balance teams) stays the balance truth and is read through a port;
-- this module owns only the payout queue. Reservations are the
-- active-status rows below: available = ledger sum - active rows.
-- Destination columns are masked snapshots only; raw bank/card data
-- must never be stored here. Money moves only through a licensed
-- provider: 'paid' requires provider id + settlement entry.
BEGIN;

CREATE TABLE IF NOT EXISTS payout_batches (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  currency        CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  created_by      TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, created_by, idempotency_key)
);

CREATE TABLE IF NOT EXISTS payout_requests (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL,
  creator_account_id TEXT NOT NULL,
  amount_minor       BIGINT NOT NULL CHECK (amount_minor > 0),
  currency           CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status             TEXT NOT NULL CHECK (status IN (
                       'pending_approval','pending_second_approval','approved',
                       'dispatching','pending_provider_confirmation',
                       'pending_verification','provider_error',
                       'settlement_pending','quarantined','paid','failed',
                       'rejected','cancelled')),
  blocked_reason     TEXT CHECK (blocked_reason IS NULL OR blocked_reason IN (
                       'no_licensed_provider','provider_disabled',
                       'insufficient_after_refund','destination_changed',
                       'destination_not_verified')),
  destination_id     TEXT NOT NULL,
  destination_version BIGINT NOT NULL CHECK (destination_version >= 1),
  destination_masked_ref TEXT NOT NULL,
  destination_last4  TEXT CHECK (destination_last4 IS NULL
                       OR destination_last4 ~ '^[0-9]{2,4}$'),
  destination_changed BOOLEAN NOT NULL DEFAULT false,
  required_approvals SMALLINT NOT NULL DEFAULT 1
                       CHECK (required_approvals IN (1, 2)),
  batch_id           TEXT REFERENCES payout_batches (id),
  provider_payout_id TEXT,
  settlement_entry_id TEXT,
  failure_reason     TEXT,
  rejection_reason   TEXT,
  idempotency_key    TEXT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, creator_account_id, idempotency_key),
  -- Paid is proof, not a claim: provider confirmation + ledger entry.
  CHECK (status <> 'paid' OR
         (provider_payout_id IS NOT NULL AND settlement_entry_id IS NOT NULL)),
  CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL),
  CHECK (destination_changed = false OR required_approvals = 2)
);

CREATE TABLE IF NOT EXISTS payout_approvals (
  payout_request_id  TEXT NOT NULL REFERENCES payout_requests (id),
  tenant_id          TEXT NOT NULL,
  admin_account_id   TEXT NOT NULL,
  destination_version BIGINT NOT NULL CHECK (destination_version >= 1),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The same admin can never supply both approvals.
  PRIMARY KEY (payout_request_id, admin_account_id)
);

CREATE INDEX IF NOT EXISTS payout_requests_tenant_status
  ON payout_requests (tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS payout_requests_creator
  ON payout_requests (tenant_id, creator_account_id, created_at);
CREATE INDEX IF NOT EXISTS payout_requests_batch
  ON payout_requests (batch_id) WHERE batch_id IS NOT NULL;

ALTER TABLE payout_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE payout_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE payout_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE payout_approvals FORCE ROW LEVEL SECURITY;

-- Tenant isolation: the host sets app.tenant_id per transaction
-- (same convention as the wallet/balance migrations).
CREATE POLICY payout_batches_tenant_isolation ON payout_batches
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY payout_requests_tenant_isolation ON payout_requests
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY payout_approvals_tenant_isolation ON payout_approvals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

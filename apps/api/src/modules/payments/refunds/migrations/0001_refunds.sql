-- Steps 121-125 refunds: refund-owned tables only.
-- ledger_entries / invoices / entitlements belong to other topics;
-- this module reaches them through ports and keeps its idempotency
-- claim as UNIQUE(tenant_id, requester_id, idempotency_key) on the
-- refund itself. No provider secret column exists anywhere: secrets
-- stay in the host secret store / adapter closure. The paid-amount
-- ceiling is enforced by the service summing counting refunds inside
-- the claim transaction; completed requires provider confirmation.
-- Not applied to a live database here.
CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  requester_id TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  provider_id TEXT,
  provider_session_id TEXT,
  provider_refund_id TEXT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  paid_amount_minor BIGINT NOT NULL CHECK (paid_amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  status TEXT NOT NULL CHECK (status IN (
    'pending_approval','pending_second_approval',
    'approved_awaiting_provider','dispatching','provider_pending',
    'awaiting_verification','pending_verification','settlement_pending',
    'completed','rejected','provider_rejected','quarantined',
    'provider_error')),
  approvals JSONB NOT NULL DEFAULT '[]'::jsonb,
  rejected_by TEXT,
  reject_reason TEXT,
  idempotency_key TEXT NOT NULL,
  mismatch_category TEXT CHECK (mismatch_category IN
    ('amount','currency','reference','session')),
  quarantine_reason TEXT CHECK (quarantine_reason IN ('mismatch','contradiction')),
  last_error_category TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  CHECK (amount_minor <= paid_amount_minor),
  CHECK (status <> 'completed' OR (verified_at IS NOT NULL
    AND completed_at IS NOT NULL AND provider_refund_id IS NOT NULL)),
  CHECK (status <> 'quarantined' OR quarantine_reason IS NOT NULL),
  CHECK (status <> 'rejected' OR (rejected_by IS NOT NULL
    AND reject_reason IS NOT NULL)),
  UNIQUE (tenant_id, requester_id, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS refunds_provider_refund
  ON refunds (provider_id, provider_refund_id)
  WHERE provider_refund_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS refunds_tenant_invoice
  ON refunds (tenant_id, invoice_id, status);
CREATE INDEX IF NOT EXISTS refunds_tenant_requester
  ON refunds (tenant_id, requester_id, created_at DESC);

CREATE TABLE IF NOT EXISTS refund_lines (
  refund_id TEXT NOT NULL REFERENCES refunds(id),
  tenant_id TEXT NOT NULL,
  line_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  PRIMARY KEY (refund_id, line_id)
);

-- Append-only observations: status + echoed amount only, never raw
-- payloads, reasons beyond the refund row, or secrets.
CREATE TABLE IF NOT EXISTS refund_events (
  seq BIGSERIAL PRIMARY KEY,
  refund_id TEXT NOT NULL REFERENCES refunds(id),
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL,
  provider_status TEXT,
  amount_minor BIGINT CHECK (amount_minor IS NULL OR amount_minor > 0),
  category TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refund_events_refund
  ON refund_events (refund_id, seq);

ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS refunds_tenant ON refunds;
CREATE POLICY refunds_tenant ON refunds
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE refund_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE refund_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS refund_lines_tenant ON refund_lines;
CREATE POLICY refund_lines_tenant ON refund_lines
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE refund_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE refund_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS refund_events_tenant ON refund_events;
CREATE POLICY refund_events_tenant ON refund_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

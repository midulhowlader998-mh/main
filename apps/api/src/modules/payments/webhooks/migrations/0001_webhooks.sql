-- Steps 116-120 webhook verification: webhook-owned tables only.
-- payment_attempts / ledger_entries belong to the adapter/wallet topics;
-- this module reaches them through ports. No provider secret column
-- exists anywhere: secrets stay in the host secret store. Dedup is
-- UNIQUE(provider_id, event_id) over VERIFIED events only — an
-- unverified event_id is never written here, so a forged delivery
-- cannot poison a future legitimate event. Not applied to a live
-- database here.
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  event_id TEXT,
  type TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'applied','ignored','held','quarantined','settlement_pending','rejected')),
  reason TEXT,
  tenant_id TEXT,
  attempt_id TEXT,
  invoice_id TEXT,
  provider_session_id TEXT,
  amount_minor BIGINT CHECK (amount_minor IS NULL OR amount_minor > 0),
  currency TEXT CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  signature_valid BOOLEAN NOT NULL DEFAULT FALSE,
  raw_body TEXT,
  raw_body_sha256 TEXT NOT NULL CHECK (raw_body_sha256 ~ '^[0-9a-f]{64}$'),
  raw_body_bytes BIGINT NOT NULL CHECK (raw_body_bytes >= 0),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  applied_at TIMESTAMPTZ,
  CHECK (status <> 'applied' OR applied_at IS NOT NULL),
  CHECK (signature_valid OR event_id IS NULL),
  CHECK (raw_body IS NOT NULL OR reason IN ('payload_too_large','provider_not_configured'))
);
-- One verified record per provider event: redelivery dedupes here.
CREATE UNIQUE INDEX IF NOT EXISTS webhook_events_provider_event
  ON webhook_events (provider_id, event_id)
  WHERE signature_valid AND event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS webhook_events_status_received
  ON webhook_events (status, received_at DESC);
CREATE INDEX IF NOT EXISTS webhook_events_tenant_received
  ON webhook_events (tenant_id, received_at DESC)
  WHERE tenant_id IS NOT NULL;

-- Every arrival, including duplicates and rejections: the audit trail
-- behind the admin delivery count. No raw body or secret here either.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  seq BIGSERIAL PRIMARY KEY,
  event_record_id TEXT NOT NULL REFERENCES webhook_events(id),
  outcome TEXT NOT NULL,
  http_status INTEGER NOT NULL CHECK (http_status BETWEEN 100 AND 599),
  reprocessed_by TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_event
  ON webhook_deliveries (event_record_id, seq);

-- Platform admin sees every stuck event; a tenant session sees only
-- its own matched events. Unmatched (tenant NULL) rows are admin-only.
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_events_access ON webhook_events;
CREATE POLICY webhook_events_access ON webhook_events
  USING (current_setting('app.platform_admin', true) = 'true'
         OR tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (current_setting('app.platform_admin', true) = 'true'
         OR tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_deliveries_access ON webhook_deliveries;
CREATE POLICY webhook_deliveries_access ON webhook_deliveries
  USING (current_setting('app.platform_admin', true) = 'true'
         OR EXISTS (SELECT 1 FROM webhook_events e
                    WHERE e.id = event_record_id
                      AND e.tenant_id = current_setting('app.tenant_id', true)))
  WITH CHECK (current_setting('app.platform_admin', true) = 'true');

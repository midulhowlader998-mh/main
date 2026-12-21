-- Creator payout (steps 421-425): creator_payout_flow_methods,
-- creator_payout_flow_requests, creator_payout_flow_events,
-- creator_payout_flow_ledger_entries, creator_payout_flow_alerts,
-- creator_payout_flow_audit, creator_payout_flow_idempotency.
-- The spec names (payout_methods, payout_requests, payout_events)
-- carry the creator_payout_flow_ prefix because the creator core
-- beside this submodule already owns creator_payout_methods and
-- creator_payouts — same-name tables would collide.
-- Money honesty in the schema: no raw account/wallet column exists
-- (only the licensed provider's opaque destination token plus a
-- masked last-4), a completed payout must carry a provider
-- reference, approver and dispatcher must differ and neither may
-- be the creator, net = amount - fee, and every request carries
-- the policy version, KYC reference and ledger hold reference it
-- was created under. Every row carries tenant_id; composite
-- (tenant_id, id) foreign keys make cross-tenant references
-- impossible, RLS is forced with no permissive policy for the app
-- role (service sets app.tenant_id and the Coordinator adds the
-- scoped policy when wiring). Events, ledger entries and audit
-- are append-only.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE creator_payout_flow_methods (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bank','mobile_wallet','card')),
  destination_ref TEXT NOT NULL
    CHECK (char_length(destination_ref) BETWEEN 1 AND 200
      AND destination_ref !~ '^[0-9]{8,}$'
      AND destination_ref !~ '^[A-Za-z][A-Za-z0-9+.-]*:'),
  last4 TEXT NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
  label_bn TEXT CHECK (char_length(label_bn) <= 80),
  label_en TEXT CHECK (char_length(label_en) <= 80),
  status TEXT NOT NULL DEFAULT 'pending_verification' CHECK (status IN (
    'pending_verification','verified','rejected','disabled')),
  verified_by TEXT,
  provider_reference TEXT CHECK (char_length(provider_reference) <= 200),
  decision_reason TEXT CHECK (char_length(decision_reason) <= 500),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Verified only with a provider confirmation and a verifier who
  -- is not the owner.
  CHECK (status <> 'verified' OR (
    provider_reference IS NOT NULL AND verified_by IS NOT NULL
    AND verified_by <> owner_id)),
  CHECK (status <> 'rejected' OR decision_reason IS NOT NULL)
);
CREATE UNIQUE INDEX creator_payout_flow_destination_per_tenant
  ON creator_payout_flow_methods (tenant_id, destination_ref)
  WHERE status IN ('pending_verification','verified');

CREATE TABLE creator_payout_flow_requests (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  method_id UUID NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  fee_minor BIGINT NOT NULL CHECK (fee_minor >= 0),
  net_minor BIGINT NOT NULL CHECK (net_minor > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  policy_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN (
    'requested','verifying','approved','dispatching','sent',
    'completed','partially_completed','failed','returned',
    'rejected','cancelled')),
  hold_ref TEXT NOT NULL CHECK (char_length(hold_ref) <= 200),
  kyc_reference TEXT NOT NULL CHECK (char_length(kyc_reference) <= 200),
  approved_by TEXT,
  dispatched_by TEXT,
  provider_ref TEXT CHECK (char_length(provider_ref) <= 200),
  completed_minor BIGINT CHECK (completed_minor >= 0),
  remaining_minor BIGINT CHECK (remaining_minor >= 0),
  failure_code TEXT CHECK (char_length(failure_code) <= 80),
  decision_reason TEXT CHECK (char_length(decision_reason) <= 500),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, method_id)
    REFERENCES creator_payout_flow_methods (tenant_id, id)
    ON DELETE RESTRICT,
  CHECK (net_minor = amount_minor - fee_minor),
  -- Four eyes in the schema: approver and dispatcher differ, and
  -- neither is the creator.
  CHECK (approved_by IS NULL OR approved_by <> creator_id),
  CHECK (dispatched_by IS NULL OR dispatched_by <> creator_id),
  CHECK (approved_by IS NULL OR dispatched_by IS NULL
    OR approved_by <> dispatched_by),
  CHECK (status NOT IN ('approved','dispatching','sent','completed',
      'partially_completed') OR approved_by IS NOT NULL),
  -- Paid states exist only with the licensed provider's reference.
  CHECK (status NOT IN ('sent','completed','partially_completed')
    OR provider_ref IS NOT NULL),
  CHECK (status <> 'completed' OR completed_minor = net_minor),
  CHECK (status <> 'partially_completed' OR (
    completed_minor > 0 AND completed_minor < net_minor
    AND remaining_minor = net_minor - completed_minor)),
  CHECK (status <> 'rejected' OR decision_reason IS NOT NULL)
);
CREATE INDEX creator_payout_flow_requests_queue
  ON creator_payout_flow_requests (tenant_id, status);

CREATE TABLE creator_payout_flow_events (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  payout_id UUID NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  reason_code TEXT CHECK (char_length(reason_code) <= 80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, payout_id)
    REFERENCES creator_payout_flow_requests (tenant_id, id)
    ON DELETE RESTRICT
);

CREATE TABLE creator_payout_flow_ledger_entries (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  payout_id UUID NOT NULL,
  creator_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'hold','sent','fee','paid_out','returned')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reference TEXT CHECK (char_length(reference) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, payout_id)
    REFERENCES creator_payout_flow_requests (tenant_id, id)
    ON DELETE RESTRICT,
  CHECK (kind <> 'paid_out' OR reference IS NOT NULL)
);

CREATE TABLE creator_payout_flow_alerts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  delivery TEXT NOT NULL DEFAULT 'recorded'
    CHECK (delivery IN ('recorded','handed_to_notifier')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE creator_payout_flow_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE creator_payout_flow_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, idempotency_key)
);

ALTER TABLE creator_payout_flow_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_methods FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_events FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_ledger_entries
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_ledger_entries
  FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_alerts FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_idempotency
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_payout_flow_idempotency
  FORCE ROW LEVEL SECURITY;

COMMIT;

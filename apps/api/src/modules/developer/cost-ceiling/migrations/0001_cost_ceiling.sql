-- Steps 636-640 cost ceiling. NOT applied to any live database.
-- Caps are cumulative integer minor units per tenant/api_key/model and
-- currency; no period reset. A reservation holds the estimated maximum
-- before any provider call; a usage ledger row exists only from a
-- verified provider echo with a provider reference. No invented
-- billing/paid columns. No timestamp columns: seq is the order.
CREATE TABLE cost_cap_proposals (
  tenant_id text NOT NULL,
  proposal_ref text NOT NULL,
  scope_type text NOT NULL CHECK (scope_type IN ('tenant','api_key','model')),
  scope_ref text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  cap_minor bigint NOT NULL CHECK (cap_minor >= 0),
  alert_thresholds jsonb NOT NULL,
  reason text NOT NULL,
  proposer_id text NOT NULL,
  approver_id text,
  based_on_version integer NOT NULL CHECK (based_on_version >= 0),
  status text NOT NULL
    CHECK (status IN ('pending','approved','rejected','withdrawn','applied')),
  idempotency_key text,
  seq bigint NOT NULL,
  PRIMARY KEY (proposal_ref),
  -- four-eyes in the database too: a created/raised cap is never
  -- approved by its proposer ('applied' is a lowering only, enforced
  -- by the service rule that increases stay 'pending' until approved)
  CHECK (status <> 'approved'
    OR (approver_id IS NOT NULL AND approver_id <> proposer_id)),
  CHECK (scope_type <> 'tenant' OR scope_ref = tenant_id)
);
CREATE TABLE cost_caps (
  tenant_id text NOT NULL,
  scope_type text NOT NULL CHECK (scope_type IN ('tenant','api_key','model')),
  scope_ref text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  cap_minor bigint NOT NULL CHECK (cap_minor >= 0),
  alert_thresholds jsonb NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  proposer_id text NOT NULL,
  approver_id text NOT NULL,
  proposal_ref text NOT NULL,
  PRIMARY KEY (tenant_id, currency, scope_type, scope_ref),
  CHECK (scope_type <> 'tenant' OR scope_ref = tenant_id)
);
CREATE TABLE cost_reservations (
  tenant_id text NOT NULL,
  reservation_ref text NOT NULL,
  created_by text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  key_ref text NOT NULL,
  model_ref text NOT NULL,
  estimated_minor bigint NOT NULL CHECK (estimated_minor >= 1),
  state text NOT NULL CHECK (state IN ('reserved','settled','released')),
  actual_minor bigint CHECK (actual_minor >= 0),
  provider_ref text,
  idempotency_key text,
  seq bigint NOT NULL,
  PRIMARY KEY (reservation_ref),
  -- settled only with provider evidence within the reserved maximum;
  -- reserved/released never carry a spend amount
  CHECK ((state = 'settled' AND actual_minor IS NOT NULL
      AND actual_minor <= estimated_minor AND provider_ref IS NOT NULL)
    OR (state IN ('reserved','released') AND actual_minor IS NULL
      AND provider_ref IS NULL))
);
CREATE UNIQUE INDEX cost_reservations_idempotent
  ON cost_reservations (tenant_id, created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE cost_usage_ledger (
  tenant_id text NOT NULL,
  entry_ref text NOT NULL,
  reservation_ref text NOT NULL,
  created_by text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  key_ref text NOT NULL,
  model_ref text NOT NULL,
  estimated_minor bigint NOT NULL CHECK (estimated_minor >= 1),
  actual_minor bigint NOT NULL CHECK (actual_minor >= 0),
  provider_ref text NOT NULL,
  input_units bigint CHECK (input_units >= 0),
  output_units bigint CHECK (output_units >= 0),
  seq bigint NOT NULL,
  PRIMARY KEY (entry_ref),
  UNIQUE (tenant_id, reservation_ref),
  CHECK (actual_minor <= estimated_minor)
);
CREATE TABLE cost_alert_events (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  scope_type text NOT NULL CHECK (scope_type IN ('tenant','api_key','model')),
  scope_ref text NOT NULL,
  threshold integer NOT NULL CHECK (threshold BETWEEN 1 AND 100),
  committed_minor bigint NOT NULL CHECK (committed_minor >= 0),
  cap_minor bigint NOT NULL CHECK (cap_minor >= 0),
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE cost_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_ref text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing; no public rows here.
-- Live reservation must lock the applicable cost_caps rows (or run
-- serializable) so concurrent holds cannot both pass the ceiling.
ALTER TABLE cost_cap_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_cap_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY cost_cap_proposals_tenant ON cost_cap_proposals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cost_caps ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_caps FORCE ROW LEVEL SECURITY;
CREATE POLICY cost_caps_tenant ON cost_caps
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cost_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_reservations FORCE ROW LEVEL SECURITY;
CREATE POLICY cost_reservations_tenant ON cost_reservations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cost_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_usage_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY cost_usage_ledger_tenant ON cost_usage_ledger
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cost_alert_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_alert_events FORCE ROW LEVEL SECURITY;
CREATE POLICY cost_alert_events_tenant ON cost_alert_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE cost_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY cost_audit_tenant ON cost_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

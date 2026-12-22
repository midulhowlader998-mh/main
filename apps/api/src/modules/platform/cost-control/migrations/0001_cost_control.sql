-- Steps 766-770 cost control. NOT applied to any live database.
-- Infrastructure budgets per tenant x category/service x currency,
-- cumulative integer minor units; no period reset. Actual spend comes
-- only from a verified usage-port proof: an unknown evaluation carries
-- no spend (never a fabricated zero/within-budget). Creating/raising a
-- budget is four-eyes; lowering applies immediately. A notification is
-- 'sent' only with a provider reference; unbound delivery is recorded
-- honestly as 'not_sent'. No time columns: seq is the order.
CREATE TABLE infra_cost_budget_proposals (
  tenant_id text NOT NULL,
  proposal_ref text NOT NULL,
  category text NOT NULL CHECK (category IN
    ('compute','storage','database','bandwidth','ai',
     'external_service','messaging')),
  service_ref text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  cap_minor bigint NOT NULL CHECK (cap_minor >= 0),
  alert_thresholds jsonb NOT NULL,
  cap_action text NOT NULL CHECK (cap_action IN
    ('alert_only','throttle_expensive','pause_expensive')),
  channels jsonb NOT NULL,
  reason text NOT NULL,
  proposer_id text NOT NULL,
  approver_id text,
  based_on_version integer NOT NULL CHECK (based_on_version >= 0),
  budget_ref text,
  status text NOT NULL
    CHECK (status IN ('pending','approved','rejected','withdrawn','applied')),
  idempotency_key text,
  seq bigint NOT NULL,
  PRIMARY KEY (proposal_ref),
  -- four-eyes in the database too: a created/raised budget is never
  -- approved by its proposer ('applied' is a lowering/tightening only,
  -- enforced by the service rule that increases stay 'pending')
  CHECK (status <> 'approved'
    OR (approver_id IS NOT NULL AND approver_id <> proposer_id))
);
CREATE TABLE infra_cost_budgets (
  tenant_id text NOT NULL,
  budget_ref text NOT NULL,
  category text NOT NULL CHECK (category IN
    ('compute','storage','database','bandwidth','ai',
     'external_service','messaging')),
  service_ref text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  cap_minor bigint NOT NULL CHECK (cap_minor >= 0),
  alert_thresholds jsonb NOT NULL,
  cap_action text NOT NULL CHECK (cap_action IN
    ('alert_only','throttle_expensive','pause_expensive')),
  channels jsonb NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  proposer_id text NOT NULL,
  approver_id text NOT NULL,
  proposal_ref text NOT NULL,
  last_outcome text NOT NULL
    CHECK (last_outcome IN ('unknown','ok','warning','critical')),
  last_spent_minor bigint CHECK (last_spent_minor >= 0),
  last_provider_ref text,
  last_usage_units bigint CHECK (last_usage_units >= 0),
  PRIMARY KEY (budget_ref),
  UNIQUE (tenant_id, category, service_ref, currency),
  -- unknown spend is null with no provider proof; known spend always
  -- carries the usage-port provider reference
  CHECK ((last_outcome = 'unknown' AND last_spent_minor IS NULL
      AND last_provider_ref IS NULL)
    OR (last_outcome IN ('ok','warning','critical')
      AND last_spent_minor IS NOT NULL AND last_provider_ref IS NOT NULL))
);
CREATE TABLE infra_cost_evaluations (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  budget_ref text NOT NULL,
  outcome text NOT NULL
    CHECK (outcome IN ('unknown','ok','warning','critical')),
  spent_minor bigint CHECK (spent_minor >= 0),
  provider_ref text,
  reason text,
  PRIMARY KEY (tenant_id, seq),
  CHECK ((outcome = 'unknown' AND spent_minor IS NULL
      AND provider_ref IS NULL AND reason IS NOT NULL)
    OR (outcome IN ('ok','warning','critical')
      AND spent_minor IS NOT NULL AND provider_ref IS NOT NULL
      AND reason IS NULL))
);
CREATE TABLE infra_cost_alerts (
  tenant_id text NOT NULL,
  alert_ref text NOT NULL,
  budget_ref text NOT NULL,
  category text NOT NULL CHECK (category IN
    ('compute','storage','database','bandwidth','ai',
     'external_service','messaging')),
  service_ref text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  severity text NOT NULL CHECK (severity IN ('warning','critical')),
  state text NOT NULL
    CHECK (state IN ('firing','acknowledged','resolved')),
  occurrence_count bigint NOT NULL CHECK (occurrence_count >= 1),
  first_spent_minor bigint NOT NULL CHECK (first_spent_minor >= 0),
  last_spent_minor bigint NOT NULL CHECK (last_spent_minor >= 0),
  peak_spent_minor bigint NOT NULL
    CHECK (peak_spent_minor >= last_spent_minor),
  cap_minor bigint NOT NULL CHECK (cap_minor >= 0),
  crossed_threshold integer NOT NULL
    CHECK (crossed_threshold BETWEEN 1 AND 100),
  acked_by text,
  resolution text CHECK (resolution IN ('usage_recovered','manual')),
  seq bigint NOT NULL,
  PRIMARY KEY (alert_ref),
  CHECK ((state = 'resolved') = (resolution IS NOT NULL))
);
-- dedup in the database too: at most one open alert per budget;
-- repeat breaches increment occurrence_count on that row instead.
CREATE UNIQUE INDEX infra_cost_alerts_one_open
  ON infra_cost_alerts (tenant_id, budget_ref)
  WHERE state IN ('firing','acknowledged');
CREATE TABLE infra_cost_notifications (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  alert_ref text NOT NULL,
  channel text NOT NULL
    CHECK (channel IN ('email','sms','push','webhook')),
  event_type text NOT NULL CHECK (event_type IN ('fired','severity_up')),
  severity text NOT NULL CHECK (severity IN ('warning','critical')),
  state text NOT NULL CHECK (state IN ('sent','not_sent','failed')),
  reason text,
  provider_ref text,
  PRIMARY KEY (tenant_id, seq),
  -- sent only with provider evidence; not_sent/failed never carry one
  CHECK ((state = 'sent' AND provider_ref IS NOT NULL AND reason IS NULL)
    OR (state IN ('not_sent','failed') AND provider_ref IS NULL
      AND reason IS NOT NULL))
);
CREATE TABLE infra_cost_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_ref text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing; no public rows here.
-- Live evaluation must lock the infra_cost_budgets row (or run
-- serializable) so concurrent evaluations cannot both open an alert.
ALTER TABLE infra_cost_budget_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE infra_cost_budget_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY infra_cost_budget_proposals_tenant
  ON infra_cost_budget_proposals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE infra_cost_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE infra_cost_budgets FORCE ROW LEVEL SECURITY;
CREATE POLICY infra_cost_budgets_tenant ON infra_cost_budgets
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE infra_cost_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE infra_cost_evaluations FORCE ROW LEVEL SECURITY;
CREATE POLICY infra_cost_evaluations_tenant ON infra_cost_evaluations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE infra_cost_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE infra_cost_alerts FORCE ROW LEVEL SECURITY;
CREATE POLICY infra_cost_alerts_tenant ON infra_cost_alerts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE infra_cost_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE infra_cost_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY infra_cost_notifications_tenant ON infra_cost_notifications
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE infra_cost_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE infra_cost_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY infra_cost_audit_tenant ON infra_cost_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

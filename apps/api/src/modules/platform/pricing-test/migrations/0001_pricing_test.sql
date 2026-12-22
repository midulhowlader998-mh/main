-- Steps 806-810 pricing test. NOT applied to any live database.
-- Money is integer minor units with a currency code, never float.
-- Success is settled payments minus refunds only; clicks/views are
-- events, never success. Audience is adults only. A pending payment
-- is never paid: settled requires a verified provider reference.
-- No date/time columns anywhere; ordering is by seq only.
CREATE TABLE pricing_test_experiments (
  tenant_id text NOT NULL,
  experiment_ref text NOT NULL,
  package_ref text NOT NULL,
  hypothesis_bn text NOT NULL,
  hypothesis_en text NOT NULL,
  currency text NOT NULL CHECK (currency IN
    ('BDT','USD','EUR','GBP','INR','JPY','KWD')),
  audience text NOT NULL CHECK (audience = 'adult_18_plus'),
  success_definition text NOT NULL
    CHECK (success_definition = 'settled_payment_minus_refunds'),
  max_assignments integer NOT NULL
    CHECK (max_assignments BETWEEN 2 AND 100000),
  status text NOT NULL CHECK (status IN
    ('draft','running','decided','withdrawn')),
  version integer NOT NULL CHECK (version >= 1),
  created_by text NOT NULL,
  idempotency_key text,
  withdraw_reason text,
  seq bigint NOT NULL CHECK (seq >= 1),
  PRIMARY KEY (experiment_ref),
  CHECK (status <> 'withdrawn' OR withdraw_reason IS NOT NULL)
);
-- One running experiment per package per tenant (no contamination).
CREATE UNIQUE INDEX pricing_test_one_running_per_package
  ON pricing_test_experiments (tenant_id, package_ref)
  WHERE status = 'running';
CREATE UNIQUE INDEX pricing_test_create_idempotency_once
  ON pricing_test_experiments (tenant_id, created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE pricing_test_variants (
  tenant_id text NOT NULL,
  experiment_ref text NOT NULL
    REFERENCES pricing_test_experiments (experiment_ref),
  variant_key text NOT NULL CHECK (variant_key ~ '^[a-z][a-z0-9_-]{0,31}$'),
  label_bn text NOT NULL,
  label_en text NOT NULL,
  price_minor bigint NOT NULL
    CHECK (price_minor BETWEEN 1 AND 1000000000000),
  weight_bps integer NOT NULL CHECK (weight_bps BETWEEN 500 AND 9500),
  PRIMARY KEY (experiment_ref, variant_key),
  UNIQUE (experiment_ref, price_minor)
);
CREATE TABLE pricing_test_assignments (
  tenant_id text NOT NULL,
  assignment_ref text NOT NULL,
  experiment_ref text NOT NULL
    REFERENCES pricing_test_experiments (experiment_ref),
  subject_id text NOT NULL,
  variant_key text NOT NULL,
  bucket integer NOT NULL CHECK (bucket BETWEEN 0 AND 9999),
  seq bigint NOT NULL CHECK (seq >= 1),
  PRIMARY KEY (assignment_ref),
  -- Same buyer, same experiment: one assignment, one price, always.
  UNIQUE (experiment_ref, subject_id),
  FOREIGN KEY (experiment_ref, variant_key)
    REFERENCES pricing_test_variants (experiment_ref, variant_key)
);
CREATE TABLE pricing_test_events (
  tenant_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  experiment_ref text NOT NULL
    REFERENCES pricing_test_experiments (experiment_ref),
  assignment_ref text NOT NULL
    REFERENCES pricing_test_assignments (assignment_ref),
  subject_id text NOT NULL,
  variant_key text NOT NULL,
  -- Paid/refunded are never client events; they come from the
  -- payment port only.
  kind text NOT NULL CHECK (kind IN
    ('viewed','checkout_started','abandoned')),
  idempotency_key text NOT NULL,
  PRIMARY KEY (tenant_id, seq),
  UNIQUE (experiment_ref, subject_id, idempotency_key)
);
CREATE TABLE pricing_test_payments (
  tenant_id text NOT NULL,
  payment_ref text NOT NULL,
  experiment_ref text NOT NULL
    REFERENCES pricing_test_experiments (experiment_ref),
  assignment_ref text NOT NULL
    REFERENCES pricing_test_assignments (assignment_ref),
  subject_id text NOT NULL,
  variant_key text NOT NULL,
  amount_minor bigint NOT NULL
    CHECK (amount_minor BETWEEN 1 AND 1000000000000),
  currency text NOT NULL CHECK (currency IN
    ('BDT','USD','EUR','GBP','INR','JPY','KWD')),
  status text NOT NULL CHECK (status IN ('pending','settled','failed')),
  pending_reason text CHECK (pending_reason IN
    ('port_unbound','port_failed','port_mismatch')),
  provider_ref text,
  refunded_minor bigint NOT NULL DEFAULT 0
    CHECK (refunded_minor BETWEEN 0 AND amount_minor),
  idempotency_key text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  PRIMARY KEY (payment_ref),
  UNIQUE (assignment_ref, idempotency_key),
  -- Settled only with a verified provider reference and no pending
  -- reason; pending always carries its honest reason and no refund.
  CHECK ((status = 'settled' AND provider_ref IS NOT NULL
      AND pending_reason IS NULL)
    OR (status = 'pending' AND pending_reason IS NOT NULL
      AND refunded_minor = 0)
    OR (status = 'failed' AND pending_reason IS NULL
      AND refunded_minor = 0))
);
CREATE TABLE pricing_test_decisions (
  tenant_id text NOT NULL,
  experiment_ref text NOT NULL
    REFERENCES pricing_test_experiments (experiment_ref),
  outcome text NOT NULL CHECK (outcome IN
    ('adopt_variant','keep_current','inconclusive','stop_no_adoption')),
  chosen_variant_key text,
  rationale_bn text NOT NULL,
  rationale_en text NOT NULL,
  decided_by text NOT NULL,
  evidence_assigned integer NOT NULL CHECK (evidence_assigned >= 0),
  evidence_settled integer NOT NULL CHECK (evidence_settled >= 0),
  evidence_net_payments integer NOT NULL
    CHECK (evidence_net_payments >= 0),
  evidence_net_minor bigint NOT NULL,
  evidence_pending integer NOT NULL CHECK (evidence_pending >= 0),
  seq bigint NOT NULL CHECK (seq >= 1),
  PRIMARY KEY (experiment_ref),
  CHECK ((outcome = 'adopt_variant') = (chosen_variant_key IS NOT NULL)),
  -- Adoption as proven requires net settled evidence.
  CHECK (outcome <> 'adopt_variant'
    OR (evidence_net_payments >= 1 AND evidence_net_minor > 0))
);
CREATE TABLE pricing_test_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_ref text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing; no public rows here.
ALTER TABLE pricing_test_experiments ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_test_experiments FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_test_experiments_tenant
  ON pricing_test_experiments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE pricing_test_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_test_variants FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_test_variants_tenant ON pricing_test_variants
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE pricing_test_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_test_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_test_assignments_tenant
  ON pricing_test_assignments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE pricing_test_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_test_events FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_test_events_tenant ON pricing_test_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE pricing_test_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_test_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_test_payments_tenant ON pricing_test_payments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE pricing_test_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_test_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_test_decisions_tenant ON pricing_test_decisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE pricing_test_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_test_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY pricing_test_audit_tenant ON pricing_test_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

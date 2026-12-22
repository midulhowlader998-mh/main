-- Steps 816-820 load test. Prefixed names avoid collisions with
-- other modules. No real load test has been run: there is no column
-- for a self-declared executed/capacity flag and no date/time column,
-- so a plan cannot carry a backdated or self-certified capacity claim
-- at rest. An executed run requires a runner reference and measured
-- metrics; a not_executed/unknown run must have no metrics at all.
-- A proven capacity requires an approver different from the creator
-- and capacity_still_unknown false. The target is an own-service key,
-- never an address. NOT applied to any live database by this change.
CREATE TABLE load_test_plans (
  tenant_id text NOT NULL,
  plan_key text NOT NULL CHECK (plan_key ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','blocked','capacity_proven',
                      'conditionally_accepted','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  objective_bn text NOT NULL, objective_en text NOT NULL,
  scenario_bn text NOT NULL, scenario_en text NOT NULL,
  success_criteria_bn text NOT NULL, success_criteria_en text NOT NULL,
  subject_version text NOT NULL,
  environment text NOT NULL
    CHECK (environment IN ('staging','production_like','production')),
  workload_model text NOT NULL
    CHECK (workload_model IN ('constant','ramp','spike','soak')),
  target_service text NOT NULL
    CHECK (target_service ~ '^[a-z][a-z0-9-]{2,63}$'),
  planned_concurrency integer NOT NULL
    CHECK (planned_concurrency BETWEEN 1 AND 5000),
  planned_rps integer NOT NULL CHECK (planned_rps BETWEEN 1 AND 20000),
  planned_duration_seconds integer NOT NULL
    CHECK (planned_duration_seconds BETWEEN 10 AND 3600),
  thresholds jsonb NOT NULL CHECK (jsonb_typeof(thresholds) = 'object'),
  own_tenant_only boolean NOT NULL DEFAULT true
    CHECK (own_tenant_only),
  synthetic_data_only boolean NOT NULL DEFAULT true
    CHECK (synthetic_data_only),
  authorization_ref text NOT NULL,
  abort_error_rate_pct numeric NOT NULL
    CHECK (abort_error_rate_pct BETWEEN 0 AND 50),
  created_by text NOT NULL,
  approved_by text,
  conditional_reason text,
  capacity_still_unknown boolean NOT NULL DEFAULT true,
  block_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, plan_key),
  CHECK (environment <> 'production'
         OR (planned_concurrency <= 500 AND planned_rps <= 1000
             AND planned_duration_seconds <= 900)),
  CHECK (status <> 'capacity_proven'
         OR (approved_by IS NOT NULL AND approved_by <> created_by
             AND NOT capacity_still_unknown)),
  CHECK (status <> 'conditionally_accepted'
         OR (conditional_reason IS NOT NULL
             AND capacity_still_unknown))
);
CREATE TABLE load_test_runs (
  tenant_id text NOT NULL,
  plan_key text NOT NULL,
  run_id text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL
    CHECK (status IN ('not_executed','executed','failed',
                      'aborted','unknown')),
  reason text NOT NULL,
  run_ref text,
  metrics jsonb,
  subject_version text NOT NULL,
  environment text NOT NULL
    CHECK (environment IN ('staging','production_like','production')),
  requested_by text NOT NULL,
  verdict text CHECK (verdict IS NULL
    OR verdict IN ('thresholds_met','thresholds_missed')),
  PRIMARY KEY (tenant_id, plan_key, run_id),
  UNIQUE (tenant_id, plan_key, idempotency_key),
  FOREIGN KEY (tenant_id, plan_key)
    REFERENCES load_test_plans (tenant_id, plan_key),
  CHECK (status <> 'executed'
         OR (run_ref IS NOT NULL AND metrics IS NOT NULL
             AND jsonb_typeof(metrics) = 'object'
             AND verdict IS NOT NULL)),
  CHECK (status NOT IN ('not_executed','unknown','failed')
         OR (metrics IS NULL AND verdict IS NULL))
);
CREATE INDEX load_test_runs_plan
  ON load_test_runs (tenant_id, plan_key, status);
CREATE TABLE load_test_checks (
  tenant_id text NOT NULL,
  plan_key text NOT NULL,
  seq bigint NOT NULL,
  checked_by text NOT NULL,
  eligible boolean NOT NULL,
  executed_count integer NOT NULL CHECK (executed_count >= 0),
  unproven_count integer NOT NULL CHECK (unproven_count >= 0),
  capacity text NOT NULL CHECK (capacity IN ('measured','unknown')),
  PRIMARY KEY (tenant_id, plan_key, seq),
  FOREIGN KEY (tenant_id, plan_key)
    REFERENCES load_test_plans (tenant_id, plan_key),
  CHECK (NOT eligible OR capacity = 'measured')
);
CREATE TABLE load_test_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; staff actions additionally require
-- the host to mark the session with a bound load-test staff grant
-- (app.load_test_staff). With no setting present, no row matches.
ALTER TABLE load_test_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE load_test_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE load_test_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE load_test_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE load_test_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE load_test_checks FORCE ROW LEVEL SECURITY;
ALTER TABLE load_test_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE load_test_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY load_test_plans_tenant ON load_test_plans
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY load_test_runs_tenant ON load_test_runs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY load_test_checks_tenant ON load_test_checks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY load_test_audit_staff ON load_test_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.load_test_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.load_test_staff', true) = 'true');

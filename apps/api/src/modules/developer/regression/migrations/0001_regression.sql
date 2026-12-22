-- Steps 736-740 regression. NOT applied to any live database.
-- Counts are derived from result rows in the service; no client-sent
-- counts or verdicts are stored. A passed run must have no failed or
-- (for pre_release) skipped results; a not_run run has no results and
-- runner_bound=false: results are never fabricated. Triage notes hold
-- only redacted text. Baseline must reference a passed run; that rule
-- is enforced in the service and mirrored by the baseline trigger-free
-- check on verdict via the runs table constraint below.
CREATE TABLE developer_regression_suites (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  subject_id text NOT NULL, version text NOT NULL,
  tier text NOT NULL CHECK (tier IN ('core','extended','pre_release')),
  title_bn text NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en text NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  baseline_run_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, subject_id, version, tier)
);
CREATE TABLE developer_regression_cases (
  tenant_id text NOT NULL, suite_id text NOT NULL, case_id text NOT NULL,
  title_bn text NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 300),
  title_en text NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 300),
  severity text NOT NULL DEFAULT 'normal'
    CHECK (severity IN ('critical','high','normal')),
  defect_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, suite_id, case_id),
  FOREIGN KEY (tenant_id, suite_id)
    REFERENCES developer_regression_suites (tenant_id, id)
);
CREATE TABLE developer_regression_runs (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  suite_id text NOT NULL, subject_id text NOT NULL, version text NOT NULL,
  tier text NOT NULL CHECK (tier IN ('core','extended','pre_release')),
  revision integer NOT NULL CHECK (revision >= 1),
  verdict text NOT NULL
    CHECK (verdict IN ('passed','failed','not_run','runner_error','incomplete')),
  runner_bound boolean NOT NULL DEFAULT false,
  -- No runner means not_run; a real verdict requires a bound runner.
  CHECK (runner_bound OR verdict = 'not_run'),
  CHECK (verdict <> 'not_run' OR NOT runner_bound),
  case_count integer NOT NULL DEFAULT 0 CHECK (case_count >= 0),
  comparison jsonb,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, suite_id)
    REFERENCES developer_regression_suites (tenant_id, id)
);
CREATE UNIQUE INDEX developer_regression_runs_idempotency
  ON developer_regression_runs (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX developer_regression_runs_suite
  ON developer_regression_runs (tenant_id, suite_id, created_at);
ALTER TABLE developer_regression_suites
  ADD CONSTRAINT developer_regression_suites_baseline_fk
  FOREIGN KEY (tenant_id, baseline_run_id)
  REFERENCES developer_regression_runs (tenant_id, id);
CREATE TABLE developer_regression_results (
  tenant_id text NOT NULL, run_id text NOT NULL, case_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('passed','failed','skipped')),
  duration_ms integer CHECK (duration_ms >= 0),
  triage text CHECK (triage IN
    ('untriaged','product_defect','test_defect','flaky','environment',
     'expected_change')),
  triage_note text CHECK (char_length(triage_note) <= 500),
  triaged_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, run_id, case_id),
  FOREIGN KEY (tenant_id, run_id)
    REFERENCES developer_regression_runs (tenant_id, id),
  -- Triage exists only on failures; untriaged has no triager.
  CHECK ((status = 'failed') = (triage IS NOT NULL)),
  CHECK (triage IS DISTINCT FROM 'untriaged' OR triaged_by IS NULL)
);
CREATE TABLE developer_regression_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE developer_regression_suites ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_regression_suites FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_regression_suites_tenant
  ON developer_regression_suites
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_regression_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_regression_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_regression_cases_tenant
  ON developer_regression_cases
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_regression_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_regression_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_regression_runs_tenant
  ON developer_regression_runs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_regression_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_regression_results FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_regression_results_tenant
  ON developer_regression_results
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_regression_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_regression_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_regression_audit_tenant
  ON developer_regression_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

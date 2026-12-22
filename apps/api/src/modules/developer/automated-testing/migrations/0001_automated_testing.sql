-- Steps 731-735 automated testing. NOT applied to any live database.
-- Suite registration is declarative only: no command/script/code
-- column exists anywhere. A run is a record; results exist only
-- from a bound runner's echo. Pending runs carry no verdict, no
-- counts and no coverage, so a pass cannot be stored without a
-- completed echo. Coverage columns are filled only from that echo.
CREATE TABLE developer_test_suites (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  title_bn text NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en text NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  description_bn text CHECK (char_length(description_bn) <= 1000),
  description_en text CHECK (char_length(description_en) <= 1000),
  target_type text NOT NULL
    CHECK (target_type IN ('module','app','api','flow','package')),
  target_ref text NOT NULL,
  cases jsonb NOT NULL CHECK (jsonb_typeof(cases) = 'array'
    AND jsonb_array_length(cases) BETWEEN 1 AND 500),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','archived')),
  declaration_hash text NOT NULL CHECK (declaration_hash ~ '^[0-9a-f]{64}$'),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, slug)
);
CREATE UNIQUE INDEX developer_test_suites_idempotency
  ON developer_test_suites (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE developer_test_runs (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  suite_id text NOT NULL, slug text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  declaration_hash text NOT NULL CHECK (declaration_hash ~ '^[0-9a-f]{64}$'),
  case_ids jsonb NOT NULL CHECK (jsonb_typeof(case_ids) = 'array'),
  trigger_kind text NOT NULL DEFAULT 'manual'
    CHECK (trigger_kind IN ('manual','ci','schedule')),
  commit_ref text, environment text,
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  previous_run_id text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','completed','inconclusive')),
  verdict text CHECK (verdict IN ('passed','failed','inconclusive')),
  reason text CHECK (reason IN ('runner_unbound','runner_error',
    'runner_timeout','runner_malformed','results_incomplete',
    'all_skipped')),
  counts jsonb,
  missing_case_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  coverage_covered integer CHECK (coverage_covered >= 0),
  coverage_total integer CHECK (coverage_total > 0),
  runner_bound boolean NOT NULL DEFAULT false,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, suite_id)
    REFERENCES developer_test_suites (tenant_id, id),
  FOREIGN KEY (tenant_id, previous_run_id)
    REFERENCES developer_test_runs (tenant_id, id),
  -- Pending means no runner result: no verdict, counts or coverage.
  CHECK (status <> 'pending'
    OR (verdict IS NULL AND counts IS NULL
      AND coverage_covered IS NULL AND coverage_total IS NULL
      AND reason = 'runner_unbound')),
  -- A pass needs a completed run with real echo counts.
  CHECK (verdict <> 'passed'
    OR (status = 'completed' AND counts IS NOT NULL
      AND COALESCE((counts->>'passed')::integer, 0) >= 1
      AND COALESCE((counts->>'failed')::integer, 0) = 0
      AND COALESCE((counts->>'error')::integer, 0) = 0)),
  CHECK (status <> 'completed' OR verdict IS NOT NULL),
  CHECK ((coverage_covered IS NULL) = (coverage_total IS NULL)),
  CHECK (coverage_covered IS NULL OR coverage_covered <= coverage_total)
);
CREATE UNIQUE INDEX developer_test_runs_idempotency
  ON developer_test_runs (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX developer_test_runs_suite
  ON developer_test_runs (tenant_id, suite_id, created_at);
CREATE TABLE developer_test_results (
  tenant_id text NOT NULL, run_id text NOT NULL, case_id text NOT NULL,
  status text NOT NULL
    CHECK (status IN ('passed','failed','error','skipped')),
  duration_ms integer CHECK (duration_ms >= 0),
  -- Failure messages hold only redacted text; artifact refs are ids.
  message text CHECK (char_length(message) <= 500),
  artifact_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, run_id, case_id),
  FOREIGN KEY (tenant_id, run_id)
    REFERENCES developer_test_runs (tenant_id, id)
);
CREATE TABLE developer_test_quarantines (
  tenant_id text NOT NULL, id text NOT NULL, suite_id text NOT NULL,
  case_id text NOT NULL, actor_id text NOT NULL,
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','released')),
  released_by text,
  counts_at_quarantine jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, suite_id)
    REFERENCES developer_test_suites (tenant_id, id),
  CHECK ((status = 'active') = (released_by IS NULL))
);
CREATE UNIQUE INDEX developer_test_quarantines_one_active
  ON developer_test_quarantines (tenant_id, suite_id, case_id)
  WHERE status = 'active';
CREATE TABLE developer_test_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE developer_test_suites ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_test_suites FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_test_suites_tenant
  ON developer_test_suites
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_test_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_test_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_test_runs_tenant
  ON developer_test_runs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_test_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_test_results FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_test_results_tenant
  ON developer_test_results
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_test_quarantines ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_test_quarantines FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_test_quarantines_tenant
  ON developer_test_quarantines
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_test_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_test_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_test_audit_tenant
  ON developer_test_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

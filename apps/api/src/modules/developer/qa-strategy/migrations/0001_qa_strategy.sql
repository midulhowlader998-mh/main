-- Steps 726-730 QA strategy. NOT applied to any live database.
-- Declarative only: a case starts not_executed and can only carry a
-- passed/failed/blocked status with an evidence hash from the
-- execution port. Evidence content has no column anywhere; only a
-- reference and hash are stored. Real user data and the production
-- environment are forbidden by check. Sign-off is four-eyes:
-- signer differs from creator and approver.
CREATE TABLE developer_qa_plans (
  tenant_id text NOT NULL, slug text NOT NULL,
  creator_id text NOT NULL,
  title_bn text NOT NULL, title_en text NOT NULL,
  module_slug text NOT NULL,
  risk_level text NOT NULL
    CHECK (risk_level IN ('critical','high','medium','low')),
  flows text[] NOT NULL CHECK (cardinality(flows) BETWEEN 1 AND 50),
  environments text[] NOT NULL
    CHECK (cardinality(environments) >= 1
      AND environments <@ ARRAY['local','ci','staging']),
  data_policy text NOT NULL DEFAULT 'synthetic_only'
    CHECK (data_policy = 'synthetic_only'),
  entry_criteria jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL DEFAULT 'draft'
    CHECK (state IN ('draft','submitted','approved','rejected',
      'signed_off','archived')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  reviewer_id text, review_decision text
    CHECK (review_decision IN ('approved','rejected')),
  review_reason text CHECK (char_length(review_reason) <= 500),
  signed_off_by text,
  signoff_note text CHECK (char_length(signoff_note) <= 500),
  archive_reason text CHECK (char_length(archive_reason) <= 500),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, slug),
  CHECK (reviewer_id IS NULL OR reviewer_id <> creator_id),
  CHECK (state <> 'signed_off' OR (signed_off_by IS NOT NULL
    AND signed_off_by <> creator_id
    AND signed_off_by <> reviewer_id)),
  CHECK (state NOT IN ('approved','signed_off')
    OR review_decision = 'approved')
);
CREATE UNIQUE INDEX developer_qa_plans_idempotency
  ON developer_qa_plans (tenant_id, creator_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE developer_qa_cases (
  tenant_id text NOT NULL, plan_slug text NOT NULL,
  case_key text NOT NULL, creator_id text NOT NULL,
  title_bn text NOT NULL, title_en text NOT NULL,
  flow text NOT NULL,
  kind text NOT NULL
    CHECK (kind IN ('happy','failure','edge','role')),
  level text NOT NULL
    CHECK (level IN ('unit','integration','api','e2e','manual')),
  locales text[] NOT NULL
    CHECK (cardinality(locales) >= 1
      AND locales <@ ARRAY['bn','en']),
  viewports text[] NOT NULL
    CHECK (cardinality(viewports) >= 1
      AND viewports <@ ARRAY['mobile','desktop']),
  roles_tested text[] NOT NULL
    CHECK (cardinality(roles_tested) BETWEEN 1 AND 12),
  expected_bn text NOT NULL, expected_en text NOT NULL,
  mandatory boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'not_executed'
    CHECK (status IN ('not_executed','passed','failed','blocked')),
  last_executor_id text, last_evidence_ref text,
  last_evidence_hash text
    CHECK (last_evidence_hash ~ '^[0-9a-f]{64}$'),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, plan_slug, case_key),
  FOREIGN KEY (tenant_id, plan_slug)
    REFERENCES developer_qa_plans (tenant_id, slug),
  -- No pass (or any result) without verified evidence.
  CHECK ((status = 'not_executed')
    = (last_evidence_hash IS NULL))
);
CREATE UNIQUE INDEX developer_qa_cases_idempotency
  ON developer_qa_cases (tenant_id, creator_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE developer_qa_results (
  tenant_id text NOT NULL, plan_slug text NOT NULL,
  case_key text NOT NULL, executor_id text NOT NULL,
  result text NOT NULL CHECK (result IN ('passed','failed','blocked')),
  evidence_ref text NOT NULL CHECK (char_length(evidence_ref) <= 200),
  evidence_hash text NOT NULL CHECK (evidence_hash ~ '^[0-9a-f]{64}$'),
  note text CHECK (char_length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, plan_slug, case_key)
    REFERENCES developer_qa_cases (tenant_id, plan_slug, case_key)
);
CREATE TABLE developer_qa_defects (
  tenant_id text NOT NULL, id text NOT NULL,
  plan_slug text NOT NULL, case_key text,
  severity text NOT NULL
    CHECK (severity IN ('critical','high','medium','low','info')),
  title_bn text NOT NULL, title_en text NOT NULL,
  note text CHECK (char_length(note) <= 500),
  state text NOT NULL DEFAULT 'open'
    CHECK (state IN ('open','fixed','verified','reopened','waived')),
  creator_id text NOT NULL, auto boolean NOT NULL DEFAULT false,
  fixed_by text, verified_by text, waived_by text,
  decision_note text CHECK (char_length(decision_note) <= 500),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, plan_slug)
    REFERENCES developer_qa_plans (tenant_id, slug),
  -- Critical/high defects can never be waived.
  CHECK (state <> 'waived' OR severity NOT IN ('critical','high')),
  CHECK (state <> 'waived' OR (waived_by IS NOT NULL
    AND waived_by <> creator_id)),
  -- Whoever fixed a defect cannot verify it.
  CHECK (verified_by IS NULL OR verified_by <> fixed_by)
);
CREATE UNIQUE INDEX developer_qa_defects_idempotency
  ON developer_qa_defects (tenant_id, creator_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX developer_qa_defects_plan
  ON developer_qa_defects (tenant_id, plan_slug, severity, state);
CREATE TABLE developer_qa_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE developer_qa_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_qa_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_qa_plans_tenant ON developer_qa_plans
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_qa_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_qa_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_qa_cases_tenant ON developer_qa_cases
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_qa_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_qa_results FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_qa_results_tenant ON developer_qa_results
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_qa_defects ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_qa_defects FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_qa_defects_tenant ON developer_qa_defects
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_qa_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_qa_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_qa_audit_tenant ON developer_qa_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

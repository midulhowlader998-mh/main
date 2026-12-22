-- Steps 596-600 revenue share. NOT applied to any live database.
-- Formula: net = gross - payment_cost - tax (integer minor units);
-- platform share is floored, the developer receives the rounding
-- remainder, so developer + platform always equals net exactly.
-- Earnings rows exist only from a verified sale port; a payout is
-- paid only with a provider reference. No invented money columns.
CREATE TABLE revenue_share_rules (
  tenant_id text NOT NULL,
  proposal_ref text NOT NULL,
  proposer_id text NOT NULL,
  approver_id text,
  status text NOT NULL
    CHECK (status IN ('pending','approved','rejected','withdrawn')),
  version integer CHECK (version >= 1),
  developer_bps integer NOT NULL CHECK (developer_bps BETWEEN 0 AND 10000),
  platform_bps integer NOT NULL CHECK (platform_bps BETWEEN 0 AND 10000),
  payout_threshold_minor bigint NOT NULL CHECK (payout_threshold_minor >= 0),
  based_on_version integer NOT NULL CHECK (based_on_version >= 0),
  reason text NOT NULL,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (proposal_ref),
  UNIQUE (tenant_id, version),
  CHECK (developer_bps + platform_bps = 10000),
  -- four-eyes in the database too: proposer never approves own rule
  CHECK (status <> 'approved'
    OR (approver_id IS NOT NULL AND approver_id <> proposer_id
        AND version IS NOT NULL)),
  CHECK (status = 'approved' OR version IS NULL)
);
CREATE TABLE revenue_ledger_entries (
  tenant_id text NOT NULL,
  entry_ref text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sale','refund_clawback')),
  status text NOT NULL CHECK (status IN ('pending','settled')),
  sale_ref text NOT NULL,
  refund_ref text,
  product_slug text CHECK (product_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  developer_actor_id text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_minor bigint NOT NULL,
  payment_cost_minor bigint NOT NULL,
  tax_minor bigint NOT NULL,
  net_minor bigint NOT NULL,
  developer_share_minor bigint NOT NULL,
  platform_share_minor bigint NOT NULL,
  developer_bps integer NOT NULL CHECK (developer_bps BETWEEN 0 AND 10000),
  platform_bps integer NOT NULL CHECK (platform_bps BETWEEN 0 AND 10000),
  rule_version integer NOT NULL CHECK (rule_version >= 1),
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_ref),
  CHECK (developer_bps + platform_bps = 10000),
  CHECK (net_minor = gross_minor - payment_cost_minor - tax_minor),
  CHECK (developer_share_minor + platform_share_minor = net_minor),
  CHECK ((kind = 'sale' AND status = 'settled' AND refund_ref IS NULL
      AND gross_minor >= 1 AND payment_cost_minor >= 0 AND tax_minor >= 0
      AND net_minor >= 0 AND developer_share_minor >= 0
      AND platform_share_minor >= 0)
    OR (kind = 'refund_clawback' AND refund_ref IS NOT NULL
      AND gross_minor <= -1 AND payment_cost_minor <= 0 AND tax_minor <= 0
      AND net_minor <= 0 AND developer_share_minor <= 0
      AND platform_share_minor <= 0))
);
CREATE UNIQUE INDEX revenue_ledger_sale_once
  ON revenue_ledger_entries (tenant_id, sale_ref) WHERE kind = 'sale';
CREATE UNIQUE INDEX revenue_ledger_refund_once
  ON revenue_ledger_entries (tenant_id, refund_ref)
  WHERE kind = 'refund_clawback';
CREATE TABLE revenue_statements (
  tenant_id text NOT NULL,
  statement_ref text NOT NULL,
  developer_actor_id text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  totals jsonb NOT NULL,
  entry_seq_max bigint NOT NULL CHECK (entry_seq_max >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (statement_ref)
);
CREATE TABLE revenue_payouts (
  tenant_id text NOT NULL,
  payout_ref text NOT NULL,
  developer_actor_id text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 1),
  status text NOT NULL CHECK (status IN ('pending','paid')),
  paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  provider_ref text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (payout_ref),
  -- never paid without provider evidence; pending pays exactly zero
  CHECK ((status = 'pending' AND paid_minor = 0 AND provider_ref IS NULL)
    OR (status = 'paid' AND paid_minor = amount_minor
        AND provider_ref IS NOT NULL))
);
CREATE TABLE revenue_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_ref text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing; no public rows here.
ALTER TABLE revenue_share_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE revenue_share_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY revenue_share_rules_tenant ON revenue_share_rules
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE revenue_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE revenue_ledger_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY revenue_ledger_entries_tenant ON revenue_ledger_entries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE revenue_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE revenue_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY revenue_statements_tenant ON revenue_statements
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE revenue_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE revenue_payouts FORCE ROW LEVEL SECURITY;
CREATE POLICY revenue_payouts_tenant ON revenue_payouts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE revenue_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE revenue_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY revenue_audit_tenant ON revenue_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- Steps 666-670 developer analytics. NOT applied to any live database
-- by this change. Every figure is counted from ledger event rows;
-- no total, average, percentage or growth column exists anywhere.
-- Subject references are stored only as hashes; no personal field
-- (name, email, phone, ip) has a column.
CREATE TABLE developer_analytics_events (
  tenant_id text NOT NULL,
  event_ref text NOT NULL,
  developer_actor_id text NOT NULL,
  app_slug text NOT NULL
    CHECK (app_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      AND char_length(app_slug) BETWEEN 3 AND 64),
  source text NOT NULL CHECK (source IN ('usage','install','revenue')),
  metric text NOT NULL CHECK (
    (source = 'usage'
      AND metric IN ('api_calls','webhook_deliveries','app_opens'))
    OR (source = 'install' AND metric IN ('installs','uninstalls'))
    OR (source = 'revenue' AND metric IN ('sales','refunds'))),
  occurred_on date NOT NULL,
  subject_hash text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  dimension_name text
    CHECK (dimension_name ~ '^[a-z0-9]+([-_][a-z0-9]+)*$'),
  dimension_value text
    CHECK (dimension_value ~ '^[a-z0-9]+([-_][a-z0-9]+)*$'),
  amount_minor bigint CHECK (amount_minor BETWEEN 1 AND 1000000000000),
  currency text CHECK (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event_ref),
  CHECK ((dimension_name IS NULL) = (dimension_value IS NULL)),
  CHECK ((source = 'revenue' AND amount_minor IS NOT NULL
      AND currency IS NOT NULL)
    OR (source <> 'revenue' AND amount_minor IS NULL
      AND currency IS NULL))
);
CREATE INDEX developer_analytics_events_owner_idx
  ON developer_analytics_events
  (tenant_id, developer_actor_id, source, occurred_on);
CREATE TABLE developer_analytics_syncs (
  tenant_id text NOT NULL,
  developer_actor_id text NOT NULL,
  source text NOT NULL CHECK (source IN ('usage','install','revenue')),
  range_from date NOT NULL,
  range_to date NOT NULL CHECK (range_to >= range_from),
  accepted integer NOT NULL CHECK (accepted >= 0),
  duplicates integer NOT NULL CHECK (duplicates >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE developer_analytics_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: an unset tenant matches nothing. Analytics rows
-- are never public; there is no cross-tenant read policy.
ALTER TABLE developer_analytics_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_analytics_events FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_analytics_events_tenant
  ON developer_analytics_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_analytics_syncs ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_analytics_syncs FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_analytics_syncs_tenant
  ON developer_analytics_syncs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_analytics_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_analytics_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_analytics_audit_tenant
  ON developer_analytics_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

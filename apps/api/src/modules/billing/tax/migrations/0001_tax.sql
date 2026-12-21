-- Tax calculation (steps 131-135). Owner: billing/tax only.
-- Spec logical tables tax_rules / tax_calculations / invoice_lines,
-- physically prefixed to avoid colliding with billing_invoice_lines.
-- Honesty in SQL too: every rule carries a documented source, versions are
-- unique per scope+effective date, rules/calculations/lines are immutable
-- (a change is a new version; old breakdowns never move), line sums equal
-- totals, calculations are tenant-isolated with FORCE RLS.
BEGIN;
CREATE TABLE billing_tax_rules (
  id             text PRIMARY KEY,
  scope          text NOT NULL,
  service_type   text NOT NULL,
  country        text NOT NULL CHECK (country = '*' OR country ~ '^[A-Z]{2}$'),
  region         text CHECK (region IS NULL OR region ~ '^[A-Z0-9-]{1,12}$'),
  rate_bps       integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  tax_inclusive  boolean NOT NULL DEFAULT false,
  currency       char(3) CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  source_ref     text NOT NULL CHECK (length(btrim(source_ref)) > 0),
  retired        boolean NOT NULL DEFAULT false,
  version        integer NOT NULL CHECK (version >= 1),
  effective_from timestamptz NOT NULL,
  effective_to   timestamptz,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (region IS NULL OR country <> '*'),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  UNIQUE (scope, effective_from),
  UNIQUE (scope, version)
);
CREATE INDEX billing_tax_rules_match
  ON billing_tax_rules (service_type, country, region, effective_from DESC);

CREATE TABLE billing_tax_calculations (
  id          text PRIMARY KEY,
  tenant_id   text NOT NULL,
  invoice_id  text NOT NULL,
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  country     char(2) NOT NULL,
  region      text,
  net_minor   bigint NOT NULL,
  tax_minor   bigint NOT NULL,
  total_minor bigint NOT NULL,
  rounding_rule text NOT NULL,
  as_of       timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (net_minor + tax_minor = total_minor),
  UNIQUE (tenant_id, invoice_id)
);
CREATE INDEX billing_tax_calculations_tenant
  ON billing_tax_calculations (tenant_id, created_at DESC);

CREATE TABLE billing_tax_invoice_lines (
  id                  text PRIMARY KEY,
  tenant_id           text NOT NULL,
  calculation_id      text NOT NULL REFERENCES billing_tax_calculations(id),
  invoice_id          text NOT NULL,
  line_ref            text NOT NULL,
  service_type        text NOT NULL,
  taxable_amount_minor bigint NOT NULL,
  net_minor           bigint NOT NULL,
  tax_minor           bigint NOT NULL,
  total_minor         bigint NOT NULL,
  rule_id             text NOT NULL REFERENCES billing_tax_rules(id),
  rule_version        integer NOT NULL CHECK (rule_version >= 1),
  rate_bps            integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  tax_inclusive       boolean NOT NULL DEFAULT false,
  source_ref          text NOT NULL,
  CHECK (net_minor + tax_minor = total_minor),
  UNIQUE (calculation_id, line_ref)
);
CREATE INDEX billing_tax_invoice_lines_invoice
  ON billing_tax_invoice_lines (tenant_id, invoice_id);

-- Immutable by construction: rule edits and breakdown rewrites are refused;
-- corrections are new rule versions / new invoices, never edits.
CREATE OR REPLACE FUNCTION billing_tax_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'tax records are immutable; create a new version';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER billing_tax_rules_no_update
  BEFORE UPDATE OR DELETE ON billing_tax_rules
  FOR EACH ROW EXECUTE FUNCTION billing_tax_immutable();
CREATE TRIGGER billing_tax_calculations_no_update
  BEFORE UPDATE OR DELETE ON billing_tax_calculations
  FOR EACH ROW EXECUTE FUNCTION billing_tax_immutable();
CREATE TRIGGER billing_tax_lines_no_update
  BEFORE UPDATE OR DELETE ON billing_tax_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION billing_tax_immutable();

-- Rules are platform-global (admin-written, no tenant data); calculations
-- and lines are tenant data under FORCE RLS.
ALTER TABLE billing_tax_calculations  ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_tax_calculations  FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_tax_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_tax_invoice_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_tax_tenant_isolation ON billing_tax_calculations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_tax_tenant_isolation ON billing_tax_invoice_lines
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
COMMIT;

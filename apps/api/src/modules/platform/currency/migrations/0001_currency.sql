-- Steps 776-780 currency. NOT applied to any live database.
-- Money is integer minor units with a currency code, never float.
-- The currency registry (code, exponent, symbol, names) is fixed in
-- code; tenants only choose enabled currencies and the default.
-- Exchange rates come only from a bound rate port as a rational
-- (numerator/denominator) with a source reference. An unknown rate
-- row carries no rate and no converted amount: never a fake rate.
-- No date/time columns anywhere; ordering is by seq only.
CREATE TABLE currency_tenant_settings (
  tenant_id text NOT NULL,
  enabled_currencies text[] NOT NULL
    CHECK (cardinality(enabled_currencies) BETWEEN 1 AND 21),
  default_currency text NOT NULL CHECK (default_currency ~ '^[A-Z]{3}$'),
  version integer NOT NULL CHECK (version >= 1),
  reason text NOT NULL,
  updated_by text NOT NULL,
  PRIMARY KEY (tenant_id),
  CHECK (default_currency = ANY (enabled_currencies))
);
CREATE TABLE currency_conversion_quotes (
  tenant_id text NOT NULL,
  quote_ref text NOT NULL,
  actor_id text NOT NULL,
  from_currency text NOT NULL CHECK (from_currency ~ '^[A-Z]{3}$'),
  to_currency text NOT NULL CHECK (to_currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL,
  rounding text NOT NULL CHECK (rounding IN
    ('half_up','half_even','floor','ceil','truncate')),
  known boolean NOT NULL,
  rate_numerator bigint CHECK (rate_numerator >= 1),
  rate_denominator bigint CHECK (rate_denominator >= 1),
  source_ref text,
  unknown_reason text CHECK (unknown_reason IN
    ('port_unbound','port_failed','rate_unknown')),
  converted_minor bigint,
  remainder_numerator bigint,
  remainder_denominator bigint CHECK (remainder_denominator >= 1),
  rounding_applied boolean,
  idempotency_key text,
  seq bigint NOT NULL CHECK (seq >= 1),
  PRIMARY KEY (quote_ref),
  -- known quote: real rate, source and converted amount together;
  -- unknown quote: none of them, only the honest reason.
  CHECK ((known AND rate_numerator IS NOT NULL
      AND rate_denominator IS NOT NULL AND source_ref IS NOT NULL
      AND converted_minor IS NOT NULL AND unknown_reason IS NULL
      AND remainder_numerator IS NOT NULL
      AND remainder_denominator IS NOT NULL
      AND rounding_applied IS NOT NULL)
    OR (NOT known AND rate_numerator IS NULL
      AND rate_denominator IS NULL AND source_ref IS NULL
      AND converted_minor IS NULL AND unknown_reason IS NOT NULL
      AND remainder_numerator IS NULL
      AND remainder_denominator IS NULL
      AND rounding_applied IS NULL)),
  -- identity conversion is exactly 1/1, never an invented rate
  CHECK (from_currency <> to_currency OR NOT known
    OR (rate_numerator = 1 AND rate_denominator = 1
      AND source_ref = 'identity'))
);
CREATE UNIQUE INDEX currency_quote_idempotency_once
  ON currency_conversion_quotes (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE currency_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_ref text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing; no public rows here.
ALTER TABLE currency_tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE currency_tenant_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY currency_tenant_settings_tenant
  ON currency_tenant_settings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE currency_conversion_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE currency_conversion_quotes FORCE ROW LEVEL SECURITY;
CREATE POLICY currency_conversion_quotes_tenant
  ON currency_conversion_quotes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE currency_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE currency_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY currency_audit_tenant ON currency_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

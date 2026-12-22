-- Steps 781-785 country payments. NOT applied to any live database.
-- Declarative per-country method availability: method type, provider
-- and licence references (opaque ids, never secrets), currency,
-- integer minor limits, tax bps, invoice/refund flags, KYC level,
-- minimum/majority age and minor restrictions. Enabling requires a
-- verified licence in the service layer; availability re-checks
-- licence, KYC, age/guardian consent and the provider port on every
-- evaluation. An attempt is paid only in state 'confirmed', which
-- requires provider evidence; unbound provider attempts stay
-- 'unavailable' with paid=false. No time columns: seq is the order.
CREATE TABLE country_payment_configs (
  tenant_id text NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  method_key text NOT NULL CHECK (method_key ~ '^[a-z][a-z0-9-]{1,63}$'),
  name text NOT NULL,
  method_type text NOT NULL CHECK (method_type IN
    ('card','mobile_money','bank_transfer','wallet','cash_voucher')),
  provider_ref text NOT NULL,
  licence_ref text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  min_amount_minor bigint NOT NULL CHECK (min_amount_minor >= 1),
  max_amount_minor bigint NOT NULL CHECK (max_amount_minor >= 1),
  tax_bps integer NOT NULL CHECK (tax_bps BETWEEN 0 AND 10000),
  invoice_required boolean NOT NULL,
  refund_supported boolean NOT NULL,
  kyc_level_required text NOT NULL
    CHECK (kyc_level_required IN ('none','basic','full')),
  min_age integer NOT NULL CHECK (min_age BETWEEN 0 AND 25),
  majority_age integer NOT NULL CHECK (majority_age BETWEEN 16 AND 21),
  minor_allowed boolean NOT NULL,
  minor_max_amount_minor bigint,
  guardian_consent_required_for_minor boolean NOT NULL,
  enabled boolean NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  PRIMARY KEY (tenant_id, country_code, method_key),
  CHECK (max_amount_minor >= min_amount_minor),
  -- minor cap exists exactly when minors are allowed, inside limits
  CHECK ((minor_allowed AND minor_max_amount_minor IS NOT NULL
      AND minor_max_amount_minor >= min_amount_minor
      AND minor_max_amount_minor <= max_amount_minor
      AND min_age < majority_age)
    OR (NOT minor_allowed AND minor_max_amount_minor IS NULL))
);
CREATE TABLE country_payment_attempts (
  tenant_id text NOT NULL,
  attempt_ref text NOT NULL,
  payer_id text NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  method_key text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 1),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  state text NOT NULL CHECK (state IN
    ('unavailable','initiated_pending','provider_failed',
     'pending_verification','confirmed')),
  paid boolean NOT NULL,
  reasons jsonb NOT NULL,
  provider_charge_ref text,
  seq bigint NOT NULL,
  PRIMARY KEY (attempt_ref),
  -- paid only when provider-confirmed, with provider evidence;
  -- unavailable never carries a provider charge or a paid flag
  CHECK (paid = (state = 'confirmed')),
  CHECK (state <> 'confirmed' OR provider_charge_ref IS NOT NULL),
  CHECK (state <> 'unavailable' OR provider_charge_ref IS NULL)
);
CREATE TABLE country_payment_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_ref text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing; no public rows here.
-- Live initiation must lock the config row (or run serializable) and
-- enforce the idempotency key uniquely per tenant actor so concurrent
-- initiations cannot double-charge.
ALTER TABLE country_payment_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE country_payment_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY country_payment_configs_tenant ON country_payment_configs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE country_payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE country_payment_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY country_payment_attempts_tenant ON country_payment_attempts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE country_payment_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE country_payment_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY country_payment_audit_tenant ON country_payment_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

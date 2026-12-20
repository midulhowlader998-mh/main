-- Fees: fee plans, invoices, collections. PostgreSQL.
-- Mirrors service.js. Honest-paid invariants enforced in the DB:
--  * money is integer minor units only (no float columns);
--  * a settled MANUAL collection must carry a verifier different from
--    its recorder (four-eyes) plus verified_at and a receipt number;
--  * a settled GATEWAY collection must carry gateway_ref + verified_at;
--  * settled + pending collections can never exceed the payable amount
--    (trigger), so an invoice cannot be over-collected even by a buggy
--    or malicious writer;
--  * invoice status is derived by the app from collections/waivers;
--    'paid' rows must have zero outstanding per the check trigger below
--    is app-verified on write (see fees_invoice_paid_guard).
-- Tenant isolation: composite (tenant_id, id) FKs + forced RLS.
BEGIN;

CREATE TABLE fees_plans (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  items JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 50),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 1),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE fees_invoices (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  payer_account_id TEXT NOT NULL,
  fee_plan_id TEXT,
  period_label TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  items JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) >= 1),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 1),
  waiver_minor BIGINT NOT NULL DEFAULT 0 CHECK (waiver_minor >= 0 AND waiver_minor <= total_minor),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','issued','partially_paid','paid','void','waived')),
  invoice_number TEXT,
  due_date DATE NOT NULL,
  issued_at TIMESTAMPTZ,
  void_reason TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, fee_plan_id) REFERENCES fees_plans (tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, invoice_number),
  CHECK (status = 'draft' OR invoice_number IS NOT NULL),
  CHECK (status <> 'void' OR void_reason IS NOT NULL),
  -- 'waived' means waiver covered everything and no money settled;
  -- the settled=0 half is enforced by fees_invoice_paid_guard.
  CHECK (status <> 'waived' OR waiver_minor = total_minor)
);
CREATE INDEX fees_invoices_payer_idx ON fees_invoices (tenant_id, payer_account_id, status);
CREATE INDEX fees_invoices_period_idx ON fees_invoices (tenant_id, fee_plan_id, period_label);
-- One live invoice per payer+plan+period (bulk generation dedupe).
CREATE UNIQUE INDEX fees_invoices_live_unique
  ON fees_invoices (tenant_id, payer_account_id, fee_plan_id, period_label)
  WHERE status <> 'void' AND fee_plan_id IS NOT NULL;

CREATE TABLE fees_collections (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  method TEXT NOT NULL CHECK (method IN ('cash','bank_transfer','mobile_banking_manual','gateway')),
  reference TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_verification' CHECK (status IN
    ('pending_verification','settled','rejected','failed','quarantined','reversed')),
  recorded_by TEXT NOT NULL,
  verified_by TEXT,
  verified_at TIMESTAMPTZ,
  receipt_number TEXT,
  gateway_ref TEXT,
  mismatch JSONB,
  last_error TEXT,
  reject_reason TEXT,
  reversal JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES fees_invoices (tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, receipt_number),
  -- Settled manual money: four-eyes proof is mandatory.
  CHECK (status <> 'settled' OR method = 'gateway'
         OR (verified_by IS NOT NULL AND verified_by <> recorded_by
             AND verified_at IS NOT NULL AND receipt_number IS NOT NULL)),
  -- Settled gateway money: gateway proof is mandatory.
  CHECK (status <> 'settled' OR method <> 'gateway'
         OR (gateway_ref IS NOT NULL AND verified_at IS NOT NULL AND receipt_number IS NOT NULL)),
  CHECK (status <> 'reversed' OR reversal IS NOT NULL),
  CHECK (status NOT IN ('rejected','failed') OR reject_reason IS NOT NULL)
);
CREATE INDEX fees_collections_invoice_idx ON fees_collections (tenant_id, invoice_id, status);

-- Over-collection guard: settled + pending + quarantined <= payable.
CREATE FUNCTION fees_collection_cap() RETURNS trigger AS $$
DECLARE
  payable BIGINT;
  committed BIGINT;
BEGIN
  SELECT total_minor - waiver_minor INTO payable
    FROM fees_invoices WHERE tenant_id = NEW.tenant_id AND id = NEW.invoice_id
    FOR UPDATE;
  IF payable IS NULL THEN RAISE EXCEPTION 'invoice not found'; END IF;
  SELECT COALESCE(SUM(amount_minor), 0) INTO committed
    FROM fees_collections
    WHERE tenant_id = NEW.tenant_id AND invoice_id = NEW.invoice_id
      AND status IN ('settled','pending_verification','quarantined')
      AND id <> NEW.id;
  IF NEW.status IN ('settled','pending_verification','quarantined')
     AND committed + NEW.amount_minor > payable THEN
    RAISE EXCEPTION 'collection exceeds payable amount';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER fees_collections_cap
  BEFORE INSERT OR UPDATE OF amount_minor, status ON fees_collections
  FOR EACH ROW EXECUTE FUNCTION fees_collection_cap();

-- Paid/waived guard: status may claim paid only when settled money
-- exactly covers payable; waived only when nothing settled.
CREATE FUNCTION fees_invoice_paid_guard() RETURNS trigger AS $$
DECLARE
  settled BIGINT;
BEGIN
  IF NEW.status IN ('paid','waived') THEN
    SELECT COALESCE(SUM(amount_minor), 0) INTO settled
      FROM fees_collections
      WHERE tenant_id = NEW.tenant_id AND invoice_id = NEW.id AND status = 'settled';
    IF NEW.status = 'paid' AND settled <> NEW.total_minor - NEW.waiver_minor THEN
      RAISE EXCEPTION 'invoice cannot be paid: settled % <> payable %',
        settled, NEW.total_minor - NEW.waiver_minor;
    END IF;
    IF NEW.status = 'waived' AND settled <> 0 THEN
      RAISE EXCEPTION 'invoice cannot be waived: money already settled';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER fees_invoices_paid_guard
  BEFORE INSERT OR UPDATE OF status, total_minor, waiver_minor ON fees_invoices
  FOR EACH ROW EXECUTE FUNCTION fees_invoice_paid_guard();

CREATE TABLE fees_idempotency_keys (
  tenant_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, operation, idempotency_key)
);

CREATE TABLE fees_audit_log (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL,
  actor_id TEXT,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX fees_audit_tenant_idx ON fees_audit_log (tenant_id, at);

-- Row-level security (defense in depth; app also scopes every query).
ALTER TABLE fees_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE fees_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE fees_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE fees_invoices FORCE ROW LEVEL SECURITY;
ALTER TABLE fees_collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE fees_collections FORCE ROW LEVEL SECURITY;
ALTER TABLE fees_idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE fees_idempotency_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE fees_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE fees_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY fees_plans_tenant ON fees_plans
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY fees_invoices_tenant ON fees_invoices
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY fees_collections_tenant ON fees_collections
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY fees_idempotency_tenant ON fees_idempotency_keys
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY fees_audit_tenant ON fees_audit_log
  USING (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

-- Invoices (steps 106-110). Owner: billing/invoices only.
-- Spec logical tables invoices / invoice_lines / invoice_events /
-- ledger_entries, physically prefixed to avoid colliding with the existing
-- billing_invoices and wallet_ledger_entries. Honesty in SQL too: totals
-- must equal line sums (service + checks), paid requires a gateway ref,
-- void requires a reason, numbers and subscription events are unique per
-- tenant, issued amounts/lines are immutable, events are append-only.
BEGIN;
CREATE TABLE billing_invoice_records (
  id                    text PRIMARY KEY,
  tenant_id             text NOT NULL,
  type                  text NOT NULL DEFAULT 'invoice'
                        CHECK (type IN ('invoice','credit_note')),
  subscription_id       text,
  subscription_event_id text,
  number                text,
  status                text NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft','issued','paid','void')),
  currency              char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  subtotal_minor        bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor             bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor           bigint NOT NULL CHECK (total_minor >= 0),
  amount_paid_minor     bigint NOT NULL DEFAULT 0 CHECK (amount_paid_minor >= 0),
  credited_minor        bigint NOT NULL DEFAULT 0 CHECK (credited_minor >= 0),
  billing_name          text NOT NULL,
  billing_email         text,
  issued_at             timestamptz,
  paid_at               timestamptz,
  void_reason           text,
  credit_note_for_id    text REFERENCES billing_invoice_records(id),
  gateway_ref           text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, subscription_event_id),
  CHECK (subtotal_minor + tax_minor = total_minor),
  CHECK (credited_minor <= total_minor),
  CHECK (status = 'draft' OR number IS NOT NULL),
  CHECK (status <> 'paid' OR (gateway_ref IS NOT NULL AND paid_at IS NOT NULL
                              AND amount_paid_minor = total_minor)),
  CHECK (status <> 'void' OR void_reason IS NOT NULL),
  CHECK (type <> 'credit_note' OR credit_note_for_id IS NOT NULL)
);
CREATE INDEX billing_invoice_records_tenant_status
  ON billing_invoice_records (tenant_id, status, created_at DESC);

CREATE TABLE billing_invoice_lines (
  id                text PRIMARY KEY,
  tenant_id         text NOT NULL,
  invoice_id        text NOT NULL REFERENCES billing_invoice_records(id),
  ref               text NOT NULL,
  description       text NOT NULL,
  quantity          integer NOT NULL CHECK (quantity >= 1),
  unit_amount_minor bigint NOT NULL CHECK (unit_amount_minor >= 0),
  tax_rate_bps      integer NOT NULL CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  subtotal_minor    bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor         bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor       bigint NOT NULL CHECK (total_minor >= 0),
  credited_quantity integer NOT NULL DEFAULT 0
                    CHECK (credited_quantity >= 0 AND credited_quantity <= quantity),
  CHECK (subtotal_minor + tax_minor = total_minor),
  CHECK (subtotal_minor = unit_amount_minor * quantity)
);
CREATE INDEX billing_invoice_lines_invoice ON billing_invoice_lines (invoice_id);

CREATE TABLE billing_invoice_events (
  id         text PRIMARY KEY,
  tenant_id  text NOT NULL,
  invoice_id text NOT NULL REFERENCES billing_invoice_records(id),
  type       text NOT NULL,
  actor_role text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_invoice_events_invoice
  ON billing_invoice_events (invoice_id, created_at);

CREATE TABLE billing_invoice_ledger_entries (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  invoice_id      text NOT NULL REFERENCES billing_invoice_records(id),
  kind            text NOT NULL,
  account         text NOT NULL,
  debit_minor     bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor    bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  currency        char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (debit_minor = 0 OR credit_minor = 0),
  CHECK (debit_minor + credit_minor > 0)
);
CREATE INDEX billing_invoice_ledger_invoice
  ON billing_invoice_ledger_entries (tenant_id, invoice_id, created_at);

-- Issued invoices are immutable in amounts/number/currency; corrections go
-- through void / credit-note records, never edits. Events append-only.
CREATE OR REPLACE FUNCTION billing_invoice_records_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status <> 'draft' AND (
       NEW.subtotal_minor <> OLD.subtotal_minor OR NEW.tax_minor <> OLD.tax_minor
       OR NEW.total_minor <> OLD.total_minor OR NEW.currency <> OLD.currency
       OR NEW.number IS DISTINCT FROM OLD.number OR NEW.tenant_id <> OLD.tenant_id) THEN
    RAISE EXCEPTION 'issued invoice is immutable';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER billing_invoice_records_immutable_trg
  BEFORE UPDATE ON billing_invoice_records
  FOR EACH ROW EXECUTE FUNCTION billing_invoice_records_immutable();

CREATE OR REPLACE FUNCTION billing_invoice_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'invoice events are append-only';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER billing_invoice_events_no_update
  BEFORE UPDATE OR DELETE ON billing_invoice_events
  FOR EACH ROW EXECUTE FUNCTION billing_invoice_events_append_only();
CREATE TRIGGER billing_invoice_ledger_no_update
  BEFORE UPDATE OR DELETE ON billing_invoice_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION billing_invoice_events_append_only();

ALTER TABLE billing_invoice_records        ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_invoice_records        FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_invoice_lines          ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_invoice_lines          FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_invoice_events         ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_invoice_events         FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_invoice_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_invoice_ledger_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_invoice_tenant_isolation ON billing_invoice_records
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_invoice_tenant_isolation ON billing_invoice_lines
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_invoice_tenant_isolation ON billing_invoice_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY billing_invoice_tenant_isolation ON billing_invoice_ledger_entries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
COMMIT;

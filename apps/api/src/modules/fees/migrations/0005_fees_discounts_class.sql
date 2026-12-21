-- Fees steps 251-255: class applicability + four-eyes discounts.
-- Spec tables fee_heads/fee_charges/fee_payments/fee_discounts map to
-- the existing fees_plans (heads in items JSONB, now with labelBn/
-- labelEn/classIds), fees_invoices (charges), fees_collections
-- (payments) and the new fees_discounts below; renaming live tables
-- would break every existing writer for no gain.
-- Honest-paid invariants stay in the DB: payable is now
-- total - waiver - discount in the cap and paid-guard triggers, and
-- an approved discount must carry a decider different from its
-- requester (no self-approved discount, even by a buggy writer).
BEGIN;

ALTER TABLE fees_invoices ADD COLUMN class_id TEXT;
ALTER TABLE fees_invoices
  ADD COLUMN discount_minor BIGINT NOT NULL DEFAULT 0
  CHECK (discount_minor >= 0);
ALTER TABLE fees_invoices
  ADD CONSTRAINT fees_invoices_waiver_discount_cap
  CHECK (waiver_minor + discount_minor <= total_minor);
CREATE INDEX fees_invoices_class_idx
  ON fees_invoices (tenant_id, class_id, status);

CREATE TABLE fees_discounts (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('fixed', 'percent')),
  percent INTEGER CHECK (percent IS NULL OR percent BETWEEN 1 AND 100),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending', 'approved', 'rejected', 'cancelled', 'reversed')),
  requested_by TEXT NOT NULL,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  decision_reason TEXT,
  reversal JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES fees_invoices (tenant_id, id) ON DELETE RESTRICT,
  CHECK ((kind = 'percent') = (percent IS NOT NULL)),
  -- Four-eyes: approval/rejection/reversal never by the requester.
  CHECK (status NOT IN ('approved', 'rejected')
         OR (decided_by IS NOT NULL AND decided_by <> requested_by
             AND decided_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR decision_reason IS NOT NULL),
  CHECK (status <> 'reversed' OR reversal IS NOT NULL)
);
CREATE INDEX fees_discounts_invoice_idx
  ON fees_discounts (tenant_id, invoice_id, status);

ALTER TABLE fees_discounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE fees_discounts FORCE ROW LEVEL SECURITY;
CREATE POLICY fees_discounts_tenant ON fees_discounts
  USING (tenant_id = current_setting('app.tenant_id', true));

-- Payable now subtracts approved discounts as well as waivers.
CREATE OR REPLACE FUNCTION fees_collection_cap() RETURNS trigger AS $$
DECLARE
  payable BIGINT;
  committed BIGINT;
BEGIN
  SELECT total_minor - waiver_minor - discount_minor INTO payable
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

CREATE OR REPLACE FUNCTION fees_invoice_paid_guard() RETURNS trigger AS $$
DECLARE
  settled BIGINT;
BEGIN
  IF NEW.status IN ('paid','waived') THEN
    SELECT COALESCE(SUM(amount_minor), 0) INTO settled
      FROM fees_collections
      WHERE tenant_id = NEW.tenant_id AND invoice_id = NEW.id AND status = 'settled';
    IF NEW.status = 'paid' AND settled <> NEW.total_minor - NEW.waiver_minor - NEW.discount_minor THEN
      RAISE EXCEPTION 'invoice cannot be paid: settled % <> payable %',
        settled, NEW.total_minor - NEW.waiver_minor - NEW.discount_minor;
    END IF;
    IF NEW.status = 'waived' AND settled <> 0 THEN
      RAISE EXCEPTION 'invoice cannot be waived: money already settled';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER fees_invoices_paid_guard ON fees_invoices;
CREATE TRIGGER fees_invoices_paid_guard
  BEFORE INSERT OR UPDATE OF status, total_minor, waiver_minor, discount_minor
  ON fees_invoices
  FOR EACH ROW EXECUTE FUNCTION fees_invoice_paid_guard();

COMMIT;

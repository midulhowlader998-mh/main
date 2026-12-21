-- Rollback for 0005_fees_discounts_class.sql (fees steps 251-255).
-- WARNING: dropping discount_minor/fees_discounts discards approved
-- discount amounts; invoices then show the pre-discount outstanding.
-- Restore the 0001 trigger functions (payable = total - waiver).
BEGIN;

DROP TABLE IF EXISTS fees_discounts;

CREATE OR REPLACE FUNCTION fees_collection_cap() RETURNS trigger AS $$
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

CREATE OR REPLACE FUNCTION fees_invoice_paid_guard() RETURNS trigger AS $$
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

DROP TRIGGER fees_invoices_paid_guard ON fees_invoices;
CREATE TRIGGER fees_invoices_paid_guard
  BEFORE INSERT OR UPDATE OF status, total_minor, waiver_minor
  ON fees_invoices
  FOR EACH ROW EXECUTE FUNCTION fees_invoice_paid_guard();

ALTER TABLE fees_invoices DROP CONSTRAINT fees_invoices_waiver_discount_cap;
DROP INDEX IF EXISTS fees_invoices_class_idx;
ALTER TABLE fees_invoices DROP COLUMN discount_minor;
ALTER TABLE fees_invoices DROP COLUMN class_id;

COMMIT;

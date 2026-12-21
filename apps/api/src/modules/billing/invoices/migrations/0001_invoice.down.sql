-- Down: invoice records are financial history; dropping is a deliberate
-- operator decision, never automatic. Order respects foreign keys.
BEGIN;
DROP TABLE IF EXISTS billing_invoice_ledger_entries;
DROP TABLE IF EXISTS billing_invoice_events;
DROP TABLE IF EXISTS billing_invoice_lines;
DROP TABLE IF EXISTS billing_invoice_records;
DROP FUNCTION IF EXISTS billing_invoice_records_immutable();
DROP FUNCTION IF EXISTS billing_invoice_events_append_only();
COMMIT;

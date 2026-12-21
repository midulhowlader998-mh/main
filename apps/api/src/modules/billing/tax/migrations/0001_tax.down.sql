BEGIN;
DROP TABLE IF EXISTS billing_tax_invoice_lines;
DROP TABLE IF EXISTS billing_tax_calculations;
DROP TABLE IF EXISTS billing_tax_rules;
DROP FUNCTION IF EXISTS billing_tax_immutable();
COMMIT;

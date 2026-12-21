-- Bundle (steps 476-480) rollback.
BEGIN;
DROP TABLE IF EXISTS bundle_audit;
DROP TABLE IF EXISTS bundle_notifications;
DROP TABLE IF EXISTS bundle_ledger_entries;
DROP TABLE IF EXISTS bundle_entitlements;
DROP TABLE IF EXISTS bundle_purchase_intents;
DROP TABLE IF EXISTS bundle_items;
DROP TABLE IF EXISTS bundles;
COMMIT;

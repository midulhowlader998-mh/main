-- Rollback for 0001_billing.sql. Pre-production only: in production,
-- invoices/payment records are financial history — disable the module
-- (kill-switch) instead of dropping them.
BEGIN;
DROP TABLE IF EXISTS billing_ledger_splits;
DROP TABLE IF EXISTS billing_refunds;
DROP TABLE IF EXISTS billing_invoices;
DROP TABLE IF EXISTS billing_webhook_events;
DROP TABLE IF EXISTS billing_payment_intents;
DROP TABLE IF EXISTS billing_checkout_sessions;
DROP TABLE IF EXISTS billing_subscriptions;
DROP TABLE IF EXISTS billing_prices;
COMMIT;

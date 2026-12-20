-- Rollback for 0002_rls_tenant_isolation.sql (billing).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

ALTER TABLE billing_webhook_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_webhook_events DISABLE ROW LEVEL SECURITY;
ALTER TABLE billing_ledger_splits NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_refunds NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_invoices NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_payment_intents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_checkout_sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_subscriptions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_prices NO FORCE ROW LEVEL SECURITY;

COMMIT;

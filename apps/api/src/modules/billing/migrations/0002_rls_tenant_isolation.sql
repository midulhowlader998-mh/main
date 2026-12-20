-- billing: tenant row-level security expansion (PostgreSQL).
-- Wave 14 (SEC-13): RLS expansion. 0001 is NOT edited (checksum drift
-- would block every already-applied database); this migration adds
-- FORCE /
-- policies on top. Contract: the app connects as a NON-OWNER role
-- without BYPASSRLS and sets app.tenant_id per transaction
-- (packages/db withTenant). FORCE also binds the table owner, so
-- pre-context / platform / ops flows named below must use a separate
-- service role with BYPASSRLS -- if that role does not exist yet, those
-- flows fail closed instead of leaking. Unset app.tenant_id matches no
-- tenant row (NULLIF), it never matches all rows.
--
-- FORCE the seven tenant tables from 0001. Webhook events are
-- gateway-scoped dedupe rows with no tenant: deny-all for the app
-- role; the webhook handler runs on the service role and only then
-- opens the tenant transaction for the money movement.
BEGIN;

ALTER TABLE billing_prices FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_checkout_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_payment_intents FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_invoices FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_refunds FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_ledger_splits FORCE ROW LEVEL SECURITY;

ALTER TABLE billing_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_webhook_events FORCE ROW LEVEL SECURITY;
-- No policy on billing_webhook_events at all: deny-all for the app role (and the
-- owner, via FORCE). Service role with BYPASSRLS only.

COMMIT;

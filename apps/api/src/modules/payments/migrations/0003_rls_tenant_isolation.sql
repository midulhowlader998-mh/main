-- payments: tenant row-level security (PostgreSQL). Wave 16.
-- Reclassification: Wave 14 listed payments as platform/user-scoped
-- with no tenant_id, but Wave 15 SEC-17 (0002) added tenant_id to
-- payments_payments / payments_refunds and routes force the session
-- tenant -- so payments is a tenant module now, and the RLS coverage
-- gate rightly failed until every table below was classified.
-- 0001/0002 are NOT edited (checksum drift would block every
-- already-applied database); this migration adds RLS on top.
-- Contract: the app connects as a NON-OWNER role without BYPASSRLS
-- and sets app.tenant_id per transaction (packages/db withTenant).
-- FORCE also binds the table owner, so the platform flows named
-- below must use a separate service role with BYPASSRLS -- if that
-- role does not exist yet, those flows fail closed instead of
-- leaking. Unset app.tenant_id matches no tenant row (NULLIF), it
-- never matches all rows.
--
-- Classification of all six tables:
--   payments_payments / payments_refunds -- tenant rows, direct
--     policy. tenant_id is nullable: NULL means a platform/no-tenant
--     charge or refund, invisible and unwritable to the app role;
--     only the service role creates/reads those (and cross-tenant
--     platform operate/summary/reconcile flows).
--   payments_settlements -- no tenant column; inherits through its
--     payment. A NULL-tenant payment's settlement is likewise
--     service-role only.
--   payments_providers -- platform catalog (public view only, no
--     secrets): app role may SELECT, never write, so a tenant
--     connection cannot enable/disable a gateway or fake one.
--     Provider registration/enable/disable writes are host/service.
--   payments_webhook_events -- gateway-scoped dedupe rows with no
--     tenant (same as billing_webhook_events): deny-all for the app
--     role; the signature-verified webhook handler runs on the
--     service role, then opens the tenant transaction for the money
--     movement it settles.
--   payments_audit_log -- no tenant column and audit entries carry
--     no tenant in the service shape: deny-all for the app role;
--     audit appends/reads (incl. whole-store hydrate/snapshot in
--     postgres-store.js) run on the service role.
-- The refund-cap trigger reads settlements/refunds as the invoker:
-- in a tenant transaction both are visible exactly when the refund
-- belongs to that tenant; platform refunds go through the service
-- role, as above.
BEGIN;

ALTER TABLE payments_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY payments_payments_tenant_isolation ON payments_payments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE payments_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments_refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY payments_refunds_tenant_isolation ON payments_refunds
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE payments_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments_settlements FORCE ROW LEVEL SECURITY;
CREATE POLICY payments_settlements_tenant_isolation ON payments_settlements
  USING (EXISTS (SELECT 1 FROM payments_payments p WHERE p.id = payment_id AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM payments_payments p WHERE p.id = payment_id AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')));

ALTER TABLE payments_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments_providers FORCE ROW LEVEL SECURITY;
CREATE POLICY payments_providers_tenant_read ON payments_providers FOR SELECT
  USING (true);
-- No INSERT/UPDATE/DELETE policy on payments_providers: app-role writes are
-- denied; platform/host writes use the service role.

ALTER TABLE payments_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments_webhook_events FORCE ROW LEVEL SECURITY;
-- No policy on payments_webhook_events at all: deny-all for the app role (and the
-- owner, via FORCE). Service role with BYPASSRLS only.

ALTER TABLE payments_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments_audit_log FORCE ROW LEVEL SECURITY;
-- No policy on payments_audit_log at all: deny-all for the app role (and the
-- owner, via FORCE). Service role with BYPASSRLS only.

COMMIT;

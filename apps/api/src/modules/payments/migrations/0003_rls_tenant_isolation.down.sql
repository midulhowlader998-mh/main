-- Rollback for 0003_rls_tenant_isolation.sql (payments).
-- Restores the pre-0003 RLS state exactly (no RLS on any payments
-- table); drops no table and no data. WARNING: re-opens cross-tenant
-- reads/writes on payments_payments / payments_refunds (tenant_id
-- from 0002 stays, unenforced at the database level) -- roll back
-- only together with reclassifying payments out of the tenant-module
-- list in packages/db/tests/rls-coverage.test.js.
BEGIN;

DROP POLICY payments_providers_tenant_read ON payments_providers;
DROP POLICY payments_settlements_tenant_isolation ON payments_settlements;
DROP POLICY payments_refunds_tenant_isolation ON payments_refunds;
DROP POLICY payments_payments_tenant_isolation ON payments_payments;
ALTER TABLE payments_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payments_audit_log DISABLE ROW LEVEL SECURITY;
ALTER TABLE payments_webhook_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payments_webhook_events DISABLE ROW LEVEL SECURITY;
ALTER TABLE payments_providers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payments_providers DISABLE ROW LEVEL SECURITY;
ALTER TABLE payments_settlements NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payments_settlements DISABLE ROW LEVEL SECURITY;
ALTER TABLE payments_refunds NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payments_refunds DISABLE ROW LEVEL SECURITY;
ALTER TABLE payments_payments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payments_payments DISABLE ROW LEVEL SECURITY;

COMMIT;

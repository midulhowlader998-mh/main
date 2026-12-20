-- Rollback for 0002 (SEC-17): restores the 0001 global uniques.
-- WARNING: re-opens the cross-payer/cross-tenant replay/conflict
-- oracle; roll back only together with the service change. Fails if
-- two scopes have already used the same key (the global unique
-- cannot be restored over that data) -- reconcile those rows first.
-- tenant_id/principal data is dropped.
BEGIN;
DROP INDEX IF EXISTS payments_payments_idem_scope;
DROP INDEX IF EXISTS payments_payments_tenant_idx;
DROP INDEX IF EXISTS payments_refunds_idem_scope;
ALTER TABLE payments_payments DROP COLUMN IF EXISTS idempotency_principal;
ALTER TABLE payments_payments DROP COLUMN IF EXISTS tenant_id;
ALTER TABLE payments_refunds DROP COLUMN IF EXISTS idempotency_principal;
ALTER TABLE payments_refunds DROP COLUMN IF EXISTS tenant_id;
ALTER TABLE payments_payments ADD UNIQUE (idempotency_key);
ALTER TABLE payments_refunds ADD UNIQUE (idempotency_key);
COMMIT;

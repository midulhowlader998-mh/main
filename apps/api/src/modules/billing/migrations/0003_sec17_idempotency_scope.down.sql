-- Rollback for 0003 (SEC-17): restores the 0001 tenant-only uniques.
-- WARNING: re-opens the cross-actor replay/conflict oracle; roll back
-- only together with the service change.
BEGIN;
DROP TABLE IF EXISTS billing_idempotency_keys;
ALTER TABLE billing_subscriptions DROP CONSTRAINT IF EXISTS billing_subscriptions_idem_scope;
ALTER TABLE billing_checkout_sessions DROP CONSTRAINT IF EXISTS billing_checkout_sessions_idem_scope;
ALTER TABLE billing_refunds DROP CONSTRAINT IF EXISTS billing_refunds_idem_scope;
ALTER TABLE billing_subscriptions ADD UNIQUE (tenant_id, idempotency_key);
ALTER TABLE billing_checkout_sessions ADD UNIQUE (tenant_id, idempotency_key);
ALTER TABLE billing_payment_intents ADD UNIQUE (tenant_id, idempotency_key);
ALTER TABLE billing_refunds ADD UNIQUE (tenant_id, idempotency_key);
ALTER TABLE billing_ledger_splits ADD UNIQUE (tenant_id, idempotency_key);
COMMIT;

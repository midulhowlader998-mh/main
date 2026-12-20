-- Rollback for 0003 (SEC-17): restores the 0001 tenant-only uniques.
-- WARNING: re-opens the cross-actor replay/conflict oracle; roll back
-- only together with the service change. Fails if two principals have
-- already used the same key in one tenant (the unique cannot be
-- restored over that data) -- reconcile those rows first.
BEGIN;
DROP TABLE IF EXISTS wallet_idempotency_keys;
ALTER TABLE wallet_ledger_transactions DROP CONSTRAINT IF EXISTS wallet_ledger_transactions_idem_scope;
ALTER TABLE wallet_topups DROP CONSTRAINT IF EXISTS wallet_topups_idem_scope;
ALTER TABLE wallet_escrow_holds DROP CONSTRAINT IF EXISTS wallet_escrow_holds_idem_scope;
ALTER TABLE wallet_payouts DROP CONSTRAINT IF EXISTS wallet_payouts_idem_scope;
ALTER TABLE wallet_ledger_transactions DROP COLUMN IF EXISTS idempotency_principal;
ALTER TABLE wallet_ledger_transactions DROP COLUMN IF EXISTS idempotency_operation;
ALTER TABLE wallet_ledger_transactions ADD UNIQUE (tenant_id, idempotency_key);
ALTER TABLE wallet_topups ADD UNIQUE (tenant_id, idempotency_key);
ALTER TABLE wallet_escrow_holds ADD UNIQUE (tenant_id, idempotency_key);
ALTER TABLE wallet_payouts ADD UNIQUE (tenant_id, idempotency_key);
COMMIT;

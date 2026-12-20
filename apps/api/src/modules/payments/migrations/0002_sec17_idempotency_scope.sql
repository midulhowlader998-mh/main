-- payments: SEC-17 idempotency scope (PostgreSQL). Wave 15.
-- 0001 made idempotency_key globally UNIQUE and had no tenant column:
-- another payer/tenant reusing a key got the first payer's replay or
-- a conflict oracle, and the service index was global too. Scope is
-- now tenant + principal + operation, matching service.js. Principal
-- is 'account:<payerId|anonymous>' for charges and
-- 'resource:payment:<id>' for refunds (ops-on-resource, permission-
-- gated before the claim, so a different operator's retry dedupes
-- instead of refunding twice). Operation is implied by the table.
-- tenant_id is nullable (platform/no-tenant charges); the unique
-- indexes COALESCE it so NULL tenants still dedupe within a scope
-- instead of slipping past a plain UNIQUE (NULLs are distinct).
BEGIN;

-- Drop the global idempotency uniques from 0001 (constraint names are
-- matched by definition, not assumed).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conrelid::regclass AS tbl, conname
    FROM pg_constraint
    WHERE contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (idempotency_key)'
      AND conrelid IN ('payments_payments'::regclass,
                       'payments_refunds'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;

ALTER TABLE payments_payments ADD COLUMN tenant_id TEXT;
ALTER TABLE payments_payments ADD COLUMN idempotency_principal TEXT;
UPDATE payments_payments
   SET idempotency_principal = 'account:' || COALESCE(payer_id, 'anonymous')
 WHERE idempotency_principal IS NULL;
ALTER TABLE payments_payments ALTER COLUMN idempotency_principal SET NOT NULL;
CREATE UNIQUE INDEX payments_payments_idem_scope
  ON payments_payments (COALESCE(tenant_id, ''), idempotency_principal, idempotency_key);
CREATE INDEX payments_payments_tenant_idx
  ON payments_payments (tenant_id, created_at);

ALTER TABLE payments_refunds ADD COLUMN tenant_id TEXT;
ALTER TABLE payments_refunds ADD COLUMN idempotency_principal TEXT;
UPDATE payments_refunds
   SET idempotency_principal = 'resource:payment:' || payment_id
 WHERE idempotency_principal IS NULL;
ALTER TABLE payments_refunds ALTER COLUMN idempotency_principal SET NOT NULL;
CREATE UNIQUE INDEX payments_refunds_idem_scope
  ON payments_refunds (COALESCE(tenant_id, ''), idempotency_principal, idempotency_key);

COMMIT;

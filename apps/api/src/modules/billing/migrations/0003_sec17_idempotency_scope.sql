-- billing: SEC-17 idempotency scope (PostgreSQL). Wave 14.
-- 0001 scoped keys to the tenant only: another member of the same
-- tenant reusing a key got the first actor's replay or a conflict
-- oracle. Scope is now tenant + principal + operation, matching
-- service.ts. Principal is 'account:<id>' for actor work and
-- 'resource:<kind>:<id>' for ops-on-resource work (renew/refund,
-- permission-gated before the claim), so a different operator's retry
-- dedupes instead of double-charging/refunding.
BEGIN;

-- Drop every tenant-only idempotency unique from 0001 (constraint names
-- are matched by definition, not assumed).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conrelid::regclass AS tbl, conname
    FROM pg_constraint
    WHERE contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (tenant_id, idempotency_key)'
      AND conrelid IN ('billing_subscriptions'::regclass,
                       'billing_checkout_sessions'::regclass,
                       'billing_payment_intents'::regclass,
                       'billing_refunds'::regclass,
                       'billing_ledger_splits'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;

-- Entity-level scoped uniques where the owner column exists. Payment
-- intents and splits have no actor column: the operation index below
-- is their guard (a tenant-only unique would be the SEC-17 oracle).
ALTER TABLE billing_subscriptions
  ADD CONSTRAINT billing_subscriptions_idem_scope
  UNIQUE (tenant_id, account_id, idempotency_key);
ALTER TABLE billing_checkout_sessions
  ADD CONSTRAINT billing_checkout_sessions_idem_scope
  UNIQUE (tenant_id, buyer_account_id, idempotency_key);
ALTER TABLE billing_refunds
  ADD CONSTRAINT billing_refunds_idem_scope
  UNIQUE (tenant_id, payment_intent_id, idempotency_key);

-- The operation index the service claims against.
CREATE TABLE billing_idempotency_keys (
  tenant_id       text NOT NULL,
  principal       text NOT NULL,
  operation       text NOT NULL,
  idempotency_key text NOT NULL,
  payload_hash    text NOT NULL,
  record_id       text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, principal, operation, idempotency_key)
);
ALTER TABLE billing_idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_idempotency_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_tenant_isolation ON billing_idempotency_keys
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

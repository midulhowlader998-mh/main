-- wallet: SEC-17 idempotency scope (PostgreSQL). Wave 14.
-- Same fix as billing 0003: tenant-only keys let another tenant member
-- replay/conflict-oracle someone else's money operation. Scope is
-- tenant + principal + operation, matching service.ts. Principal is
-- 'account:<id>', or 'resource:<kind>:<id>' for ops/provider-on-
-- resource work (top-up confirm, escrow settle, payout settle/release,
-- points earn) so cross-operator retries dedupe instead of double-pay.
BEGIN;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conrelid::regclass AS tbl, conname
    FROM pg_constraint
    WHERE contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (tenant_id, idempotency_key)'
      AND conrelid IN ('wallet_ledger_transactions'::regclass,
                       'wallet_topups'::regclass,
                       'wallet_escrow_holds'::regclass,
                       'wallet_payouts'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;

-- Ledger rows carry their scope. Pre-SEC-17 rows (none in production
-- yet; backfilled defensively) get a legacy principal that no live
-- actor can claim, so their keys can never replay to a real account.
ALTER TABLE wallet_ledger_transactions ADD COLUMN idempotency_principal text;
ALTER TABLE wallet_ledger_transactions ADD COLUMN idempotency_operation text;
UPDATE wallet_ledger_transactions
   SET idempotency_principal = 'account:legacy-pre-sec17',
       idempotency_operation = kind
 WHERE idempotency_principal IS NULL;
ALTER TABLE wallet_ledger_transactions ALTER COLUMN idempotency_principal SET NOT NULL;
ALTER TABLE wallet_ledger_transactions ALTER COLUMN idempotency_operation SET NOT NULL;
ALTER TABLE wallet_ledger_transactions
  ADD CONSTRAINT wallet_ledger_transactions_idem_scope
  UNIQUE (tenant_id, idempotency_principal, idempotency_operation, idempotency_key);

ALTER TABLE wallet_topups
  ADD CONSTRAINT wallet_topups_idem_scope
  UNIQUE (tenant_id, wallet_id, idempotency_key);
ALTER TABLE wallet_escrow_holds
  ADD CONSTRAINT wallet_escrow_holds_idem_scope
  UNIQUE (tenant_id, buyer_wallet_id, idempotency_key);
ALTER TABLE wallet_payouts
  ADD CONSTRAINT wallet_payouts_idem_scope
  UNIQUE (tenant_id, wallet_id, idempotency_key);

-- Operation index for record-creating ops that write no ledger row yet.
CREATE TABLE wallet_idempotency_keys (
  tenant_id       text NOT NULL,
  principal       text NOT NULL,
  operation       text NOT NULL,
  idempotency_key text NOT NULL,
  payload_hash    text NOT NULL,
  record_id       text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, principal, operation, idempotency_key)
);
ALTER TABLE wallet_idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_idempotency_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_tenant_isolation ON wallet_idempotency_keys
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

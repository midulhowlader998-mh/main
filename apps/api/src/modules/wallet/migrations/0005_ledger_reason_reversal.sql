-- wallet: ledger reason + reversal link (steps 91-95).
-- Every transaction records WHY it exists; a correction is a new
-- 'reversal' transaction that exactly inverts and links to the
-- original. The original row is never updated or deleted (0001
-- append-only triggers still apply). At most one reversal may name
-- an original, enforced here as well as in the service, so a race
-- or a direct SQL writer cannot correct the same money twice.
-- NOT yet run against a live PostgreSQL (no live DB in this
-- environment); static review only, Coordinator applies in order.
BEGIN;

ALTER TABLE wallet_ledger_transactions
  ADD COLUMN reason text,
  ADD COLUMN reverses_transaction_id text
    REFERENCES wallet_ledger_transactions(id);

-- A reversal must link to its original and carry a human reason;
-- nothing else may carry a reversal link.
ALTER TABLE wallet_ledger_transactions
  ADD CONSTRAINT wallet_ledger_reversal_link CHECK (
    (kind = 'reversal' AND reverses_transaction_id IS NOT NULL
       AND reason IS NOT NULL AND length(btrim(reason)) >= 3)
    OR
    (kind <> 'reversal' AND reverses_transaction_id IS NULL)
  ),
  ADD CONSTRAINT wallet_ledger_no_self_reversal CHECK (
    reverses_transaction_id IS NULL OR reverses_transaction_id <> id
  );

-- Exactly one correction per original transaction.
CREATE UNIQUE INDEX wallet_ledger_one_reversal
  ON wallet_ledger_transactions (reverses_transaction_id)
  WHERE reverses_transaction_id IS NOT NULL;

-- Entry currency is a real 3-letter code ('PTS' for the points ledger).
ALTER TABLE wallet_ledger_entries
  ADD CONSTRAINT wallet_ledger_entries_currency_format
  CHECK (currency ~ '^[A-Z]{3}$');

-- An entry's tenant must be its transaction's tenant (composite FK
-- replaces the single-column FK from 0001).
ALTER TABLE wallet_ledger_transactions
  ADD CONSTRAINT wallet_ledger_transactions_id_tenant_key
  UNIQUE (id, tenant_id);
ALTER TABLE wallet_ledger_entries
  DROP CONSTRAINT IF EXISTS wallet_ledger_entries_transaction_id_fkey;
ALTER TABLE wallet_ledger_entries
  ADD CONSTRAINT wallet_ledger_entries_tx_tenant_fk
  FOREIGN KEY (transaction_id, tenant_id)
  REFERENCES wallet_ledger_transactions(id, tenant_id);

-- Balanced, single-currency, at least two legs — checked at COMMIT
-- (deferred) so the transaction row and its entries can be inserted
-- in any order inside one DB transaction, but an unbalanced or
-- half-written transaction can never commit.
CREATE OR REPLACE FUNCTION wallet_ledger_assert_balanced() RETURNS trigger AS $$
DECLARE
  legs integer;
  currencies integer;
  net bigint;
BEGIN
  SELECT count(*), count(DISTINCT currency),
         COALESCE(sum(CASE WHEN direction = 'credit' THEN amount_minor
                           ELSE -amount_minor END), 0)
    INTO legs, currencies, net
    FROM wallet_ledger_entries
   WHERE transaction_id = NEW.transaction_id;
  IF legs < 2 OR currencies <> 1 OR net <> 0 THEN
    RAISE EXCEPTION 'wallet ledger transaction % is not balanced (legs %, currencies %, net %)',
      NEW.transaction_id, legs, currencies, net;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER wallet_ledger_entries_balanced
  AFTER INSERT ON wallet_ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION wallet_ledger_assert_balanced();

COMMIT;

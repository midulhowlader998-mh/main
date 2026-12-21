-- Down for 0005: removes the balanced-commit trigger, composite FK,
-- reversal uniqueness/link and the reason/reversal columns. Ledger
-- rows themselves are never touched by this down migration; reversal
-- rows written while 0005 was applied would lose their link, so only
-- run this before any reversal exists.
BEGIN;
DROP TRIGGER IF EXISTS wallet_ledger_entries_balanced ON wallet_ledger_entries;
DROP FUNCTION IF EXISTS wallet_ledger_assert_balanced();
ALTER TABLE wallet_ledger_entries
  DROP CONSTRAINT IF EXISTS wallet_ledger_entries_tx_tenant_fk;
ALTER TABLE wallet_ledger_entries
  ADD CONSTRAINT wallet_ledger_entries_transaction_id_fkey
  FOREIGN KEY (transaction_id) REFERENCES wallet_ledger_transactions(id);
ALTER TABLE wallet_ledger_transactions
  DROP CONSTRAINT IF EXISTS wallet_ledger_transactions_id_tenant_key;
ALTER TABLE wallet_ledger_entries
  DROP CONSTRAINT IF EXISTS wallet_ledger_entries_currency_format;
DROP INDEX IF EXISTS wallet_ledger_one_reversal;
ALTER TABLE wallet_ledger_transactions
  DROP CONSTRAINT IF EXISTS wallet_ledger_no_self_reversal,
  DROP CONSTRAINT IF EXISTS wallet_ledger_reversal_link,
  DROP COLUMN IF EXISTS reverses_transaction_id,
  DROP COLUMN IF EXISTS reason;
COMMIT;

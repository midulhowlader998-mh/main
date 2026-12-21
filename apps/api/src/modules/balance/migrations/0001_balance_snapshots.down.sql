-- Down for 0001_balance_snapshots.sql (cache only; dropping it loses
-- no ledger truth, balances recompute from entries).
BEGIN;

DROP POLICY IF EXISTS wallet_balance_snapshots_tenant_isolation
  ON wallet_balance_snapshots;
DROP TABLE IF EXISTS wallet_balance_snapshots;

COMMIT;

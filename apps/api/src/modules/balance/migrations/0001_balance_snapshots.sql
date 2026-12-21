-- Steps 96-100 (balance): stored balance snapshot cache.
-- The ledger entries are the truth; this table is only a verifiable
-- cache for fast display. A snapshot whose as_of_entry_count matches
-- the current wallet entry count but whose amounts differ from the
-- recompute is corruption and must never be shown (service enforces).
-- Points are stored separately and never added into total_minor.
BEGIN;

CREATE TABLE IF NOT EXISTS wallet_balance_snapshots (
  tenant_id          TEXT NOT NULL,
  wallet_id          TEXT NOT NULL,
  currency           CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  available_minor    BIGINT NOT NULL CHECK (available_minor >= 0),
  held_minor         BIGINT NOT NULL CHECK (held_minor >= 0),
  points             BIGINT NOT NULL CHECK (points >= 0),
  total_minor        BIGINT GENERATED ALWAYS AS (available_minor + held_minor) STORED,
  as_of_entry_count  BIGINT NOT NULL CHECK (as_of_entry_count >= 0),
  last_entry_id      TEXT,
  computed_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, wallet_id),
  CHECK ((as_of_entry_count = 0) = (last_entry_id IS NULL))
);

ALTER TABLE wallet_balance_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_balance_snapshots FORCE ROW LEVEL SECURITY;

-- Tenant isolation: the host sets app.tenant_id per transaction
-- (same convention as the wallet migrations).
CREATE POLICY wallet_balance_snapshots_tenant_isolation
  ON wallet_balance_snapshots
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

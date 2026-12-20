-- Wave 16 PG adapter: state the service keeps that 0001 had no table
-- for -- kill-switch flags and create-idempotency records (fingerprint
-- + stored result, so a replayed create after a restart returns the
-- original row instead of duplicating or conflicting wrongly).
BEGIN;

CREATE TABLE portfolio_kill_switch (
  flag TEXT PRIMARY KEY CHECK (flag IN
    ('module','profileCreation','projects','cv','publishing','verification','reports')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  changed_by TEXT,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE portfolio_idempotency (
  map_key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;

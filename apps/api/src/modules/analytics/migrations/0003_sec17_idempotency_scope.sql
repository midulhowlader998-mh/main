-- analytics: SEC-17 idempotency scope (PostgreSQL). Wave 15.
-- 0001 made idempotency keys unique per tenant: a different subject
-- reusing a key got a conflict (and lost their event) instead of
-- storing it. Scope is now tenant + principal + operation, matching
-- store.js. Principal is the pseudonymous event identity
-- (COALESCE(subject_id, anonymous_id) — the same identity the
-- tenant/subject index already uses); operation is ingest, implied
-- by the table. The partial index keeps keyless events unlimited,
-- exactly as the old UNIQUE treated NULL keys.
BEGIN;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (tenant_id, idempotency_key)'
      AND conrelid = 'analytics_events'::regclass
  LOOP
    EXECUTE format('ALTER TABLE analytics_events DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

CREATE UNIQUE INDEX analytics_events_idem_scope
  ON analytics_events (tenant_id, COALESCE(subject_id, anonymous_id), idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMIT;

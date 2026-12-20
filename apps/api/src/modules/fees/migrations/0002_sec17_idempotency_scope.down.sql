-- Rollback for 0002 (SEC-17): restores the 0001 tenant+operation PK.
-- WARNING: re-opens the cross-principal replay/conflict oracle; roll
-- back only together with the service change. Fails if two
-- principals have already used the same key for one operation in a
-- tenant -- reconcile those rows first.
BEGIN;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE contype = 'p'
      AND pg_get_constraintdef(oid) =
          'PRIMARY KEY (tenant_id, principal, operation, idempotency_key)'
      AND conrelid = 'fees_idempotency_keys'::regclass
  LOOP
    EXECUTE format('ALTER TABLE fees_idempotency_keys DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;
ALTER TABLE fees_idempotency_keys DROP COLUMN IF EXISTS principal;
ALTER TABLE fees_idempotency_keys
  ADD PRIMARY KEY (tenant_id, operation, idempotency_key);
COMMIT;

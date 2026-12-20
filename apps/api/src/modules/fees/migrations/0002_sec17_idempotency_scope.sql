-- fees: SEC-17 idempotency scope (PostgreSQL). Wave 15.
-- 0001 keyed fees_idempotency_keys by (tenant, operation, key): any
-- staff member reusing a key got another principal's replay or a
-- conflict oracle. Scope is now tenant + principal + operation,
-- matching service.js. Principal is 'account:<actor>' for fee-plan
-- creation, 'account:<payer>' for invoice creation (cross-staff
-- retry dedupes instead of double-invoicing), and
-- 'resource:invoice:<id>' for waiver/late-fee/collection
-- (staff-on-resource: cross-staff retries dedupe instead of
-- double-waiving or double-recording cash).
BEGIN;

ALTER TABLE fees_idempotency_keys ADD COLUMN principal TEXT;
-- Pre-SEC-17 rows (none in production yet; backfilled defensively)
-- get a legacy principal no live actor/payer/invoice can claim, so
-- their keys can never replay to a real principal.
UPDATE fees_idempotency_keys
   SET principal = 'account:legacy-pre-sec17'
 WHERE principal IS NULL;
ALTER TABLE fees_idempotency_keys ALTER COLUMN principal SET NOT NULL;

-- Replace the tenant+operation PK with the scoped PK (matched by
-- definition, not assumed name).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE contype = 'p'
      AND pg_get_constraintdef(oid) =
          'PRIMARY KEY (tenant_id, operation, idempotency_key)'
      AND conrelid = 'fees_idempotency_keys'::regclass
  LOOP
    EXECUTE format('ALTER TABLE fees_idempotency_keys DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;
ALTER TABLE fees_idempotency_keys
  ADD PRIMARY KEY (tenant_id, principal, operation, idempotency_key);

COMMIT;

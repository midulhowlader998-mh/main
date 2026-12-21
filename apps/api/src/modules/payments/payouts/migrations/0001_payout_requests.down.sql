-- Down for 0001_payout_requests.sql. Dropping these tables loses the
-- payout queue/reservations; the earnings ledger truth is untouched.
BEGIN;

DROP POLICY IF EXISTS payout_approvals_tenant_isolation ON payout_approvals;
DROP POLICY IF EXISTS payout_requests_tenant_isolation ON payout_requests;
DROP POLICY IF EXISTS payout_batches_tenant_isolation ON payout_batches;
DROP TABLE IF EXISTS payout_approvals;
DROP TABLE IF EXISTS payout_requests;
DROP TABLE IF EXISTS payout_batches;

COMMIT;

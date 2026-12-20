-- files: SEC-17 idempotency scope (PostgreSQL). Wave 14.
-- 0001 made upload keys unique per tenant: another member reusing a
-- key got the owner's file replay or a conflict oracle. Owner-scoped
-- now, matching service.js (tenant + owner + upload.initiate + key).
BEGIN;
DROP INDEX IF EXISTS files_idempotency_once;
CREATE UNIQUE INDEX files_idempotency_once
  ON files_files (tenant_id, owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
COMMIT;

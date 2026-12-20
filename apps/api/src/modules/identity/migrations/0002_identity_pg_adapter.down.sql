-- Rollback for 0002_identity_pg_adapter.sql. Pre-production only: this
-- restores the 0001 constraints, so it FAILS (by design, loudly) if data
-- written under 0002 rules exists -- duplicate unverified claims, or a
-- candidate token coexisting with a delivered one. Resolve that data
-- first; never force this rollback over live accounts.
BEGIN;

DROP INDEX identity_recovery_tokens_one_delivered_idx;
DROP INDEX identity_recovery_tokens_one_candidate_idx;
DROP INDEX identity_email_verifications_one_delivered_idx;
DROP INDEX identity_email_verifications_one_candidate_idx;
CREATE UNIQUE INDEX identity_email_verifications_one_live_idx
  ON identity_email_verifications (account_id)
  WHERE used_at IS NULL AND superseded_at IS NULL;
CREATE UNIQUE INDEX identity_recovery_tokens_one_live_idx
  ON identity_recovery_tokens (account_id)
  WHERE used_at IS NULL AND invalidated_at IS NULL;
ALTER TABLE identity_recovery_tokens DROP COLUMN state;
ALTER TABLE identity_email_verifications DROP COLUMN state;

DROP INDEX identity_contacts_kind_value_idx;
DROP INDEX identity_contacts_own_unique_idx;
DROP INDEX identity_contacts_verified_unique_idx;
CREATE UNIQUE INDEX identity_contacts_kind_value_unique_idx
  ON identity_contacts (kind, value);
ALTER TABLE identity_contacts
  DROP CONSTRAINT identity_contacts_invalidated_unverified,
  DROP CONSTRAINT identity_contacts_verified_no_claim,
  DROP COLUMN claim_invalidated_at,
  DROP COLUMN claim_expires_at;

DROP INDEX identity_accounts_phone_idx;
CREATE UNIQUE INDEX identity_accounts_phone_unique_idx
  ON identity_accounts (phone) WHERE phone IS NOT NULL;

COMMIT;

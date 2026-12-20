-- Identity 0002: align the schema with the current types.ts port so the
-- PostgreSQL adapter (postgres-repository.ts) can honour it exactly.
-- 0001 predates design 7.2-7.4; without this migration the adapter would
-- have to lie about three behaviours:
--   * unverified contacts are CLAIMS: many accounts may claim the same
--     email/phone, uniqueness applies only once verified (7.2). 0001 made
--     (kind, value) and account phone unconditionally unique, which would
--     block registrations the service explicitly allows.
--   * a candidate token and the previously delivered token coexist until
--     the mailer accepts the candidate (7.4). 0001 allowed only ONE live
--     token per account and had no state column, so a failed resend would
--     have destroyed the working link.
--   * contact claims carry expiry / internal invalidation marks (7.2),
--     which 0001 had nowhere to store.
BEGIN;

-- Account phone is an unverified claim at registration (types.ts Account):
-- duplicates are allowed until one account verifies the number, and that
-- uniqueness lives on identity_contacts below, not here.
DROP INDEX identity_accounts_phone_unique_idx;
CREATE INDEX identity_accounts_phone_idx
  ON identity_accounts (phone) WHERE phone IS NOT NULL;

ALTER TABLE identity_contacts
  ADD COLUMN claim_expires_at     TIMESTAMPTZ,
  ADD COLUMN claim_invalidated_at TIMESTAMPTZ,
  -- A verified contact is ownership, not a claim: no claim marks.
  ADD CONSTRAINT identity_contacts_verified_no_claim
    CHECK (NOT verified OR claim_expires_at IS NULL),
  ADD CONSTRAINT identity_contacts_invalidated_unverified
    CHECK (claim_invalidated_at IS NULL OR NOT verified);

DROP INDEX identity_contacts_kind_value_unique_idx;
-- Exactly one verified owner per (kind, value); claims unconstrained.
CREATE UNIQUE INDEX identity_contacts_verified_unique_idx
  ON identity_contacts (kind, value) WHERE verified;
-- One row per account per (kind, value): re-adding returns the own row.
CREATE UNIQUE INDEX identity_contacts_own_unique_idx
  ON identity_contacts (account_id, kind, value);
CREATE INDEX identity_contacts_kind_value_idx
  ON identity_contacts (kind, value);

-- Token delivery state (7.4). Rows written before this migration were
-- issued under the old one-live-token rule, i.e. delivered.
ALTER TABLE identity_email_verifications
  ADD COLUMN state TEXT NOT NULL DEFAULT 'delivered'
    CHECK (state IN ('candidate', 'delivered'));
ALTER TABLE identity_recovery_tokens
  ADD COLUMN state TEXT NOT NULL DEFAULT 'delivered'
    CHECK (state IN ('candidate', 'delivered'));

DROP INDEX identity_email_verifications_one_live_idx;
DROP INDEX identity_recovery_tokens_one_live_idx;
-- At most one live candidate AND at most one live delivered token per
-- account; the two may coexist (candidate not yet accepted by mailer).
CREATE UNIQUE INDEX identity_email_verifications_one_candidate_idx
  ON identity_email_verifications (account_id)
  WHERE state = 'candidate' AND used_at IS NULL AND superseded_at IS NULL;
CREATE UNIQUE INDEX identity_email_verifications_one_delivered_idx
  ON identity_email_verifications (account_id)
  WHERE state = 'delivered' AND used_at IS NULL AND superseded_at IS NULL;
CREATE UNIQUE INDEX identity_recovery_tokens_one_candidate_idx
  ON identity_recovery_tokens (account_id)
  WHERE state = 'candidate' AND used_at IS NULL AND invalidated_at IS NULL;
CREATE UNIQUE INDEX identity_recovery_tokens_one_delivered_idx
  ON identity_recovery_tokens (account_id)
  WHERE state = 'delivered' AND used_at IS NULL AND invalidated_at IS NULL;

COMMIT;

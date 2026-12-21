-- Password recovery hardening (steps 21-25): password history for
-- reuse refusal, and an audit outbox the atomic reset completion
-- appends to in the same transaction.
--
-- Until now a reset could set the same password again (no history
-- existed), and a reset with zero live sessions produced no audit
-- event at all. History rows hold ONLY scrypt password hashes —
-- never plaintext, never a recovery token. Outbox rows hold only
-- the outcome, the account (when attributable) and hashes of the
-- email/IP — never a raw email, raw IP, token or password.
-- No mail provider is implied by this migration; delivery stays
-- honestly not_configured until one is wired.
BEGIN;

CREATE TABLE identity_password_history (
  id            TEXT PRIMARY KEY,
  -- Monotonic insertion order: newest-first reads and depth
  -- trimming must not depend on timestamps (one transaction, one
  -- stamp) or random ids.
  seq           BIGINT GENERATED ALWAYS AS IDENTITY,
  account_id    TEXT NOT NULL
                REFERENCES identity_accounts(id) ON DELETE CASCADE,
  -- Same scrypt$<n>$<r>$<p>$<salt>$<derived> shape the core
  -- writes, with bounded parameters and length so a weak or
  -- absurdly expensive hash cannot be planted in history.
  password_hash TEXT NOT NULL
                CHECK (password_hash ~ '^scrypt\$(1024|2048|4096|8192|16384|32768|65536|131072|262144|524288|1048576)\$([1-9]|[12][0-9]|3[0-2])\$([1-9]|1[0-6])\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$'),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Salts are random per hash, so a duplicate row is a replayed
  -- insert, never a legitimate second entry.
  UNIQUE (account_id, password_hash)
);
-- Newest-first history reads and depth trimming per account.
CREATE UNIQUE INDEX identity_password_history_account_seq_idx
  ON identity_password_history (account_id, seq DESC);

CREATE TABLE identity_recovery_events (
  id                    TEXT PRIMARY KEY,
  -- Null when the attempt could not be attributed to an account
  -- (unknown or malformed email); the row still records the event
  -- without inventing an owner.
  account_id            TEXT
                        REFERENCES identity_accounts(id) ON DELETE SET NULL,
  outcome               TEXT NOT NULL CHECK (outcome IN (
                          'requested', 'request_suppressed',
                          'mail_not_configured', 'mail_enqueue_failed',
                          'consume_failed', 'password_reused',
                          'completed', 'notification_failed')),
  email_hash            TEXT CHECK (email_hash IS NULL OR email_hash ~ '^[0-9a-f]{64}$'),
  ip_hash               TEXT CHECK (ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{64}$'),
  revoked_session_count INTEGER CHECK (
                          revoked_session_count IS NULL
                          OR revoked_session_count >= 0),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A completion always states how many sessions it revoked
  -- (zero included); other outcomes never carry a count.
  CHECK ((outcome = 'completed') = (revoked_session_count IS NOT NULL))
);
CREATE INDEX identity_recovery_events_account_idx
  ON identity_recovery_events (account_id, created_at DESC)
  WHERE account_id IS NOT NULL;
CREATE INDEX identity_recovery_events_outcome_idx
  ON identity_recovery_events (outcome, created_at DESC);
-- Retention pruning (coordinator's scheduled job) scans by age.
CREATE INDEX identity_recovery_events_created_idx
  ON identity_recovery_events (created_at);

COMMIT;

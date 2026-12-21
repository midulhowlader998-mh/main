-- Earning ledger (steps 416-420): earning_ledger_transactions,
-- earning_ledger_entries, earning_ledger_adjustments,
-- earning_ledger_audit. The spec names (ledger_accounts,
-- ledger_entries, ledger_transactions) carry the earning_ prefix
-- because the earning core beside this submodule owns
-- earning_ledger_entries (single-entry) and the wallet module owns
-- wallet_ledger_*; accounts here are a fixed chart (account_code
-- CHECK), not rows, so no balance can ever be stored on an account —
-- every balance is recomputed from entries. Every row carries
-- tenant_id; composite (tenant_id, id) foreign keys make cross-tenant
-- references impossible, RLS is forced with no permissive policy for
-- the app role (service sets app.tenant_id and the Coordinator adds
-- the scoped policy when wiring). Transactions and entries are
-- append-only (trigger rejects UPDATE/DELETE for every role), a
-- deferred constraint trigger proves debit sum = credit sum per
-- transaction at commit, the source event is unique per tenant, and
-- the hash chain columns let reconciliation detect tampering.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE earning_ledger_transactions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  seq BIGINT NOT NULL CHECK (seq >= 1),
  kind TEXT NOT NULL CHECK (kind IN (
    'sale','hold_release','refund','payout_debit','adjustment','reversal')),
  -- No entry without a source event: all three are mandatory.
  source_type TEXT NOT NULL CHECK (char_length(source_type) BETWEEN 1 AND 60),
  source_id TEXT NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 200),
  source_event_id TEXT NOT NULL
    CHECK (char_length(source_event_id) BETWEEN 1 AND 200),
  policy_version TEXT CHECK (char_length(policy_version) BETWEEN 1 AND 60),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  creator_id TEXT,
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  related_tx_id UUID,
  reverses_tx_id UUID,
  hold_until TIMESTAMPTZ,
  fx_from_currency TEXT CHECK (fx_from_currency ~ '^[A-Z]{3}$'),
  fx_original_minor BIGINT CHECK (fx_original_minor >= 1),
  fx_rate_numerator BIGINT CHECK (fx_rate_numerator >= 1),
  fx_rate_denominator BIGINT CHECK (fx_rate_denominator >= 1),
  fx_rate_source TEXT CHECK (char_length(fx_rate_source) BETWEEN 1 AND 200),
  reason_code TEXT CHECK (char_length(reason_code) BETWEEN 1 AND 60),
  fingerprint TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, seq),
  UNIQUE (tenant_id, source_type, source_id, source_event_id),
  UNIQUE (tenant_id, reverses_tx_id),
  -- Money-moving kinds always name the fee/adjustment policy version
  -- they were posted under; old entries keep their old version.
  CHECK (kind NOT IN ('sale','refund','adjustment')
    OR policy_version IS NOT NULL),
  CHECK (kind <> 'sale' OR creator_id IS NOT NULL),
  CHECK (kind <> 'reversal' OR reverses_tx_id IS NOT NULL),
  -- FX is all-or-nothing, rate source included.
  CHECK ((fx_from_currency IS NULL) = (fx_original_minor IS NULL)
    AND (fx_from_currency IS NULL) = (fx_rate_numerator IS NULL)
    AND (fx_from_currency IS NULL) = (fx_rate_denominator IS NULL)
    AND (fx_from_currency IS NULL) = (fx_rate_source IS NULL)),
  FOREIGN KEY (tenant_id, related_tx_id)
    REFERENCES earning_ledger_transactions (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_tx_id)
    REFERENCES earning_ledger_transactions (tenant_id, id)
);

CREATE TABLE earning_ledger_entries_v2 (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  tx_id UUID NOT NULL,
  account_code TEXT NOT NULL CHECK (account_code IN (
    'payment_clearing','creator_held','creator_available','platform_fee',
    'affiliate_held','affiliate_available','refund_clearing',
    'payout_clearing','adjustment_clearing')),
  owner_id TEXT,
  debit_minor BIGINT NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor BIGINT NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Exactly one side carries the amount; amounts are integer minor
  -- units, never floats, never zero lines.
  CHECK ((debit_minor > 0) <> (credit_minor > 0)),
  -- Owner accounts always name their owner; clearing/fee accounts
  -- never do, so platform money cannot be dressed as a creator's.
  CHECK ((account_code IN ('creator_held','creator_available',
      'affiliate_held','affiliate_available')) = (owner_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, tx_id)
    REFERENCES earning_ledger_transactions (tenant_id, id)
);
CREATE INDEX earning_ledger_entries_v2_owner_idx
  ON earning_ledger_entries_v2 (tenant_id, owner_id, currency, created_at);
CREATE INDEX earning_ledger_entries_v2_tx_idx
  ON earning_ledger_entries_v2 (tenant_id, tx_id);

-- Balanced proof at commit: every transaction's debits equal its
-- credits and at least one line exists. Deferred so lines can be
-- inserted in any order inside the posting transaction.
CREATE FUNCTION earning_ledger_assert_balanced() RETURNS trigger AS $$
DECLARE
  debit_total BIGINT;
  credit_total BIGINT;
  line_count INT;
BEGIN
  SELECT COALESCE(SUM(debit_minor),0), COALESCE(SUM(credit_minor),0),
         COUNT(*)
    INTO debit_total, credit_total, line_count
    FROM earning_ledger_entries_v2
   WHERE tenant_id = NEW.tenant_id AND tx_id = NEW.id;
  IF line_count < 2 OR debit_total <> credit_total OR debit_total < 1 THEN
    RAISE EXCEPTION 'earning ledger transaction % is not balanced', NEW.id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER earning_ledger_balanced
  AFTER INSERT ON earning_ledger_transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION earning_ledger_assert_balanced();

-- Append-only: posted history cannot be edited or deleted by any
-- role; corrections are new reversing transactions.
CREATE FUNCTION earning_ledger_forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'earning ledger rows are append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER earning_ledger_tx_append_only
  BEFORE UPDATE OR DELETE ON earning_ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION earning_ledger_forbid_mutation();
CREATE TRIGGER earning_ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON earning_ledger_entries_v2
  FOR EACH ROW EXECUTE FUNCTION earning_ledger_forbid_mutation();

CREATE TABLE earning_ledger_adjustments (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  direction TEXT NOT NULL CHECK (direction IN ('credit','debit')),
  reason_code TEXT NOT NULL CHECK (reason_code IN (
    'correction','chargeback','policy','goodwill','other')),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  source_type TEXT NOT NULL CHECK (char_length(source_type) BETWEEN 1 AND 60),
  source_id TEXT NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 200),
  policy_version TEXT NOT NULL
    CHECK (char_length(policy_version) BETWEEN 1 AND 60),
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  proposed_by TEXT NOT NULL,
  decided_by TEXT,
  tx_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Two-person rule in the database too: proposer never decides.
  CHECK (decided_by IS NULL OR decided_by <> proposed_by),
  CHECK (status <> 'approved' OR (decided_by IS NOT NULL AND tx_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, tx_id)
    REFERENCES earning_ledger_transactions (tenant_id, id)
);

CREATE TABLE earning_ledger_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE TRIGGER earning_ledger_audit_append_only
  BEFORE UPDATE OR DELETE ON earning_ledger_audit
  FOR EACH ROW EXECUTE FUNCTION earning_ledger_forbid_mutation();

ALTER TABLE earning_ledger_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE earning_ledger_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE earning_ledger_entries_v2 ENABLE ROW LEVEL SECURITY;
ALTER TABLE earning_ledger_entries_v2 FORCE ROW LEVEL SECURITY;
ALTER TABLE earning_ledger_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE earning_ledger_adjustments FORCE ROW LEVEL SECURITY;
ALTER TABLE earning_ledger_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE earning_ledger_audit FORCE ROW LEVEL SECURITY;

COMMIT;

-- Wallet module schema (PostgreSQL). Owner: wallet module only.
-- Rules: tenant_id on every tenant table + RLS (ADR-004), integer minor
-- units only (architecture 03), append-only double-entry ledger (ADR-003),
-- idempotency keys unique per tenant (ADR-009). Money movement runs in ONE
-- DB transaction with SELECT ... FOR UPDATE on the wallet rows (ADR-008);
-- the service's in-process lock is the local-dev stand-in for that.
-- Apply order: after identity/tenancy tables exist (account/tenant ids are
-- opaque text here on purpose so this module has no hard FK into theirs).

BEGIN;

CREATE TABLE wallet_accounts (
  id                text PRIMARY KEY,
  tenant_id         text NOT NULL,
  owner_account_id  text NOT NULL,
  currency          char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status            text NOT NULL CHECK (status IN ('pending_provider','active','frozen','closed')),
  kyc_tier          smallint NOT NULL DEFAULT 0 CHECK (kyc_tier BETWEEN 0 AND 3),
  provider_ref      text,
  per_transaction_minor bigint NOT NULL CHECK (per_transaction_minor >= 0),
  daily_outgoing_minor  bigint NOT NULL CHECK (daily_outgoing_minor >= 0),
  min_kyc_tier_to_send  smallint NOT NULL DEFAULT 1 CHECK (min_kyc_tier_to_send BETWEEN 0 AND 3),
  freeze_reason     text,
  appeal_path       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- An active wallet must have a licensed provider behind it. No fake active.
  CHECK (status <> 'active' OR provider_ref IS NOT NULL),
  CHECK (status <> 'frozen' OR (freeze_reason IS NOT NULL AND appeal_path IS NOT NULL))
);
-- One live wallet per owner per currency per tenant.
CREATE UNIQUE INDEX wallet_accounts_one_live
  ON wallet_accounts (tenant_id, owner_account_id, currency)
  WHERE status <> 'closed';
CREATE INDEX wallet_accounts_tenant_owner ON wallet_accounts (tenant_id, owner_account_id);

CREATE TABLE wallet_ledger_transactions (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  kind            text NOT NULL CHECK (kind IN (
                    'topup','transfer','escrow_hold','escrow_release','escrow_refund',
                    'payout_hold','payout_settle','payout_release',
                    'points_earn','points_spend','reversal')),
  idempotency_key text NOT NULL,
  payload_hash    text NOT NULL,
  external_ref    text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE wallet_ledger_entries (
  id             text PRIMARY KEY,
  transaction_id text NOT NULL REFERENCES wallet_ledger_transactions(id),
  tenant_id      text NOT NULL,
  account        text NOT NULL,  -- wallet:<id>:available|held|points, system:*
  direction      text NOT NULL CHECK (direction IN ('debit','credit')),
  amount_minor   bigint NOT NULL CHECK (amount_minor > 0),
  currency       char(3) NOT NULL,  -- ISO code, or 'PTS' for the points ledger
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wallet_ledger_entries_account ON wallet_ledger_entries (tenant_id, account, created_at);
CREATE INDEX wallet_ledger_entries_tx ON wallet_ledger_entries (transaction_id);

-- Ledger is append-only: corrections are new reversal transactions.
CREATE OR REPLACE FUNCTION wallet_ledger_no_mutate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'wallet ledger is append-only; post a reversal transaction';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER wallet_ledger_entries_no_update
  BEFORE UPDATE OR DELETE ON wallet_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION wallet_ledger_no_mutate();
CREATE TRIGGER wallet_ledger_transactions_no_update
  BEFORE UPDATE OR DELETE ON wallet_ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION wallet_ledger_no_mutate();

CREATE TABLE wallet_topups (
  id                        text PRIMARY KEY,
  tenant_id                 text NOT NULL,
  wallet_id                 text NOT NULL REFERENCES wallet_accounts(id),
  amount_minor              bigint NOT NULL CHECK (amount_minor > 0),
  currency                  char(3) NOT NULL,
  status                    text NOT NULL CHECK (status IN ('pending_confirmation','confirmed','failed','expired')),
  provider_confirmation_ref text,
  ledger_transaction_id     text REFERENCES wallet_ledger_transactions(id),
  idempotency_key           text NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (status <> 'confirmed' OR (provider_confirmation_ref IS NOT NULL AND ledger_transaction_id IS NOT NULL))
);

CREATE TABLE wallet_escrow_holds (
  id               text PRIMARY KEY,
  tenant_id        text NOT NULL,
  buyer_wallet_id  text NOT NULL REFERENCES wallet_accounts(id),
  seller_wallet_id text NOT NULL REFERENCES wallet_accounts(id),
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  currency         char(3) NOT NULL,
  status           text NOT NULL CHECK (status IN ('held','released','refunded','disputed')),
  reference        text NOT NULL,
  idempotency_key  text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (buyer_wallet_id <> seller_wallet_id)
);

CREATE TABLE wallet_payouts (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  wallet_id       text NOT NULL REFERENCES wallet_accounts(id),
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  currency        char(3) NOT NULL,
  status          text NOT NULL CHECK (status IN ('requested','settled','failed','rejected')),
  destination_ref text NOT NULL,  -- masked descriptor only, never raw account numbers
  provider_ref    text,
  failure_reason  text,
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (status <> 'settled' OR provider_ref IS NOT NULL)
);

-- Row-level tenant isolation. The app sets app.tenant_id per request
-- transaction; without it, no rows are visible (deny, never guess).
ALTER TABLE wallet_accounts            ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_ledger_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_ledger_entries      ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_topups              ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_escrow_holds        ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_payouts             ENABLE ROW LEVEL SECURITY;

CREATE POLICY wallet_tenant_isolation ON wallet_accounts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY wallet_tenant_isolation ON wallet_ledger_transactions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY wallet_tenant_isolation ON wallet_ledger_entries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY wallet_tenant_isolation ON wallet_topups
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY wallet_tenant_isolation ON wallet_escrow_holds
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY wallet_tenant_isolation ON wallet_payouts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;

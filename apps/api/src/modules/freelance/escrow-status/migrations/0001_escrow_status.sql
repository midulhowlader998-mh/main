-- Steps 441-445 escrow-status submodule. Schedule names are escrow_holds,
-- escrow_events and ledger_entries; physically prefixed
-- freelance_escrow_status_* to avoid colliding with tables other modules
-- already own. NOT applied to any live database by this change.
-- Honesty in SQL too: held money requires a provider reference, and a
-- not_connected escrow cannot carry funded/released/refunded amounts.

CREATE TABLE freelance_escrow_status_escrows (
  tenant_id       text NOT NULL,
  id              text NOT NULL,
  contract_id     text NOT NULL,
  buyer_id        text NOT NULL,
  freelancer_id   text NOT NULL,
  total_minor     bigint NOT NULL CHECK (total_minor > 0),
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fee_bps         integer NOT NULL CHECK (fee_bps BETWEEN 0 AND 5000),
  fee_payer       text NOT NULL CHECK (fee_payer IN ('freelancer','buyer')),
  release_terms   jsonb NOT NULL,
  provider_status text NOT NULL CHECK (provider_status IN ('not_connected','connected')),
  provider_id     text,
  snapshot_hash   text NOT NULL,
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  cancelled       boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, contract_id),
  CHECK (buyer_id <> freelancer_id),
  CHECK ((provider_status = 'connected') = (provider_id IS NOT NULL))
);

CREATE TABLE freelance_escrow_status_milestones (
  tenant_id       text NOT NULL,
  escrow_id       text NOT NULL,
  id              text NOT NULL,
  position        integer NOT NULL CHECK (position >= 1),
  title_bn        text,
  title_en        text,
  amount_minor    bigint NOT NULL CHECK (amount_minor > 0),
  funded_minor    bigint NOT NULL DEFAULT 0 CHECK (funded_minor >= 0),
  released_minor  bigint NOT NULL DEFAULT 0 CHECK (released_minor >= 0),
  refunded_minor  bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  fee_taken_minor bigint NOT NULL DEFAULT 0 CHECK (fee_taken_minor >= 0),
  provider_ref    text,
  workflow        text NOT NULL DEFAULT 'in_progress'
                    CHECK (workflow IN ('in_progress','delivered','approved')),
  dispute_reason  text CHECK (dispute_reason IN
                    ('not_delivered','quality','scope','buyer_unresponsive',
                     'freelancer_unresponsive','payment_issue','other')),
  PRIMARY KEY (tenant_id, escrow_id, id),
  UNIQUE (tenant_id, escrow_id, position),
  FOREIGN KEY (tenant_id, escrow_id)
    REFERENCES freelance_escrow_status_escrows (tenant_id, id),
  CHECK (funded_minor <= amount_minor),
  CHECK (released_minor + refunded_minor <= funded_minor),
  -- Money is held only with provider proof.
  CHECK (funded_minor = 0 OR provider_ref IS NOT NULL),
  CHECK (released_minor = 0 OR provider_ref IS NOT NULL),
  CHECK (refunded_minor = 0 OR provider_ref IS NOT NULL)
);

-- Milestone amounts must sum to the escrow total, enforced at commit time.
CREATE OR REPLACE FUNCTION freelance_escrow_status_milestone_sum() RETURNS trigger AS $$
DECLARE total bigint; summed bigint;
BEGIN
  SELECT total_minor INTO total FROM freelance_escrow_status_escrows
   WHERE tenant_id = NEW.tenant_id AND id = NEW.escrow_id;
  SELECT COALESCE(SUM(amount_minor), 0) INTO summed
    FROM freelance_escrow_status_milestones
   WHERE tenant_id = NEW.tenant_id AND escrow_id = NEW.escrow_id;
  IF summed <> total THEN
    RAISE EXCEPTION 'milestone sum % <> escrow total %', summed, total;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER freelance_escrow_status_milestone_sum_trg
  AFTER INSERT OR UPDATE ON freelance_escrow_status_milestones
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION freelance_escrow_status_milestone_sum();

-- Append-only balanced ledger lines; escrow money is a liability, only the
-- explicit fee line reaches platform_fee_revenue.
CREATE TABLE freelance_escrow_status_ledger_entries (
  tenant_id    text NOT NULL,
  seq          bigint NOT NULL,
  tx_id        text NOT NULL,
  escrow_id    text NOT NULL,
  milestone_id text NOT NULL,
  kind         text NOT NULL,
  provider_ref text NOT NULL,
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  account      text NOT NULL CHECK (account IN
                 ('buyer_funding_clearing','escrow_liability','escrow_fee_prepaid',
                  'freelancer_payable','platform_fee_revenue','buyer_refund_payable')),
  debit_minor  bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq),
  FOREIGN KEY (tenant_id, escrow_id, milestone_id)
    REFERENCES freelance_escrow_status_milestones (tenant_id, escrow_id, id),
  CHECK ((debit_minor > 0) <> (credit_minor > 0))
);
CREATE OR REPLACE FUNCTION freelance_escrow_status_ledger_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'escrow ledger entries are append-only';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER freelance_escrow_status_ledger_no_update
  BEFORE UPDATE OR DELETE ON freelance_escrow_status_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION freelance_escrow_status_ledger_immutable();

-- Append-only audit/events with bn/en messages; never evidence/note text.
CREATE TABLE freelance_escrow_status_events (
  tenant_id    text NOT NULL,
  seq          bigint NOT NULL,
  escrow_id    text NOT NULL,
  contract_id  text NOT NULL,
  milestone_id text,
  action       text NOT NULL,
  actor_id     text NOT NULL,
  message_bn   text NOT NULL,
  message_en   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);

CREATE TABLE freelance_escrow_status_idempotency (
  tenant_id    text NOT NULL,
  actor_id     text NOT NULL,
  escrow_id    text NOT NULL,
  milestone_id text NOT NULL,
  action       text NOT NULL,
  idem_key     text NOT NULL,
  fingerprint  text NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, escrow_id, milestone_id, action, idem_key)
);

ALTER TABLE freelance_escrow_status_escrows ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_escrows FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_milestones FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_ledger_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_events FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_escrow_status_idempotency FORCE ROW LEVEL SECURITY;

-- Host sets app.tenant_id per request; policies bind every row to it.
CREATE POLICY tenant_isolation ON freelance_escrow_status_escrows
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON freelance_escrow_status_milestones
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON freelance_escrow_status_ledger_entries
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON freelance_escrow_status_events
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON freelance_escrow_status_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true));

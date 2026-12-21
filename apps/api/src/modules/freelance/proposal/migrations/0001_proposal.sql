-- Steps 436-440 proposal submodule. Prefixed names: the freelance core
-- already owns its own tables; these are the proposal topic's tables
-- (schedule: proposals, proposal_milestones, proposal_events).
-- NOT applied to any live database by this change.

CREATE TABLE freelance_proposals (
  tenant_id        text NOT NULL,
  id               text NOT NULL,
  job_id           text NOT NULL,
  job_owner_id     text NOT NULL,
  proposer_id      text NOT NULL,
  state            text NOT NULL CHECK (state IN
                     ('submitted','in_discussion','accepted','rejected','withdrawn','expired')),
  version          integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  cover_bn         text,
  cover_en         text,
  total_minor      bigint NOT NULL CHECK (total_minor > 0),
  currency         text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  delivery_days    integer NOT NULL CHECK (delivery_days BETWEEN 1 AND 365),
  revisions        integer NOT NULL DEFAULT 0 CHECK (revisions BETWEEN 0 AND 20),
  proof_refs       text[] NOT NULL DEFAULT '{}',
  proof_status     text NOT NULL CHECK (proof_status IN ('none','unverified_no_port','verified_by_port')),
  rejection_reason text CHECK (rejection_reason IN
                     ('price','fit','timeline','experience','gig_filled','other')),
  contract_id      text,
  expires_at       timestamptz,
  submitted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (cover_bn IS NOT NULL OR cover_en IS NOT NULL),
  CHECK (proposer_id <> job_owner_id),
  CHECK ((state = 'accepted') = (contract_id IS NOT NULL))
);
-- One live proposal per proposer per job; one accepted proposal per job.
CREATE UNIQUE INDEX freelance_proposals_one_live
  ON freelance_proposals (tenant_id, job_id, proposer_id)
  WHERE state IN ('submitted','in_discussion');
CREATE UNIQUE INDEX freelance_proposals_one_accepted
  ON freelance_proposals (tenant_id, job_id) WHERE state = 'accepted';

CREATE TABLE freelance_proposal_milestones (
  tenant_id   text NOT NULL,
  proposal_id text NOT NULL,
  position    integer NOT NULL CHECK (position >= 1),
  title_bn    text,
  title_en    text,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  PRIMARY KEY (tenant_id, proposal_id, position),
  FOREIGN KEY (tenant_id, proposal_id)
    REFERENCES freelance_proposals (tenant_id, id),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL)
);

-- Milestone sum must equal the proposal total, enforced at commit time.
CREATE OR REPLACE FUNCTION freelance_proposal_milestone_sum() RETURNS trigger AS $$
DECLARE total bigint; summed bigint;
BEGIN
  SELECT total_minor INTO total FROM freelance_proposals
   WHERE tenant_id = NEW.tenant_id AND id = NEW.proposal_id;
  SELECT COALESCE(SUM(amount_minor), 0) INTO summed
    FROM freelance_proposal_milestones
   WHERE tenant_id = NEW.tenant_id AND proposal_id = NEW.proposal_id;
  IF summed <> total THEN
    RAISE EXCEPTION 'milestone sum % <> proposal total %', summed, total;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER freelance_proposal_milestone_sum_trg
  AFTER INSERT OR UPDATE ON freelance_proposal_milestones
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION freelance_proposal_milestone_sum();

-- Immutable contract snapshot created only after a confirmed escrow hold.
CREATE TABLE freelance_proposal_contracts (
  tenant_id         text NOT NULL,
  id                text NOT NULL,
  job_id            text NOT NULL,
  proposal_id       text NOT NULL,
  buyer_id          text NOT NULL,
  freelancer_id     text NOT NULL,
  total_minor       bigint NOT NULL CHECK (total_minor > 0),
  currency          text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fee_bps           integer NOT NULL CHECK (fee_bps BETWEEN 0 AND 5000),
  fee_payer         text NOT NULL CHECK (fee_payer IN ('freelancer','buyer')),
  fee_minor         bigint NOT NULL CHECK (fee_minor >= 0),
  escrow_ref        text NOT NULL,
  escrow_held_minor bigint NOT NULL CHECK (escrow_held_minor > 0),
  snapshot          jsonb NOT NULL,
  snapshot_hash     text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, escrow_ref),
  CHECK (buyer_id <> freelancer_id)
);

-- Append-only audit/events with bn/en messages; never cover/contact text.
CREATE TABLE freelance_proposal_events (
  tenant_id   text NOT NULL,
  seq         bigint NOT NULL,
  proposal_id text NOT NULL,
  job_id      text NOT NULL,
  action      text NOT NULL,
  actor_id    text NOT NULL,
  message_bn  text NOT NULL,
  message_en  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);

CREATE TABLE freelance_proposal_idempotency (
  tenant_id   text NOT NULL,
  actor_id    text NOT NULL,
  idem_key    text NOT NULL,
  proposal_id text NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, idem_key)
);

ALTER TABLE freelance_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposals FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposal_milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposal_milestones FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposal_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposal_contracts FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposal_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposal_events FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposal_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_proposal_idempotency FORCE ROW LEVEL SECURITY;

-- Host sets app.tenant_id per request; policies bind every row to it.
CREATE POLICY tenant_isolation ON freelance_proposals
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON freelance_proposal_milestones
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON freelance_proposal_contracts
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON freelance_proposal_events
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON freelance_proposal_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true));

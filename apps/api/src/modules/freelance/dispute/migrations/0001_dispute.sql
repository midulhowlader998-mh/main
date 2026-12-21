-- Steps 446-450 dispute submodule. Prefixed names: the freelance core owns
-- its own tables; these are the dispute topic's tables (schedule:
-- disputes, dispute_evidence, dispute_decisions).
-- NOT applied to any live database by this change.

CREATE TABLE freelance_disputes (
  tenant_id          text NOT NULL,
  id                 text NOT NULL,
  contract_id        text NOT NULL,
  buyer_id           text NOT NULL,
  freelancer_id      text NOT NULL,
  opened_by          text NOT NULL,
  respondent_id      text NOT NULL,
  reason_code        text NOT NULL CHECK (reason_code IN
                       ('non_delivery','quality','partial_delivery',
                        'refund_request','scope_disagreement','other')),
  state              text NOT NULL CHECK (state IN
                       ('awaiting_response','evidence_open','under_review',
                        'decided_pending_execution','executed','appealed',
                        'withdrawal_pending_unfreeze','withdrawn')),
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  escrow_ref         text NOT NULL,
  escrow_held_minor  bigint NOT NULL CHECK (escrow_held_minor > 0),
  currency           text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  decider_id         text,
  appeal_decider_id  text,
  execution_status   text NOT NULL DEFAULT 'not_decided' CHECK (execution_status IN
                       ('not_decided','pending_execution','blocked_no_provider',
                        'provider_failed','provider_mismatch',
                        'suspended_by_appeal','executed')),
  settlement_ref     text,
  no_response_declared boolean NOT NULL DEFAULT false,
  opened_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (buyer_id <> freelancer_id),
  CHECK (opened_by IN (buyer_id, freelancer_id)),
  CHECK (respondent_id IN (buyer_id, freelancer_id) AND respondent_id <> opened_by),
  -- Neutral decider: never a party; appeal decider differs from decider.
  CHECK (decider_id IS NULL OR decider_id NOT IN (buyer_id, freelancer_id)),
  CHECK (appeal_decider_id IS NULL
         OR (appeal_decider_id NOT IN (buyer_id, freelancer_id)
             AND appeal_decider_id IS DISTINCT FROM decider_id)),
  CHECK ((state = 'executed') = (settlement_ref IS NOT NULL))
);
-- One active dispute per contract; settled escrow cannot be re-disputed.
CREATE UNIQUE INDEX freelance_disputes_one_active
  ON freelance_disputes (tenant_id, contract_id)
  WHERE state IN ('awaiting_response','evidence_open','under_review',
                  'decided_pending_execution','appealed',
                  'withdrawal_pending_unfreeze');
CREATE UNIQUE INDEX freelance_disputes_one_executed_per_escrow
  ON freelance_disputes (tenant_id, contract_id, escrow_ref)
  WHERE state = 'executed';

CREATE TABLE freelance_dispute_evidence (
  tenant_id     text NOT NULL,
  dispute_id    text NOT NULL,
  id            text NOT NULL,
  submitted_by  text NOT NULL,
  kind          text NOT NULL CHECK (kind IN
                  ('statement','file','message_ref','delivery_ref')),
  visibility    text NOT NULL DEFAULT 'shared'
                  CHECK (visibility IN ('shared','decider_only')),
  statement_bn  text,
  statement_en  text,
  file_ref      text CHECK (file_ref IS NULL OR file_ref ~ '^[A-Za-z0-9_-]{1,128}$'),
  mime_type     text CHECK (mime_type IS NULL OR mime_type IN
                  ('application/pdf','image/png','image/jpeg','image/webp',
                   'text/plain','audio/mpeg','audio/ogg','video/mp4')),
  size_bytes    bigint CHECK (size_bytes IS NULL OR size_bytes > 0),
  sha256        text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  scan_status   text NOT NULL CHECK (scan_status IN
                  ('not_a_file','quarantined_unscanned','clean')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dispute_id, id),
  FOREIGN KEY (tenant_id, dispute_id)
    REFERENCES freelance_disputes (tenant_id, id),
  CHECK (kind <> 'file' OR (file_ref IS NOT NULL AND mime_type IS NOT NULL
                            AND size_bytes IS NOT NULL))
);

CREATE TABLE freelance_dispute_decisions (
  tenant_id                text NOT NULL,
  dispute_id               text NOT NULL,
  id                       text NOT NULL,
  decided_by               text NOT NULL,
  outcome                  text NOT NULL CHECK (outcome IN
                             ('full_release','full_refund','split','mutual_agreement')),
  buyer_refund_minor       bigint NOT NULL CHECK (buyer_refund_minor >= 0),
  freelancer_release_minor bigint NOT NULL CHECK (freelancer_release_minor >= 0),
  fee_minor                bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  fee_payer                text NOT NULL CHECK (fee_payer IN
                             ('buyer','freelancer','platform','none')),
  escrow_held_minor        bigint NOT NULL CHECK (escrow_held_minor > 0),
  currency                 text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rationale_bn             text NOT NULL,
  rationale_en             text NOT NULL,
  cited_evidence_ids       text[] NOT NULL CHECK (cardinality(cited_evidence_ids) >= 1),
  is_final                 boolean NOT NULL DEFAULT false,
  superseded_decision_id   text,
  snapshot_hash            text NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  decided_at               timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dispute_id, id),
  FOREIGN KEY (tenant_id, dispute_id)
    REFERENCES freelance_disputes (tenant_id, id),
  -- The split always accounts for the whole frozen escrow amount.
  CHECK (buyer_refund_minor + freelancer_release_minor + fee_minor = escrow_held_minor),
  CHECK (outcome <> 'full_release' OR buyer_refund_minor = 0),
  CHECK (outcome <> 'full_refund' OR freelancer_release_minor = 0),
  CHECK (outcome <> 'split'
         OR (buyer_refund_minor > 0 AND freelancer_release_minor > 0)),
  CHECK (fee_minor = 0 OR fee_payer <> 'none')
);
-- One live (non-superseded) decision per dispute.
CREATE UNIQUE INDEX freelance_dispute_decisions_one_live
  ON freelance_dispute_decisions (tenant_id, dispute_id)
  WHERE superseded_decision_id IS NULL;

CREATE TABLE freelance_dispute_appeals (
  tenant_id     text NOT NULL,
  dispute_id    text NOT NULL,
  id            text NOT NULL,
  appellant_id  text NOT NULL,
  decision_id   text NOT NULL,
  grounds_bn    text NOT NULL,
  grounds_en    text NOT NULL,
  status        text NOT NULL CHECK (status IN ('open','upheld','overturned')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dispute_id, id),
  FOREIGN KEY (tenant_id, dispute_id)
    REFERENCES freelance_disputes (tenant_id, id)
);
CREATE UNIQUE INDEX freelance_dispute_appeals_one_per_decision
  ON freelance_dispute_appeals (tenant_id, dispute_id, decision_id);

CREATE TABLE freelance_dispute_events (
  tenant_id   text NOT NULL,
  dispute_id  text NOT NULL,
  seq         bigint NOT NULL,
  action      text NOT NULL,
  actor_id    text NOT NULL,
  message_bn  text NOT NULL,
  message_en  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dispute_id, seq),
  FOREIGN KEY (tenant_id, dispute_id)
    REFERENCES freelance_disputes (tenant_id, id)
);

CREATE TABLE freelance_dispute_idempotency (
  tenant_id  text NOT NULL,
  actor_id   text NOT NULL,
  key        text NOT NULL,
  dispute_id text NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, key),
  FOREIGN KEY (tenant_id, dispute_id)
    REFERENCES freelance_disputes (tenant_id, id)
);

-- Tenant isolation at the database layer, not only in service code.
ALTER TABLE freelance_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_disputes FORCE ROW LEVEL SECURITY;
CREATE POLICY freelance_disputes_tenant ON freelance_disputes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE freelance_dispute_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_dispute_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY freelance_dispute_evidence_tenant ON freelance_dispute_evidence
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE freelance_dispute_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_dispute_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY freelance_dispute_decisions_tenant ON freelance_dispute_decisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE freelance_dispute_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_dispute_appeals FORCE ROW LEVEL SECURITY;
CREATE POLICY freelance_dispute_appeals_tenant ON freelance_dispute_appeals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE freelance_dispute_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_dispute_events FORCE ROW LEVEL SECURITY;
CREATE POLICY freelance_dispute_events_tenant ON freelance_dispute_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE freelance_dispute_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_dispute_idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY freelance_dispute_idempotency_tenant ON freelance_dispute_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

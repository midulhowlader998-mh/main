-- Fraud prevention (steps 511-515). Privacy minimisation in schema:
-- subject is a tenant-scoped SHA-256 hash; signals are an enumerated
-- code + coarse bucket + declared source. There is deliberately no
-- column for raw IP, email, phone, card data, device fingerprint,
-- precise location or content, and no decision/action value for a
-- ban, account closure or fund seizure -- automated punishment is
-- unrepresentable, not merely discouraged.
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE risk_rules (
  version             integer PRIMARY KEY CHECK (version >= 1),
  challenge_threshold integer NOT NULL CHECK (challenge_threshold BETWEEN 5 AND 100),
  hold_threshold      integer NOT NULL CHECK (hold_threshold BETWEEN 5 AND 100),
  weights             jsonb NOT NULL,
  updated_by          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (challenge_threshold < hold_threshold)
);

CREATE TABLE risk_assessments (
  id              text PRIMARY KEY,
  tenant_id       uuid NOT NULL,
  subject_hash    text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  subject_type    text NOT NULL
    CHECK (subject_type IN ('account','buyer','seller','registration_attempt')),
  action_type     text NOT NULL
    CHECK (action_type IN ('registration','payment_attempt',
      'coupon_redemption','purchase','payout_request','reputation_event')),
  decision        text NOT NULL
    CHECK (decision IN ('allow','step_up_challenge','hold_for_review')),
  status          text NOT NULL
    CHECK (status IN ('closed_allow','challenge_required','pending_review',
      'released','upheld_hold','escalated','appeal_upheld')),
  score           integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  rule_version    integer NOT NULL REFERENCES risk_rules (version),
  idempotency_key text NOT NULL,
  signals_purged  boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, id)
);
CREATE INDEX risk_assessments_queue_idx
  ON risk_assessments (tenant_id, status, created_at);

CREATE TABLE risk_signals (
  assessment_id text NOT NULL,
  tenant_id     uuid NOT NULL,
  code          text NOT NULL CHECK (code IN (
    'mass_registration_velocity','payment_failure_velocity',
    'coupon_redemption_velocity','self_dealing_pattern',
    'reputation_ring_pattern','refund_chargeback_pattern',
    'repeated_challenge_failure','contact_pattern_risk',
    'new_account_high_value_action','shared_network_density')),
  bucket        text NOT NULL CHECK (bucket IN ('low','elevated','high')),
  source        text NOT NULL CHECK (source IN ('registration','payments',
    'coupons','ledger','reputation','challenge','contact_verification',
    'network_aggregate')),
  excluded_reason text CHECK (excluded_reason IN
    ('provider_outage','shared_network_explained')),
  PRIMARY KEY (assessment_id, code),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES risk_assessments (tenant_id, id)
);

-- Actions taken on an assessment: challenge/review/appeal outcomes
-- only. No permanent-punishment action value exists.
CREATE TABLE risk_actions (
  id            text PRIMARY KEY,
  assessment_id text NOT NULL,
  tenant_id     uuid NOT NULL,
  action        text NOT NULL CHECK (action IN ('challenge_passed',
    'challenge_failed','release','uphold_hold','escalate')),
  actor_id      text NOT NULL,
  reason_code   text CHECK (reason_code IN ('evidence_confirmed',
    'insufficient_evidence','subject_verified','provider_outage',
    'shared_network_explained','duplicate_or_error','needs_specialist')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES risk_assessments (tenant_id, id)
);

CREATE TABLE risk_reviews (
  id            text PRIMARY KEY,
  assessment_id text NOT NULL,
  tenant_id     uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('review','appeal')),
  outcome       text CHECK (outcome IN ('release','uphold_hold','escalate')),
  reason_code   text NOT NULL CHECK (reason_code IN ('evidence_confirmed',
    'insufficient_evidence','subject_verified','provider_outage',
    'shared_network_explained','duplicate_or_error','needs_specialist')),
  evidence_codes text[] NOT NULL DEFAULT '{}',
  reviewer_id   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  -- Upholding a hold requires stated evidence, in SQL as in service.
  CHECK (outcome IS DISTINCT FROM 'uphold_hold'
    OR cardinality(evidence_codes) >= 1),
  FOREIGN KEY (tenant_id, assessment_id)
    REFERENCES risk_assessments (tenant_id, id)
);

-- RLS: risk data is service/platform data. No permissive policy for
-- the app role under FORCE -- a tenant session can read neither its
-- own raw signals nor another tenant's rows; reviewer/subject access
-- goes through the service role + API checks (tenant-bound reviewer,
-- subject sees only generic state + appeal path).
ALTER TABLE risk_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE risk_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_assessments FORCE ROW LEVEL SECURITY;
ALTER TABLE risk_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_signals FORCE ROW LEVEL SECURITY;
ALTER TABLE risk_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_actions FORCE ROW LEVEL SECURITY;
ALTER TABLE risk_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_reviews FORCE ROW LEVEL SECURITY;

COMMIT;

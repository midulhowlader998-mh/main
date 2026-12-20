-- Freelance (digital services only): gigs, proposals, contracts, escrow
-- milestones, disputes. PostgreSQL. Mirrors service.js: same statuses,
-- digital-only category allowlist, integer-minor money (no float columns),
-- milestone plan/contract totals, exact dispute splits. Escrow references
-- and ledger rows are records/instructions for the parent payment system;
-- this schema does not itself collect or pay money.
BEGIN;

CREATE TABLE freelance_gigs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('service','request')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 5 AND 120),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 20 AND 5000),
  -- Fixed digital-service allowlist; physical work has no category.
  category TEXT NOT NULL CHECK (category IN (
    'software-development','web-design','mobile-app-development',
    'graphic-design','logo-and-branding','ui-ux-design',
    'writing-and-translation','copywriting','digital-marketing',
    'seo-and-content-strategy','social-media-management',
    'video-and-animation','audio-and-music','voice-over-remote',
    'data-and-ai','data-entry-and-research','cybersecurity-remote',
    'ecommerce-setup','online-tutoring','course-creation',
    'business-consulting-remote','virtual-assistance',
    'accounting-and-finance-remote','legal-documents-remote')),
  skills TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) BETWEEN 1 AND 15),
  languages TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(languages) <= 10),
  delivery_mode TEXT NOT NULL DEFAULT 'digital' CHECK (delivery_mode = 'digital'),
  -- service: starting price; request: budget cap. Integer minor units.
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  delivery_days INT NOT NULL CHECK (delivery_days BETWEEN 1 AND 365),
  revisions_included INT NOT NULL DEFAULT 2 CHECK (revisions_included BETWEEN 0 AND 20),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','published','paused','filled','closed','expired','archived')),
  expires_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  closed_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX freelance_gigs_owner_idx ON freelance_gigs (owner_id, status);
CREATE INDEX freelance_gigs_discovery_idx ON freelance_gigs (status, kind, category, published_at DESC)
  WHERE status = 'published';

CREATE TABLE freelance_proposals (
  id TEXT PRIMARY KEY,
  gig_id TEXT NOT NULL REFERENCES freelance_gigs(id) ON DELETE RESTRICT,
  proposer_id TEXT NOT NULL,
  cover_letter TEXT NOT NULL CHECK (char_length(cover_letter) BETWEEN 20 AND 5000),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  delivery_days INT NOT NULL CHECK (delivery_days BETWEEN 1 AND 365),
  revisions_included INT NOT NULL DEFAULT 2 CHECK (revisions_included BETWEEN 0 AND 20),
  -- [{seq,title,amountMinor,dueInDays}]; amounts must sum to amount_minor
  -- (enforced in service.js; a trigger can mirror it when wired to a DB).
  milestone_plan JSONB NOT NULL CHECK (jsonb_typeof(milestone_plan) = 'array'
    AND jsonb_array_length(milestone_plan) BETWEEN 1 AND 20),
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN (
    'submitted','accepted','rejected','withdrawn','expired')),
  rejection_reason TEXT,
  contract_id TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One live proposal per proposer per gig.
CREATE UNIQUE INDEX freelance_proposals_one_live_idx
  ON freelance_proposals (gig_id, proposer_id) WHERE status = 'submitted';
CREATE INDEX freelance_proposals_gig_idx ON freelance_proposals (gig_id, status, created_at);
CREATE INDEX freelance_proposals_proposer_idx ON freelance_proposals (proposer_id, status);

CREATE TABLE freelance_contracts (
  id TEXT PRIMARY KEY,
  gig_id TEXT NOT NULL REFERENCES freelance_gigs(id) ON DELETE RESTRICT,
  proposal_id TEXT NOT NULL UNIQUE REFERENCES freelance_proposals(id) ON DELETE RESTRICT,
  client_id TEXT NOT NULL,
  freelancer_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  total_minor BIGINT NOT NULL CHECK (total_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  delivery_days INT NOT NULL CHECK (delivery_days BETWEEN 1 AND 365),
  revisions_included INT NOT NULL DEFAULT 2 CHECK (revisions_included BETWEEN 0 AND 20),
  platform_fee_bps INT NOT NULL CHECK (platform_fee_bps BETWEEN 0 AND 5000),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN (
    'active','disputed','completed','cancelled')),
  outcome TEXT CHECK (outcome IN (
    'completed','completed_with_refund','completed_all_refunded',
    'cancelled_by_mutual_agreement')),
  cancel_requested_by TEXT,
  cancel_reason TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (client_id <> freelancer_id),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);
CREATE INDEX freelance_contracts_client_idx ON freelance_contracts (client_id, status);
CREATE INDEX freelance_contracts_freelancer_idx ON freelance_contracts (freelancer_id, status);
ALTER TABLE freelance_proposals
  ADD CONSTRAINT freelance_proposals_contract_fk
  FOREIGN KEY (contract_id) REFERENCES freelance_contracts(id) ON DELETE RESTRICT;

CREATE TABLE freelance_milestones (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES freelance_contracts(id) ON DELETE RESTRICT,
  seq INT NOT NULL CHECK (seq >= 1),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 3 AND 120),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  due_in_days INT CHECK (due_in_days BETWEEN 1 AND 365),
  status TEXT NOT NULL DEFAULT 'pending_funding' CHECK (status IN (
    'pending_funding','funded','in_progress','submitted','revision_requested',
    'approved','disputed','resolved_released','resolved_refunded',
    'resolved_split','cancelled')),
  -- External escrow reference from the parent payment system; unique so one
  -- escrow hold can never fund two milestones. NULL until funded.
  escrow_ref TEXT UNIQUE,
  funded_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  deliverable_note TEXT,
  deliverable_url TEXT CHECK (deliverable_url LIKE 'https://%'),
  deliverable_file_ref TEXT,
  submitted_at TIMESTAMPTZ,
  submission_count INT NOT NULL DEFAULT 0 CHECK (submission_count >= 0),
  revision_count INT NOT NULL DEFAULT 0 CHECK (revision_count >= 0),
  revision_reason TEXT,
  approved_at TIMESTAMPTZ,
  auto_approved BOOLEAN NOT NULL DEFAULT FALSE,
  released_gross_minor BIGINT NOT NULL DEFAULT 0 CHECK (released_gross_minor >= 0),
  refunded_minor BIGINT NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (contract_id, seq),
  -- Released + refunded can never exceed the escrowed milestone amount.
  CHECK (released_gross_minor + refunded_minor <= amount_minor),
  CHECK ((escrow_ref IS NULL) = (funded_at IS NULL)),
  CHECK (status NOT IN ('submitted','revision_requested','approved') OR submitted_at IS NOT NULL),
  CHECK (status <> 'approved' OR (approved_at IS NOT NULL AND released_gross_minor = amount_minor))
);
CREATE INDEX freelance_milestones_contract_idx ON freelance_milestones (contract_id, seq);

CREATE TABLE freelance_disputes (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL REFERENCES freelance_contracts(id) ON DELETE RESTRICT,
  milestone_id TEXT NOT NULL REFERENCES freelance_milestones(id) ON DELETE RESTRICT,
  opened_by TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'work_not_delivered','work_not_as_described','quality_issue',
    'missed_deadline','client_unresponsive','freelancer_unresponsive',
    'scope_disagreement','other')),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 20 AND 5000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN (
    'open','under_review','resolved','withdrawn')),
  milestone_status_before TEXT NOT NULL CHECK (milestone_status_before IN (
    'funded','in_progress','submitted','revision_requested')),
  outcome TEXT CHECK (outcome IN ('release_to_freelancer','refund_to_client','split')),
  freelancer_share_bps INT CHECK (freelancer_share_bps BETWEEN 0 AND 10000),
  resolution JSONB,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
  CHECK (status <> 'resolved' OR (outcome IS NOT NULL AND freelancer_share_bps IS NOT NULL)),
  CHECK (outcome <> 'split' OR freelancer_share_bps BETWEEN 1 AND 9999),
  CHECK (outcome <> 'release_to_freelancer' OR freelancer_share_bps = 10000),
  CHECK (outcome <> 'refund_to_client' OR freelancer_share_bps = 0)
);
-- At most one live dispute per milestone (escrow freezes exactly once).
CREATE UNIQUE INDEX freelance_disputes_one_live_idx
  ON freelance_disputes (milestone_id) WHERE status IN ('open','under_review');
CREATE INDEX freelance_disputes_contract_idx ON freelance_disputes (contract_id, status);

CREATE TABLE freelance_dispute_evidence (
  id TEXT PRIMARY KEY,
  dispute_id TEXT NOT NULL REFERENCES freelance_disputes(id) ON DELETE RESTRICT,
  submitted_by TEXT NOT NULL,
  note TEXT NOT NULL CHECK (char_length(note) BETWEEN 3 AND 2000),
  url TEXT CHECK (url LIKE 'https://%'),
  file_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX freelance_evidence_dispute_idx ON freelance_dispute_evidence (dispute_id, created_at);

-- Append-only release/refund/fee instructions for the parent payment system.
-- status 'recorded' means instructed, NOT paid; execution state belongs to
-- payments/wallet. Zero-amount entries are never written.
CREATE TABLE freelance_ledger_entries (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN (
    'milestone_release','platform_fee','milestone_refund',
    'dispute_release','dispute_refund')),
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status = 'recorded'),
  contract_id TEXT NOT NULL REFERENCES freelance_contracts(id) ON DELETE RESTRICT,
  milestone_id TEXT REFERENCES freelance_milestones(id) ON DELETE RESTRICT,
  dispute_id TEXT REFERENCES freelance_disputes(id) ON DELETE RESTRICT,
  party_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX freelance_ledger_contract_idx ON freelance_ledger_entries (contract_id, created_at);
CREATE INDEX freelance_ledger_party_idx ON freelance_ledger_entries (party_id, currency);

CREATE TABLE freelance_audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN (
    'gig','proposal','contract','milestone','dispute','freelance')),
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX freelance_audit_entity_idx ON freelance_audit_log (entity_id, created_at);

CREATE TABLE freelance_kill_switch (
  flag TEXT PRIMARY KEY CHECK (flag IN
    ('module','gigCreation','proposals','contracts','milestones','disputes')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  changed_by TEXT,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;

-- Creator publishing, earnings and payouts (digital only). PostgreSQL.
-- Mirrors service.js: same statuses, kind/category allowlists, integer-minor
-- money (no float columns), exact fee splits. Earnings/payout rows are
-- records and instructions for the parent payment system; this schema does
-- not itself collect or pay money, and a payout row may reach 'paid' only
-- with a provider confirmation reference (enforced below and in service.js).
BEGIN;

CREATE TABLE creator_profiles (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  -- Handles are permanent and never recycled, even after closing.
  handle TEXT NOT NULL UNIQUE CHECK (handle ~ '^[a-z0-9][a-z0-9_-]{2,29}$'),
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 80),
  bio TEXT CHECK (bio IS NULL OR char_length(bio) <= 1000),
  categories TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(categories) <= 5),
  languages TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(languages) <= 10),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','active','suspended','closed')),
  payout_eligibility TEXT NOT NULL DEFAULT 'not_verified'
    CHECK (payout_eligibility IN ('not_verified','verified','rejected')),
  payout_eligibility_ref TEXT,
  payout_eligibility_reason TEXT,
  suspended_reason TEXT,
  closed_reason TEXT,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (payout_eligibility <> 'verified' OR payout_eligibility_ref IS NOT NULL),
  CHECK (payout_eligibility <> 'rejected' OR payout_eligibility_reason IS NOT NULL),
  CHECK (status <> 'suspended' OR suspended_reason IS NOT NULL),
  CHECK (status <> 'closed' OR closed_reason IS NOT NULL)
);
-- One identity, one live creator profile.
CREATE UNIQUE INDEX creator_profiles_one_live_per_owner
  ON creator_profiles (owner_id) WHERE status <> 'closed';
CREATE INDEX creator_profiles_discovery_idx
  ON creator_profiles (status, handle) WHERE status = 'active';

CREATE TABLE creator_tiers (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES creator_profiles(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  description TEXT CHECK (description IS NULL OR char_length(description) <= 1000),
  price_minor BIGINT NOT NULL CHECK (price_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  interval TEXT NOT NULL CHECK (interval IN ('monthly','yearly')),
  benefits TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(benefits) <= 20),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','active','paused','archived')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX creator_tiers_profile_idx ON creator_tiers (profile_id, status);

CREATE TABLE creator_contents (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES creator_profiles(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN (
    'article','video','audio','podcast-episode','ebook','course-lesson',
    'digital-download','template','software','image-set','live-session-recording')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  summary TEXT CHECK (summary IS NULL OR char_length(summary) <= 1000),
  -- Body behind a reference or inline text; metadata queries must never
  -- select these for paid/members content without a verified entitlement.
  body_ref TEXT CHECK (body_ref IS NULL OR body_ref LIKE 'https://%'),
  body_text TEXT CHECK (body_text IS NULL OR char_length(body_text) <= 200000),
  category TEXT NOT NULL CHECK (category IN (
    'education','language-learning','programming','design','writing','music',
    'video','photography-digital','business','finance-education',
    'health-education','science','history','religion-and-culture','comedy',
    'news-and-commentary','technology','art-digital','cooking-education',
    'career','exam-preparation','children-education')),
  languages TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(languages) <= 10),
  tags TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 15),
  access TEXT NOT NULL DEFAULT 'free' CHECK (access IN ('free','paid','members')),
  price_minor BIGINT CHECK (price_minor IS NULL OR price_minor >= 1),
  currency TEXT CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  tier_id TEXT REFERENCES creator_tiers(id) ON DELETE RESTRICT,
  delivery_mode TEXT NOT NULL DEFAULT 'digital' CHECK (delivery_mode = 'digital'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','pending_review','published','scheduled','unpublished',
    'rejected','taken_down','archived')),
  review_status TEXT NOT NULL DEFAULT 'not_submitted'
    CHECK (review_status IN ('not_submitted','pending','approved','rejected')),
  review_reason TEXT,
  reviewed_by TEXT,
  rejected_at_version INT,
  takedown_reason TEXT,
  takedown_appeal JSONB,
  publish_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (body_ref IS NOT NULL OR body_text IS NOT NULL),
  CHECK ((access = 'paid') = (price_minor IS NOT NULL AND currency IS NOT NULL)),
  CHECK ((access = 'members') = (tier_id IS NOT NULL)),
  CHECK (status <> 'rejected' OR review_reason IS NOT NULL),
  CHECK (status <> 'taken_down' OR takedown_reason IS NOT NULL),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE INDEX creator_contents_profile_idx ON creator_contents (profile_id, status);
CREATE INDEX creator_contents_discovery_idx
  ON creator_contents (category, kind, published_at DESC) WHERE status = 'published';
CREATE INDEX creator_contents_review_idx
  ON creator_contents (created_at) WHERE status = 'pending_review';

-- Follower identities are never exposed to the creator; only counts derive.
CREATE TABLE creator_follows (
  follower_id TEXT NOT NULL,
  profile_id TEXT NOT NULL REFERENCES creator_profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, profile_id)
);
CREATE INDEX creator_follows_profile_idx ON creator_follows (profile_id);

CREATE TABLE creator_earnings (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES creator_profiles(id) ON DELETE RESTRICT,
  source_kind TEXT NOT NULL CHECK (source_kind IN (
    'content-sale','membership','tip','live-session','affiliate','bonus')),
  -- Parent-system payment reference; replayed webhooks cannot double-credit.
  source_ref TEXT NOT NULL UNIQUE CHECK (char_length(source_ref) BETWEEN 3 AND 200),
  content_id TEXT REFERENCES creator_contents(id) ON DELETE RESTRICT,
  tier_id TEXT REFERENCES creator_tiers(id) ON DELETE RESTRICT,
  gross_minor BIGINT NOT NULL CHECK (gross_minor >= 1),
  fee_bps INT NOT NULL CHECK (fee_bps BETWEEN 0 AND 5000),
  fee_minor BIGINT NOT NULL CHECK (fee_minor >= 0),
  net_minor BIGINT NOT NULL CHECK (net_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'pending_hold'
    CHECK (status IN ('pending_hold','available','paid_out','reversed')),
  available_at TIMESTAMPTZ NOT NULL,
  reversed_minor BIGINT NOT NULL DEFAULT 0 CHECK (reversed_minor >= 0),
  allocated_minor BIGINT NOT NULL DEFAULT 0 CHECK (allocated_minor >= 0),
  paid_out_minor BIGINT NOT NULL DEFAULT 0 CHECK (paid_out_minor >= 0),
  settled_cover_minor BIGINT NOT NULL DEFAULT 0 CHECK (settled_cover_minor >= 0),
  reversals JSONB NOT NULL DEFAULT '[]'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (fee_minor + net_minor = gross_minor),
  CHECK (reversed_minor <= net_minor),
  CHECK (allocated_minor <= net_minor - reversed_minor),
  CHECK (paid_out_minor + settled_cover_minor <= allocated_minor)
);
CREATE INDEX creator_earnings_profile_idx
  ON creator_earnings (profile_id, currency, status, available_at);
CREATE INDEX creator_earnings_release_idx
  ON creator_earnings (available_at) WHERE status = 'pending_hold';

-- Tokenised destinations only; raw account/card numbers never land here.
CREATE TABLE creator_payout_methods (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES creator_profiles(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('bank','mobile-banking','wallet')),
  destination_ref TEXT NOT NULL CHECK (char_length(destination_ref) BETWEEN 3 AND 200),
  label TEXT CHECK (label IS NULL OR char_length(label) <= 80),
  last4 TEXT CHECK (last4 IS NULL OR last4 ~ '^[0-9]{2,4}$'),
  status TEXT NOT NULL DEFAULT 'pending_verification'
    CHECK (status IN ('pending_verification','verified','rejected','disabled')),
  verification_ref TEXT,
  rejection_reason TEXT,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'verified' OR verification_ref IS NOT NULL),
  CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL)
);
CREATE UNIQUE INDEX creator_payout_methods_destination_idx
  ON creator_payout_methods (profile_id, destination_ref) WHERE status <> 'disabled';
CREATE INDEX creator_payout_methods_profile_idx ON creator_payout_methods (profile_id, status);

CREATE TABLE creator_payouts (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES creator_profiles(id) ON DELETE RESTRICT,
  method_id TEXT NOT NULL REFERENCES creator_payout_methods(id) ON DELETE RESTRICT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  -- requested -> approved -> processing -> paid | failed;
  -- requested/approved -> rejected | cancelled (reservation released).
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN (
    'requested','approved','processing','paid','failed','rejected','cancelled')),
  debit_cover_minor BIGINT NOT NULL DEFAULT 0 CHECK (debit_cover_minor >= 0),
  approved_by TEXT,
  rejected_reason TEXT,
  cancelled_by TEXT,
  provider_ref TEXT,
  processing_started_at TIMESTAMPTZ,
  confirmation_ref TEXT,
  paid_at TIMESTAMPTZ,
  failure_reason TEXT,
  provider_failure_ref TEXT,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (profile_id, idempotency_key),
  -- Honest payout states, enforced in the schema too: processing needs a
  -- provider reference; paid needs provider confirmation + timestamp and
  -- can never be reached without having been processing.
  CHECK (status NOT IN ('processing','paid') OR provider_ref IS NOT NULL),
  CHECK (status NOT IN ('processing','paid') OR processing_started_at IS NOT NULL),
  CHECK (status <> 'paid' OR (confirmation_ref IS NOT NULL AND paid_at IS NOT NULL)),
  CHECK (status <> 'failed' OR failure_reason IS NOT NULL),
  CHECK (status <> 'rejected' OR rejected_reason IS NOT NULL)
);
CREATE UNIQUE INDEX creator_payouts_provider_ref_idx
  ON creator_payouts (provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX creator_payouts_profile_idx ON creator_payouts (profile_id, status, created_at DESC);
CREATE INDEX creator_payouts_stuck_idx
  ON creator_payouts (processing_started_at) WHERE status = 'processing';

-- Every reserved minor unit is traceable to an earning and releasable.
CREATE TABLE creator_payout_allocations (
  payout_id TEXT NOT NULL REFERENCES creator_payouts(id) ON DELETE RESTRICT,
  earning_id TEXT NOT NULL REFERENCES creator_earnings(id) ON DELETE RESTRICT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved','released','settled')),
  paid_out_minor BIGINT CHECK (paid_out_minor IS NULL OR paid_out_minor >= 0),
  debit_cover_minor BIGINT CHECK (debit_cover_minor IS NULL OR debit_cover_minor >= 0),
  PRIMARY KEY (payout_id, earning_id),
  CHECK (status <> 'settled'
    OR paid_out_minor + debit_cover_minor = amount_minor)
);
CREATE INDEX creator_payout_allocations_earning_idx
  ON creator_payout_allocations (earning_id, status);

-- Refund/chargeback after payout: open debit against future earnings.
CREATE TABLE creator_debits (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES creator_profiles(id) ON DELETE RESTRICT,
  earning_id TEXT NOT NULL REFERENCES creator_earnings(id) ON DELETE RESTRICT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason TEXT NOT NULL,
  reversal_ref TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX creator_debits_profile_idx ON creator_debits (profile_id, currency, created_at);

CREATE TABLE creator_audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN (
    'profile','tier','content','earning','payout_method','payout','creator')),
  entity_id TEXT NOT NULL,
  profile_id TEXT REFERENCES creator_profiles(id) ON DELETE RESTRICT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX creator_audit_profile_idx ON creator_audit_log (profile_id, created_at);
CREATE INDEX creator_audit_entity_idx ON creator_audit_log (entity_id, created_at);

CREATE TABLE creator_kill_switch (
  flag TEXT PRIMARY KEY CHECK (flag IN
    ('module','publishing','memberships','earnings','payouts','follows')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  changed_by TEXT,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;

-- Steps 206-210: institution onboarding wizard. Drafts, step
-- progress, subdomain claims (held names stay claimed), admin
-- assignments and a hash-chained audit. Coordinator wires FKs to
-- accounts/tenants in sequence; account ids are text here so this
-- migration is disjoint. RLS forced, no permissive app policy:
-- access goes through the service until tenant wiring lands.
CREATE TABLE institution_onboarding_drafts (
  id text PRIMARY KEY,
  owner_account_id text NOT NULL,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed')),
  publication_status text NOT NULL DEFAULT 'unpublished'
    CHECK (publication_status IN ('unpublished', 'published')),
  type text CHECK (type IN ('kindergarten', 'primary_school',
    'school', 'college', 'school_and_college', 'madrasa',
    'university', 'polytechnic', 'coaching', 'custom')),
  name text, name_bn text,
  country text, district text,
  eiin text CHECK (eiin IS NULL OR eiin ~ '^[0-9]{4,10}$'),
  -- EIIN is a claim until a verification port proves it.
  eiin_status text NOT NULL DEFAULT 'unverified'
    CHECK (eiin_status IN ('unverified', 'verified')),
  eiin_evidence_ref text,
  subdomain text,
  structure_counts jsonb,
  child_safety_acknowledged boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  idempotency_key text NOT NULL,
  fingerprint text NOT NULL,
  completed_at timestamptz, published_at timestamptz,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_account_id, idempotency_key),
  -- Publication is impossible before completion, in the DB too.
  CHECK (publication_status <> 'published' OR status = 'completed'),
  CHECK (eiin_status <> 'verified' OR eiin IS NOT NULL)
);
-- A verified EIIN belongs to exactly one institution.
CREATE UNIQUE INDEX institution_onboarding_verified_eiin
  ON institution_onboarding_drafts (eiin)
  WHERE eiin_status = 'verified';

CREATE TABLE institution_onboarding_steps (
  onboarding_id text NOT NULL
    REFERENCES institution_onboarding_drafts (id) ON DELETE RESTRICT,
  step text NOT NULL CHECK (step IN ('profile', 'subdomain',
    'structure', 'admin', 'website')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'pending_acceptance', 'done')),
  completed_at timestamptz,
  PRIMARY KEY (onboarding_id, step)
);

CREATE TABLE institution_subdomain_claims (
  subdomain text PRIMARY KEY
    CHECK (subdomain ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  onboarding_id text NOT NULL
    REFERENCES institution_onboarding_drafts (id) ON DELETE RESTRICT,
  -- 'held' = a previous name kept forever so nobody inherits it.
  status text NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'held')),
  claimed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE institution_admin_assignments (
  onboarding_id text NOT NULL
    REFERENCES institution_onboarding_drafts (id) ON DELETE RESTRICT,
  account_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'admin')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'superseded')),
  designated_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  PRIMARY KEY (onboarding_id, account_id, role)
);

CREATE TABLE institution_onboarding_audit (
  seq bigint PRIMARY KEY,
  onboarding_id text NOT NULL
    REFERENCES institution_onboarding_drafts (id) ON DELETE RESTRICT,
  actor_id text NOT NULL,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash text NOT NULL,
  hash text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE institution_onboarding_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_onboarding_drafts FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_onboarding_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_onboarding_steps FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_subdomain_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_subdomain_claims FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_admin_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_admin_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_onboarding_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_onboarding_audit FORCE ROW LEVEL SECURITY;

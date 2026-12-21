-- Creator profile (steps 406-410): creator_profile_profiles,
-- creator_profile_skills, creator_profile_verifications,
-- creator_profile_slug_history, creator_profile_audit,
-- creator_profile_idempotency. The spec names (creator_profiles,
-- creator_skills, creator_verifications) carry the creator_profile_
-- prefix because the creator core beside this submodule already owns
-- creator_profiles (earnings/payouts) — a second table of that name
-- would collide. Privacy by absence: no email, phone, payout, income,
-- follower-count, sales-count or rating columns exist, so private
-- contact details and fake counts cannot be stored here at all.
-- Verification badges exist only as approved verification rows whose
-- port_reference records the host verification port's confirmation.
-- Every row carries tenant_id; composite (tenant_id, id) foreign
-- keys make cross-tenant references impossible, RLS is forced with
-- no permissive policy for the app role (service sets app.tenant_id
-- and the Coordinator adds the scoped policy when wiring). Slug
-- uniqueness is per tenant; slug history and audit are append-only.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE creator_profile_profiles (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  slug TEXT CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,59}$'),
  display_name_bn TEXT CHECK (char_length(display_name_bn) BETWEEN 1 AND 120),
  display_name_en TEXT CHECK (char_length(display_name_en) BETWEEN 1 AND 120),
  headline_bn TEXT CHECK (char_length(headline_bn) BETWEEN 1 AND 160),
  headline_en TEXT CHECK (char_length(headline_en) BETWEEN 1 AND 160),
  bio_bn TEXT CHECK (char_length(bio_bn) BETWEEN 1 AND 2000),
  bio_en TEXT CHECK (char_length(bio_en) BETWEEN 1 AND 2000),
  avatar_ref TEXT CHECK (char_length(avatar_ref) <= 500),
  cover_ref TEXT CHECK (char_length(cover_ref) <= 500),
  languages TEXT[] NOT NULL DEFAULT '{}',
  area_bn TEXT CHECK (char_length(area_bn) <= 80),
  area_en TEXT CHECK (char_length(area_en) <= 80),
  links JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(links) = 'array' AND jsonb_array_length(links) <= 5),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','published','hidden','suspended')),
  suspension_reason TEXT CHECK (char_length(suspension_reason) <= 500),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, owner_id),
  -- Publish gate pinned in the database too: a published profile
  -- always has slug, bn+en name/headline/bio (skills checked by the
  -- service, which owns the child rows).
  CHECK (status <> 'published' OR (
    slug IS NOT NULL AND display_name_bn IS NOT NULL AND
    display_name_en IS NOT NULL AND headline_bn IS NOT NULL AND
    headline_en IS NOT NULL AND bio_bn IS NOT NULL AND
    bio_en IS NOT NULL))
);
CREATE UNIQUE INDEX creator_profile_slug_per_tenant
  ON creator_profile_profiles (tenant_id, slug) WHERE slug IS NOT NULL;

CREATE TABLE creator_profile_skills (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  profile_id UUID NOT NULL,
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 80),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 80),
  position INT NOT NULL CHECK (position BETWEEN 0 AND 19),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, profile_id, position),
  FOREIGN KEY (tenant_id, profile_id)
    REFERENCES creator_profile_profiles (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE creator_profile_verifications (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  profile_id UUID NOT NULL,
  level TEXT NOT NULL CHECK (level IN (
    'identity','organization','qualification')),
  evidence_ref TEXT NOT NULL CHECK (char_length(evidence_ref) <= 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending','approved','rejected','revoked')),
  decision_reason TEXT CHECK (char_length(decision_reason) <= 500),
  decided_by TEXT,
  port_reference TEXT CHECK (char_length(port_reference) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, profile_id)
    REFERENCES creator_profile_profiles (tenant_id, id) ON DELETE RESTRICT,
  -- An approved badge must carry the verification port's reference;
  -- a rejected/revoked decision must carry a reason.
  CHECK (status <> 'approved' OR port_reference IS NOT NULL),
  CHECK (status NOT IN ('rejected','revoked') OR decision_reason IS NOT NULL)
);
CREATE UNIQUE INDEX creator_profile_one_live_verification
  ON creator_profile_verifications (tenant_id, profile_id, level)
  WHERE status IN ('pending','approved');

CREATE TABLE creator_profile_slug_history (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  profile_id UUID NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,59}$'),
  quarantine_until TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, profile_id)
    REFERENCES creator_profile_profiles (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX creator_profile_slug_history_lookup
  ON creator_profile_slug_history (tenant_id, slug);

CREATE TABLE creator_profile_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE creator_profile_idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, idempotency_key)
);

ALTER TABLE creator_profile_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_skills FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_verifications FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_slug_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_slug_history FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE creator_profile_idempotency FORCE ROW LEVEL SECURITY;

COMMIT;

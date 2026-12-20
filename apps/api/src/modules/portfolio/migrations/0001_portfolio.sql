-- Portfolio + CV + public site. PostgreSQL. Mirrors service.js: same
-- statuses, provenance rule (verified provenance requires a non-owner
-- verifier + evidence), contact-private-by-default, one active portfolio
-- per owner, slugs never reused, immutable publish snapshots with content
-- hash. The snapshot JSONB is the only thing the public site/CV may read.
BEGIN;

CREATE TABLE portfolios (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE
    CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$' AND slug NOT LIKE '%--%'),
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 80),
  headline TEXT CHECK (char_length(headline) <= 160),
  bio TEXT CHECK (char_length(bio) <= 3000),
  location_text TEXT CHECK (char_length(location_text) <= 120),
  avatar_file_ref TEXT,
  -- Contact is private by default; show_* is explicit per-field opt-in and
  -- only takes public effect inside a published snapshot.
  contact_email TEXT CHECK (contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  contact_phone TEXT,
  show_email BOOLEAN NOT NULL DEFAULT FALSE,
  show_phone BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (NOT show_email OR contact_email IS NOT NULL),
  CHECK (NOT show_phone OR contact_phone IS NOT NULL),
  links JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(links) = 'array' AND jsonb_array_length(links) <= 10),
  theme TEXT NOT NULL DEFAULT 'minimal'
    CHECK (theme IN ('minimal','classic','modern','academic','creative')),
  sections JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sections) = 'array'),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','unpublished','suspended','archived')),
  publish_version INT NOT NULL DEFAULT 0 CHECK (publish_version >= 0),
  first_published_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  suspension_reason TEXT,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One active (non-archived) portfolio per owner; slug UNIQUE above keeps
-- archived slugs reserved forever (no impersonation by re-registration).
CREATE UNIQUE INDEX portfolios_one_active_per_owner_idx
  ON portfolios (owner_id) WHERE status <> 'archived';
CREATE INDEX portfolios_public_idx ON portfolios (status, slug) WHERE status = 'published';

-- Immutable publish snapshots: one row per publish version, never updated.
CREATE TABLE portfolio_publish_snapshots (
  portfolio_id TEXT NOT NULL REFERENCES portfolios(id) ON DELETE RESTRICT,
  publish_version INT NOT NULL CHECK (publish_version >= 1),
  content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  content JSONB NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  published_by TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (portfolio_id, publish_version)
);

CREATE TABLE portfolio_projects (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$' AND slug NOT LIKE '%--%'),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 3 AND 140),
  summary TEXT CHECK (char_length(summary) <= 300),
  description TEXT CHECK (char_length(description) <= 8000),
  role TEXT CHECK (char_length(role) <= 120),
  skills TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) <= 20),
  live_url TEXT CHECK (live_url LIKE 'https://%'),
  repo_url TEXT CHECK (repo_url LIKE 'https://%'),
  media JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(media) = 'array' AND jsonb_array_length(media) <= 10),
  start_date DATE,
  end_date DATE,
  current BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (NOT current OR end_date IS NULL),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
  featured BOOLEAN NOT NULL DEFAULT FALSE,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  sort_order INT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  -- A published project must carry a summary and at least one skill.
  CHECK (status <> 'published' OR (summary IS NOT NULL AND cardinality(skills) >= 1)),
  provenance TEXT NOT NULL DEFAULT 'self_reported'
    CHECK (provenance IN ('self_reported','platform_verified','institution_confirmed')),
  verified_by TEXT,
  verified_at TIMESTAMPTZ,
  evidence_ref TEXT,
  -- Verified provenance requires a non-owner verifier with evidence.
  CHECK (provenance = 'self_reported'
    OR (verified_by IS NOT NULL AND verified_by <> owner_id
        AND verified_at IS NOT NULL AND evidence_ref IS NOT NULL)),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX portfolio_projects_slug_idx
  ON portfolio_projects (portfolio_id, slug) WHERE status <> 'archived';
CREATE INDEX portfolio_projects_portfolio_idx
  ON portfolio_projects (portfolio_id, status, visibility, sort_order);

CREATE TABLE portfolio_cv_entries (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'experience','education','certification','award',
    'publication','language','volunteering','course')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 160),
  organization TEXT CHECK (char_length(organization) <= 160),
  location_text TEXT CHECK (char_length(location_text) <= 120),
  description TEXT CHECK (char_length(description) <= 4000),
  highlights TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(highlights) <= 20),
  level TEXT CHECK (char_length(level) <= 40),
  CHECK (type <> 'language' OR level IS NOT NULL),
  credential_id TEXT,
  credential_url TEXT CHECK (credential_url LIKE 'https://%'),
  start_date DATE,
  end_date DATE,
  current BOOLEAN NOT NULL DEFAULT FALSE,
  expires_date DATE,
  CHECK (NOT current OR end_date IS NULL),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
  CHECK (expires_date IS NULL OR type = 'certification'),
  CHECK (expires_date IS NULL OR start_date IS NULL OR expires_date >= start_date),
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  sort_order INT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  provenance TEXT NOT NULL DEFAULT 'self_reported'
    CHECK (provenance IN ('self_reported','platform_verified','institution_confirmed')),
  verified_by TEXT,
  verified_at TIMESTAMPTZ,
  evidence_ref TEXT,
  CHECK (provenance = 'self_reported'
    OR (verified_by IS NOT NULL AND verified_by <> owner_id
        AND verified_at IS NOT NULL AND evidence_ref IS NOT NULL)),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX portfolio_cv_portfolio_idx
  ON portfolio_cv_entries (portfolio_id, status, visibility, type, sort_order);

CREATE TABLE portfolio_skills (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9+#.-]{0,39}$'),
  level TEXT NOT NULL DEFAULT 'intermediate'
    CHECK (level IN ('beginner','intermediate','advanced','expert')),
  years_experience INT CHECK (years_experience BETWEEN 0 AND 60),
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  provenance TEXT NOT NULL DEFAULT 'self_reported'
    CHECK (provenance IN ('self_reported','platform_verified','institution_confirmed')),
  verified_by TEXT,
  verified_at TIMESTAMPTZ,
  evidence_ref TEXT,
  CHECK (provenance = 'self_reported'
    OR (verified_by IS NOT NULL AND verified_by <> owner_id
        AND verified_at IS NOT NULL AND evidence_ref IS NOT NULL)),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (portfolio_id, name)
);

CREATE TABLE portfolio_reports (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(id) ON DELETE RESTRICT,
  reporter_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'false_claim','impersonation','copyright','spam','harassment','other')),
  detail TEXT NOT NULL CHECK (char_length(detail) BETWEEN 10 AND 2000),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','dismissed','actioned','withdrawn')),
  resolution TEXT,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One open report per reporter per portfolio.
CREATE UNIQUE INDEX portfolio_reports_one_open_idx
  ON portfolio_reports (portfolio_id, reporter_id) WHERE status = 'open';
CREATE INDEX portfolio_reports_queue_idx ON portfolio_reports (status, created_at);

CREATE TABLE portfolio_audit_log (
  id TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios(id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}',
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX portfolio_audit_portfolio_idx ON portfolio_audit_log (portfolio_id, at);

COMMIT;

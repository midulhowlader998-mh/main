-- Rate limit (steps 141-145): editable rules + abuse records beside
-- the existing shared rate_limit_buckets counter table (created by
-- packages/db/migrations/0001_db_roles_grants.sql; re-asserted here
-- with IF NOT EXISTS, same shape, so order does not break).
-- Bucket keys and abuse subjects are SHA-256 hashes: raw IPs, emails,
-- account ids and queries never land in these tables.
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key   text NOT NULL CHECK (bucket_key ~ '^[0-9a-f]{64}$'),
  window_start timestamptz NOT NULL,
  hit_count    integer NOT NULL CHECK (hit_count >= 1),
  reset_at     timestamptz NOT NULL,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE TABLE rate_limit_rules (
  id           text PRIMARY KEY,
  category     text NOT NULL UNIQUE
    CHECK (category IN ('login','search','upload','payment','general')),
  limit_count  integer NOT NULL CHECK (limit_count BETWEEN 1 AND 100000),
  window_ms    integer NOT NULL CHECK (window_ms BETWEEN 1000 AND 86400000),
  ip_limit     integer NOT NULL CHECK (ip_limit BETWEEN 1 AND 100000),
  tenant_limit integer NOT NULL CHECK (tenant_limit BETWEEN 1 AND 100000),
  enabled      boolean NOT NULL DEFAULT true,
  -- Sensitive categories can never be disabled, in SQL as in service.
  CHECK (enabled OR category = 'general'),
  version      integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by   text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE abuse_events (
  id            text PRIMARY KEY,
  category      text NOT NULL
    CHECK (category IN ('login','search','upload','payment','general')),
  dimension     text NOT NULL
    CHECK (dimension IN ('subject','user','tenant','ip')),
  subject_hash  text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  tenant_id     uuid,
  denial_count  integer NOT NULL CHECK (denial_count >= 1),
  alert         boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX abuse_events_created_idx ON abuse_events (created_at);
CREATE INDEX abuse_events_tenant_idx ON abuse_events (tenant_id);

-- RLS: rules and abuse records are platform/service data. No
-- permissive policy for the app role under FORCE -- a tenant session
-- can neither read another tenant's abuse rows nor edit rules;
-- platform-admin access goes through the service role + API check.
ALTER TABLE rate_limit_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limit_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE abuse_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE abuse_events FORCE ROW LEVEL SECURITY;

COMMIT;

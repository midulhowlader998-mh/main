-- Steps 46-50: ops-added reserved names + audit.
-- The static catalog lives in code (catalog.ts, versioned); only the
-- dynamic list is stored, so there is no seeded copy to drift.
-- RLS is enabled and forced with NO app-role policy on either table:
-- the app role fails closed and only the service connection (which
-- runs name checks before any tenant context exists) reads/writes.

BEGIN;

CREATE TABLE tenant_reserved_names (
  name text PRIMARY KEY
    CHECK (name ~ '^[a-z0-9]+([-_][a-z0-9]+)*$' AND char_length(name) BETWEEN 2 AND 60),
  category text NOT NULL
    CHECK (category IN ('systemPanels','infrastructure','authSecurity','money','authority','roles','systemPaths')),
  contexts jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(contexts) = 'array'),
  added_by text NOT NULL CHECK (char_length(added_by) BETWEEN 1 AND 200),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  added_at timestamptz NOT NULL
);

CREATE TABLE tenant_reserved_names_audit (
  id text PRIMARY KEY,
  at timestamptz NOT NULL,
  actor_id text NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 200),
  action text NOT NULL CHECK (action IN ('reserved.added','reserved.removed')),
  name text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE tenant_reserved_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_reserved_names FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_reserved_names_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_reserved_names_audit FORCE ROW LEVEL SECURITY;
-- Deliberately no CREATE POLICY: app-role access fails closed.

COMMIT;

-- Data model (steps 176-180): model_registry mirrors the code-side
-- definitions (model.js) -- one row per table, one definition per
-- entity -- plus an append-only history of definition changes.
-- Definitions enter only through host-side registration with
-- validation; there is no write route. Platform-wide metadata: no
-- tenant rows live here, so no tenant_id; RLS FORCE keeps the app
-- role out entirely (service role only).
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE model_registry (
  table_name TEXT PRIMARY KEY CHECK (table_name ~ '^[a-z][a-z0-9_]{1,62}$'),
  entity TEXT NOT NULL UNIQUE CHECK (entity ~ '^[a-z][a-z0-9_]{1,62}$'),
  module TEXT NOT NULL CHECK (module ~ '^[a-z][a-z0-9_]{1,62}$'),
  scope TEXT NOT NULL CHECK (scope IN ('tenant','account','platform')),
  delete_rule TEXT NOT NULL CHECK (delete_rule IN ('soft','restrict','never')),
  append_only BOOLEAN NOT NULL DEFAULT FALSE,
  rls_enabled BOOLEAN NOT NULL DEFAULT TRUE CHECK (rls_enabled),
  definition JSONB NOT NULL,
  definition_hash TEXT NOT NULL CHECK (definition_hash ~ '^[0-9a-f]{64}$'),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Ledger/audit and append-only tables are never deleted.
  CHECK (NOT append_only OR delete_rule = 'never'),
  CHECK (table_name !~ '(ledger|audit)' OR delete_rule = 'never')
);
CREATE INDEX model_registry_module_idx ON model_registry (module);
CREATE INDEX model_registry_scope_idx ON model_registry (scope);

CREATE TABLE model_registry_history (
  id UUID PRIMARY KEY,
  table_name TEXT NOT NULL REFERENCES model_registry(table_name)
    ON DELETE RESTRICT,
  version INT NOT NULL CHECK (version >= 1),
  definition_hash TEXT NOT NULL CHECK (definition_hash ~ '^[0-9a-f]{64}$'),
  change_kind TEXT NOT NULL
    CHECK (change_kind IN ('registered','updated','rejected')),
  problems JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (table_name, version, change_kind)
);
CREATE INDEX model_registry_history_table_idx
  ON model_registry_history (table_name, created_at);

ALTER TABLE model_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE model_registry FORCE ROW LEVEL SECURITY;
ALTER TABLE model_registry_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE model_registry_history FORCE ROW LEVEL SECURITY;

COMMIT;

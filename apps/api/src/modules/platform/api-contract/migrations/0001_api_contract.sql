-- API contract (steps 171-175): registered contract versions and
-- contract-test results. Code (contract.js/service.js) is the source
-- of truth for validation, diffing and the publish gate; these tables
-- mirror it. A version is immutable: UNIQUE(version) plus the hash
-- CHECK; a change always carries version + reason. Test results are
-- tenant-scoped (tenant_id) and bound to the exact contract hash.
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE api_contract_versions (
  version TEXT PRIMARY KEY CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500),
  contract_hash TEXT NOT NULL CHECK (contract_hash ~ '^[0-9a-f]{64}$'),
  contract JSONB NOT NULL,
  endpoint_count INT NOT NULL CHECK (endpoint_count BETWEEN 1 AND 500),
  published BOOLEAN NOT NULL DEFAULT FALSE,
  registered_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
-- At most one published version at a time.
CREATE UNIQUE INDEX api_contract_versions_one_published
  ON api_contract_versions (published) WHERE published;

CREATE TABLE contract_test_results (
  id UUID PRIMARY KEY,
  version TEXT NOT NULL REFERENCES api_contract_versions(version)
    ON DELETE RESTRICT,
  contract_hash TEXT NOT NULL CHECK (contract_hash ~ '^[0-9a-f]{64}$'),
  tenant_id TEXT,
  suite TEXT NOT NULL CHECK (char_length(suite) BETWEEN 1 AND 80),
  passed INT NOT NULL CHECK (passed >= 0),
  failed INT NOT NULL CHECK (failed >= 0),
  failures JSONB NOT NULL DEFAULT '[]'::jsonb,
  run_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (passed + failed > 0)
);
CREATE INDEX contract_test_results_version_idx
  ON contract_test_results (version, created_at DESC);
CREATE INDEX contract_test_results_tenant_idx
  ON contract_test_results (tenant_id, version);

-- RLS: service-role only (no permissive policy for the app role under
-- FORCE). Contracts are read through the API (published OpenAPI or
-- role-gated developer paths), never the tables directly; tenant
-- scoping of test results is enforced in service.js and mirrored by
-- tenant_id here.
ALTER TABLE api_contract_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_contract_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE contract_test_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_test_results FORCE ROW LEVEL SECURITY;

COMMIT;

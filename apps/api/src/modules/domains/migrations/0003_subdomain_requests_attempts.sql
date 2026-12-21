-- Domains: subdomain layer (steps 41-45) idempotency + rate-limit tables.
-- Number 0003 reserved by the subdomain topic (existing max was 0002);
-- if a parallel topic took the same number, the Coordinator renumbers
-- before applying -- the reservation is declared in the design doc.
-- Slug truth stays in domains_slugs (0001); no column is added there.
-- RLS: tenant isolation like 0002. Pre-context service-role flows
-- (claim/availability/host resolution) use the BYPASSRLS connection;
-- on the app role an unset app.tenant_id matches no row (fail closed).
BEGIN;

CREATE TABLE domains_subdomain_requests (
  id TEXT PRIMARY KEY,
  actor_account_id TEXT NOT NULL CHECK (char_length(actor_account_id) BETWEEN 1 AND 200),
  tenant_id TEXT NOT NULL CHECK (char_length(tenant_id) BETWEEN 1 AND 200),
  idempotency_key TEXT NOT NULL
    CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,128}$'),
  kind TEXT NOT NULL CHECK (kind IN ('claim','rename','release')),
  -- SHA-256 hex of kind + normalized name; never the raw request.
  fingerprint TEXT NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  status TEXT NOT NULL CHECK (status IN ('succeeded')),
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT domains_subdomain_requests_actor_tenant_key_unique
    UNIQUE (actor_account_id, tenant_id, idempotency_key)
);
CREATE INDEX domains_subdomain_requests_tenant_kind_idx
  ON domains_subdomain_requests (tenant_id, kind, created_at);

CREATE TABLE domains_subdomain_attempts (
  id TEXT PRIMARY KEY,
  actor_account_id TEXT NOT NULL CHECK (char_length(actor_account_id) BETWEEN 1 AND 200),
  tenant_id TEXT NOT NULL CHECK (char_length(tenant_id) BETWEEN 1 AND 200),
  kind TEXT NOT NULL CHECK (kind IN ('check','mutation')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX domains_subdomain_attempts_budget_idx
  ON domains_subdomain_attempts (actor_account_id, tenant_id, kind, created_at);

ALTER TABLE domains_subdomain_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE domains_subdomain_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY domains_subdomain_requests_tenant_isolation
  ON domains_subdomain_requests
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE domains_subdomain_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE domains_subdomain_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY domains_subdomain_attempts_tenant_isolation
  ON domains_subdomain_attempts
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

COMMIT;

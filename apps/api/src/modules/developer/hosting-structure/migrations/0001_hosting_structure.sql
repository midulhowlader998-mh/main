-- Steps 661-665 hosting structure. NOT applied to any live database
-- by this change. Declarative plans only: is_live is pinned false,
-- a domain is verified only with a recorded proof hash, and an SSL
-- certificate is issued only on a verified domain with a fingerprint.
CREATE TABLE hosting_structure_plans (
  tenant_id text NOT NULL,
  plan_id text NOT NULL CHECK (plan_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  kind text NOT NULL CHECK (kind IN ('site','app','mini_app')),
  runtime text NOT NULL CHECK (runtime IN ('static','dynamic','worker')),
  name text NOT NULL CHECK (char_length(trim(name)) >= 1),
  state text NOT NULL CHECK (state IN ('draft','ready','suspended')),
  is_live boolean NOT NULL DEFAULT false CHECK (is_live = false),
  entrypoint text NOT NULL CHECK (entrypoint NOT LIKE '/%'
    AND entrypoint NOT LIKE '%..%' AND position(E'\\' in entrypoint) = 0),
  public_dir text,
  health_path text,
  routes text[] NOT NULL DEFAULT '{}',
  env_keys text[] NOT NULL DEFAULT '{}',
  cpu_millis integer NOT NULL CHECK (cpu_millis BETWEEN 1 AND 4000),
  memory_mb integer NOT NULL CHECK (memory_mb BETWEEN 1 AND 4096),
  storage_mb integer NOT NULL CHECK (storage_mb BETWEEN 1 AND 10240),
  bandwidth_mb integer NOT NULL CHECK (bandwidth_mb BETWEEN 1 AND 102400),
  requests_per_minute integer NOT NULL
    CHECK (requests_per_minute BETWEEN 1 AND 6000),
  build_minutes integer NOT NULL CHECK (build_minutes BETWEEN 1 AND 600),
  max_domains integer NOT NULL CHECK (max_domains BETWEEN 1 AND 10),
  max_deployments integer NOT NULL
    CHECK (max_deployments BETWEEN 1 AND 100),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  owner_id text NOT NULL,
  suspend_reason text,
  CHECK (state <> 'suspended' OR (suspend_reason IS NOT NULL
    AND char_length(trim(suspend_reason)) >= 1)),
  PRIMARY KEY (tenant_id, plan_id)
);
CREATE TABLE hosting_structure_deployments (
  tenant_id text NOT NULL,
  deployment_id text NOT NULL,
  seq bigint NOT NULL,
  plan_id text NOT NULL,
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 1),
  plan_revision bigint NOT NULL CHECK (plan_revision >= 1),
  state text NOT NULL CHECK (state IN ('recorded')),
  is_live boolean NOT NULL DEFAULT false CHECK (is_live = false),
  previous_deployment_id text,
  owner_id text NOT NULL,
  PRIMARY KEY (tenant_id, deployment_id),
  UNIQUE (tenant_id, plan_id, version),
  FOREIGN KEY (tenant_id, plan_id)
    REFERENCES hosting_structure_plans (tenant_id, plan_id)
);
CREATE TABLE hosting_structure_domains (
  tenant_id text NOT NULL,
  hostname text NOT NULL,
  plan_id text NOT NULL,
  state text NOT NULL
    CHECK (state IN ('pending_verification','verified','unbound')),
  is_live boolean NOT NULL DEFAULT false CHECK (is_live = false),
  challenge_token text NOT NULL,
  verification_proof_hash text
    CHECK (verification_proof_hash IS NULL
      OR verification_proof_hash ~ '^[0-9a-f]{64}$'),
  ssl_state text NOT NULL
    CHECK (ssl_state IN ('none','pending','issued','revoked')),
  certificate_fingerprint text
    CHECK (certificate_fingerprint IS NULL
      OR certificate_fingerprint ~ '^[0-9a-f]{64}$'),
  verification_attempts integer NOT NULL DEFAULT 0
    CHECK (verification_attempts >= 0),
  ssl_attempts integer NOT NULL DEFAULT 0 CHECK (ssl_attempts >= 0),
  owner_id text NOT NULL,
  -- Honest outcome: verified only with proof; issued only on a
  -- verified domain with a certificate fingerprint.
  CHECK (state <> 'verified' OR verification_proof_hash IS NOT NULL),
  CHECK (ssl_state <> 'issued' OR (state = 'verified'
    AND certificate_fingerprint IS NOT NULL)),
  CHECK (state <> 'unbound' OR ssl_state IN ('none','revoked')),
  PRIMARY KEY (hostname),
  FOREIGN KEY (tenant_id, plan_id)
    REFERENCES hosting_structure_plans (tenant_id, plan_id)
);
CREATE TABLE hosting_structure_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE hosting_structure_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosting_structure_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY hosting_structure_plans_tenant ON hosting_structure_plans
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE hosting_structure_deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosting_structure_deployments FORCE ROW LEVEL SECURITY;
CREATE POLICY hosting_structure_deployments_tenant
  ON hosting_structure_deployments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE hosting_structure_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosting_structure_domains FORCE ROW LEVEL SECURITY;
CREATE POLICY hosting_structure_domains_tenant
  ON hosting_structure_domains
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE hosting_structure_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosting_structure_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY hosting_structure_audit_tenant ON hosting_structure_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

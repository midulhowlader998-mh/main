-- Steps 686-690 license verification. NOT applied to any live
-- database by this change. Evidence contents have no column at
-- all: only opaque references and hashes are stored, in a table
-- platform staff cannot read. A declaration is verified only
-- with a recorded proof hash; revoked/withdrawn/rejected rows
-- carry a reason code; expiry is epoch milliseconds.
CREATE TABLE license_verification_declarations (
  tenant_id text NOT NULL,
  declaration_id text NOT NULL
    CHECK (declaration_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  owner_id text NOT NULL,
  declaration_type text NOT NULL CHECK (declaration_type IN
    ('original','licensed','public_domain')),
  subject_kind text NOT NULL CHECK (subject_kind IN
    ('theme','plugin','mini_app','content')),
  subject_id text NOT NULL
    CHECK (subject_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  subject_version text NOT NULL CHECK (subject_version
    ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  scope text[] NOT NULL CHECK (cardinality(scope) BETWEEN 1 AND 4
    AND scope <@ ARRAY['publish','sell','modify','redistribute']),
  state text NOT NULL DEFAULT 'pending_verification'
    CHECK (state IN ('pending_verification','verified','rejected',
      'expired','revoked','withdrawn','conflict_hold')),
  licensor_name text,
  license_name text,
  source_name text,
  creator_name text,
  expires_at_ms bigint CHECK (expires_at_ms IS NULL
    OR expires_at_ms > 0),
  verification_proof_hash text
    CHECK (verification_proof_hash IS NULL
      OR verification_proof_hash ~ '^[0-9a-f]{64}$'),
  verification_attempts integer NOT NULL DEFAULT 0
    CHECK (verification_attempts BETWEEN 0 AND 20),
  last_verification_error text,
  reason_code text CHECK (reason_code IS NULL OR reason_code IN
    ('rights_holder_request','fraud_suspected','scope_exceeded',
     'superseded_by_conflict_resolution','conflict_dismissed',
     'owner_request','policy_violation')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  -- Honest outcome: verified only with proof; a stopped
  -- declaration always says why, by code only.
  CHECK (state <> 'verified'
    OR verification_proof_hash IS NOT NULL),
  CHECK (state NOT IN ('revoked','withdrawn','rejected')
    OR reason_code IS NOT NULL),
  CHECK (declaration_type <> 'licensed'
    OR (licensor_name IS NOT NULL AND license_name IS NOT NULL)),
  CHECK (declaration_type <> 'public_domain'
    OR source_name IS NOT NULL),
  CHECK (declaration_type <> 'original'
    OR creator_name IS NOT NULL),
  PRIMARY KEY (tenant_id, declaration_id)
);
CREATE INDEX license_verification_subject
  ON license_verification_declarations
  (subject_kind, subject_id, subject_version);
CREATE TABLE license_verification_evidence (
  tenant_id text NOT NULL,
  declaration_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN
    ('attestation','source_history','license_document',
     'grant_letter','purchase_receipt','source_record',
     'rights_statement')),
  -- Opaque reference only; there is no content column.
  evidence_ref text NOT NULL
    CHECK (evidence_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,199}$'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (tenant_id, declaration_id, kind, evidence_ref),
  FOREIGN KEY (tenant_id, declaration_id)
    REFERENCES license_verification_declarations
    (tenant_id, declaration_id)
);
CREATE TABLE license_verification_checks (
  tenant_id text NOT NULL,
  declaration_id text NOT NULL,
  seq bigint NOT NULL,
  outcome text NOT NULL CHECK (outcome IN
    ('verified','rejected','port_unbound','port_failed',
     'port_invalid')),
  proof_hash text CHECK (proof_hash IS NULL
    OR proof_hash ~ '^[0-9a-f]{64}$'),
  reason_code text,
  CHECK (outcome NOT IN ('verified','rejected')
    OR proof_hash IS NOT NULL),
  PRIMARY KEY (tenant_id, declaration_id, seq),
  FOREIGN KEY (tenant_id, declaration_id)
    REFERENCES license_verification_declarations
    (tenant_id, declaration_id)
);
CREATE TABLE license_verification_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  actor_id text NOT NULL, action text NOT NULL,
  target_id text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing. Platform
-- review staff (flag set by the coordinator for a verified
-- staff session, never from request input) may read
-- declarations, checks and audit across tenants for conflict
-- resolution, but never evidence references.
ALTER TABLE license_verification_declarations
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE license_verification_declarations
  FORCE ROW LEVEL SECURITY;
CREATE POLICY license_verification_declarations_tenant
  ON license_verification_declarations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true')
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true');
ALTER TABLE license_verification_evidence
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE license_verification_evidence
  FORCE ROW LEVEL SECURITY;
CREATE POLICY license_verification_evidence_tenant
  ON license_verification_evidence FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE license_verification_checks
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE license_verification_checks
  FORCE ROW LEVEL SECURITY;
CREATE POLICY license_verification_checks_tenant
  ON license_verification_checks FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true')
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true');
ALTER TABLE license_verification_audit
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE license_verification_audit
  FORCE ROW LEVEL SECURITY;
CREATE POLICY license_verification_audit_tenant
  ON license_verification_audit FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true')
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true');

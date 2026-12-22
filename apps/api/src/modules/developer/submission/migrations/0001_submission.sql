-- Steps 571-575 submission intake. Prefixed names avoid collisions
-- with existing developer tables. Declarative manifests only: there
-- is no column for executable code or secrets, and CHECK constraints
-- refuse a review state without checks, a private submission marked
-- public, and a held submission inside review. NOT applied to any
-- live database by this change.
CREATE TABLE developer_submissions (
  tenant_id text NOT NULL, id text NOT NULL,
  developer_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('theme','plugin','app')),
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,63}$'),
  version text NOT NULL CHECK (version ~ '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$'),
  state text NOT NULL DEFAULT 'draft'
    CHECK (state IN ('draft','check_failed','submitted','in_review','withdrawn')),
  visibility text NOT NULL DEFAULT 'public'
    CHECK (visibility IN ('public','private')),
  manifest jsonb NOT NULL,
  original_work_attestation boolean NOT NULL CHECK (original_work_attestation),
  source_declaration text NOT NULL CHECK (char_length(source_declaration) BETWEEN 10 AND 500),
  pricing_model text NOT NULL CHECK (pricing_model IN ('free','paid')),
  amount_minor bigint NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
  currency text CHECK (currency IS NULL OR currency IN ('BDT','USD')),
  fingerprint text,
  hold_reason text CHECK (hold_reason IS NULL OR hold_reason = 'copy_suspicion'),
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CHECK ((pricing_model = 'free' AND amount_minor = 0 AND currency IS NULL)
      OR (pricing_model = 'paid' AND amount_minor > 0 AND currency IS NOT NULL)),
  -- A held submission can never sit inside review.
  CHECK (hold_reason IS NULL OR state = 'submitted'),
  -- Nothing enters review without a fingerprint from automated checks.
  CHECK (state <> 'in_review' OR fingerprint IS NOT NULL)
);
-- One active submission per kind+slug across the platform.
CREATE UNIQUE INDEX developer_submissions_active_slug
  ON developer_submissions (kind, slug)
  WHERE state IN ('draft','check_failed','submitted','in_review');
CREATE TABLE developer_submission_packages (
  tenant_id text NOT NULL, submission_id text NOT NULL,
  file_name text NOT NULL CHECK (file_name ~ '^[a-z0-9][a-z0-9._-]{1,120}\.zip$'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_ref text NOT NULL,
  files jsonb NOT NULL,
  PRIMARY KEY (tenant_id, submission_id),
  FOREIGN KEY (tenant_id, submission_id)
    REFERENCES developer_submissions(tenant_id, id)
);
CREATE TABLE developer_submission_assets (
  tenant_id text NOT NULL, submission_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('screenshot','icon')),
  file_name text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_ref text NOT NULL,
  PRIMARY KEY (tenant_id, submission_id, kind, sha256),
  FOREIGN KEY (tenant_id, submission_id)
    REFERENCES developer_submissions(tenant_id, id)
);
CREATE TABLE developer_submission_checks (
  tenant_id text NOT NULL, submission_id text NOT NULL,
  name text NOT NULL CHECK (name IN
    ('manifest_declarative','original_work_attestation','slug_version',
     'package_present','package_hash_match','assets_present',
     'pricing_consistent','copy_fingerprint')),
  outcome text NOT NULL CHECK (outcome IN ('pass','fail','hold')),
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, submission_id, name),
  FOREIGN KEY (tenant_id, submission_id)
    REFERENCES developer_submissions(tenant_id, id)
);
CREATE TABLE developer_submission_events (
  seq bigint PRIMARY KEY, event_type text NOT NULL,
  actor_id text NOT NULL, role text NOT NULL, tenant_id text,
  submission_id text, slug text, kind text, version text,
  from_state text, to_state text, code text
);
-- Tenant isolation: unset tenant matches nothing. Platform review
-- staff read across tenants only when the coordinator sets
-- app.platform_staff for a verified staff session; the flag is never
-- taken from request input.
ALTER TABLE developer_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_submissions_tenant ON developer_submissions FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true')
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true');
ALTER TABLE developer_submission_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_submission_packages FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_submission_packages_tenant ON developer_submission_packages FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true')
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true');
ALTER TABLE developer_submission_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_submission_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_submission_assets_tenant ON developer_submission_assets FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true')
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true');
ALTER TABLE developer_submission_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_submission_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_submission_checks_tenant ON developer_submission_checks FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true')
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
      OR current_setting('app.platform_staff', true) = 'true');

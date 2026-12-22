-- Steps 586-590 versioning. NOT applied to any live database by this change.
-- A version number is used once per artifact: the primary key covers
-- yanked rows too, so a yanked number can never be republished.
CREATE TABLE versioning_artifacts (
  tenant_id text NOT NULL,
  artifact_id text NOT NULL CHECK (artifact_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  kind text NOT NULL CHECK (kind IN ('theme','plugin','app','sdk')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  owner_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, artifact_id)
);
CREATE TABLE versioning_versions (
  tenant_id text NOT NULL,
  artifact_id text NOT NULL,
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'),
  state text NOT NULL CHECK (state IN ('draft','approved','published','yanked')),
  breaking boolean NOT NULL DEFAULT false,
  changelog_bn text NOT NULL CHECK (char_length(trim(changelog_bn)) >= 1),
  changelog_en text NOT NULL CHECK (char_length(trim(changelog_en)) >= 1),
  capabilities text[] NOT NULL DEFAULT '{}',
  added_capabilities text[] NOT NULL DEFAULT '{}',
  compatibility jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash text CHECK (content_hash IS NULL OR content_hash ~ '^[0-9a-f]{64}$'),
  signature_state text NOT NULL DEFAULT 'unsigned'
    CHECK (signature_state IN ('unsigned','signed')),
  signature text,
  signing_key_id text,
  drafted_by text NOT NULL,
  approved_by text,
  yank_reason text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (state NOT IN ('approved','published','yanked') OR approved_by IS NOT NULL),
  CHECK (approved_by IS NULL OR approved_by <> drafted_by),
  CHECK (state <> 'yanked' OR (yank_reason IS NOT NULL
    AND char_length(trim(yank_reason)) >= 1)),
  -- Honest signing: unsigned means no signature anywhere; signed
  -- requires both the signature and its key id.
  CHECK ((signature_state = 'unsigned' AND signature IS NULL
      AND signing_key_id IS NULL)
    OR (signature_state = 'signed' AND signature IS NOT NULL
      AND signing_key_id IS NOT NULL)),
  PRIMARY KEY (tenant_id, artifact_id, version),
  FOREIGN KEY (tenant_id, artifact_id)
    REFERENCES versioning_artifacts (tenant_id, artifact_id)
);
CREATE UNIQUE INDEX versioning_versions_idempotency
  ON versioning_versions (tenant_id, artifact_id, drafted_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE versioning_installations (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  artifact_id text NOT NULL,
  version text NOT NULL,
  previous_version text,
  installed_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, site_id, artifact_id),
  FOREIGN KEY (tenant_id, artifact_id)
    REFERENCES versioning_artifacts (tenant_id, artifact_id)
);
CREATE TABLE versioning_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE versioning_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE versioning_artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY versioning_artifacts_tenant ON versioning_artifacts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE versioning_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE versioning_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY versioning_versions_tenant ON versioning_versions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE versioning_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE versioning_installations FORCE ROW LEVEL SECURITY;
CREATE POLICY versioning_installations_tenant ON versioning_installations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE versioning_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE versioning_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY versioning_audit_tenant ON versioning_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

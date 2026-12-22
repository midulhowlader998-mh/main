-- Steps 591-595 rollback. NOT applied to any live database by this change.
-- A version keeps one content fingerprint forever: the primary key
-- covers yanked rows too, so different content can never take the
-- same version number.
CREATE TABLE rollback_releases (
  tenant_id text NOT NULL,
  artifact_id text NOT NULL CHECK (artifact_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  kind text NOT NULL CHECK (kind IN ('theme','plugin','app','sdk')),
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'),
  state text NOT NULL CHECK (state IN ('published','yanked')),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  owner_id text NOT NULL,
  yank_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'yanked' OR (yank_reason IS NOT NULL
    AND char_length(trim(yank_reason)) >= 1)),
  PRIMARY KEY (tenant_id, artifact_id, version)
);
CREATE TABLE rollback_deployments (
  tenant_id text NOT NULL,
  site_id text NOT NULL,
  artifact_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('theme','plugin','app','sdk')),
  current_version text NOT NULL,
  current_fingerprint text NOT NULL
    CHECK (current_fingerprint ~ '^[0-9a-f]{64}$'),
  previous_version text,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  owner_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, site_id, artifact_id),
  FOREIGN KEY (tenant_id, artifact_id, current_version)
    REFERENCES rollback_releases (tenant_id, artifact_id, version)
);
CREATE TABLE rollback_executions (
  tenant_id text NOT NULL,
  execution_id text NOT NULL,
  seq bigint NOT NULL,
  site_id text NOT NULL,
  artifact_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('completed','failed')),
  from_version text NOT NULL,
  to_version text,
  skipped_yanked text[] NOT NULL DEFAULT '{}',
  reason text NOT NULL CHECK (char_length(trim(reason)) >= 1),
  actor_id text NOT NULL,
  idempotency_key text,
  fingerprint_before text NOT NULL
    CHECK (fingerprint_before ~ '^[0-9a-f]{64}$'),
  target_fingerprint text
    CHECK (target_fingerprint IS NULL
      OR target_fingerprint ~ '^[0-9a-f]{64}$'),
  fingerprint_after text
    CHECK (fingerprint_after IS NULL
      OR fingerprint_after ~ '^[0-9a-f]{64}$'),
  preserved boolean NOT NULL DEFAULT false,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Honest outcome: completed only with the target fingerprint in
  -- place; failed never claims preservation.
  CHECK ((state = 'completed' AND to_version IS NOT NULL
      AND target_fingerprint IS NOT NULL
      AND fingerprint_after = target_fingerprint
      AND preserved AND error_code IS NULL)
    OR (state = 'failed' AND NOT preserved AND error_code IS NOT NULL)),
  PRIMARY KEY (tenant_id, execution_id),
  FOREIGN KEY (tenant_id, site_id, artifact_id)
    REFERENCES rollback_deployments (tenant_id, site_id, artifact_id)
);
-- One completed rollback per idempotency key per actor; failed
-- attempts do not lock the key against a retry.
CREATE UNIQUE INDEX rollback_executions_idempotency
  ON rollback_executions (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND state = 'completed';
CREATE TABLE rollback_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE rollback_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE rollback_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY rollback_releases_tenant ON rollback_releases
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE rollback_deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE rollback_deployments FORCE ROW LEVEL SECURITY;
CREATE POLICY rollback_deployments_tenant ON rollback_deployments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE rollback_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rollback_executions FORCE ROW LEVEL SECURITY;
CREATE POLICY rollback_executions_tenant ON rollback_executions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE rollback_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE rollback_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY rollback_audit_tenant ON rollback_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

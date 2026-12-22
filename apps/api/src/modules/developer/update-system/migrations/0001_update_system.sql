-- Steps 691-695 update system. NOT applied to any live database
-- by this change. Rollout is declarative only: delivery_state
-- can never claim live delivery, and a rollback version smaller
-- in name (never equal) is mandatory for every release.
CREATE TABLE update_system_releases (
  tenant_id text NOT NULL,
  release_id text NOT NULL
    CHECK (release_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  kind text NOT NULL
    CHECK (kind IN ('mini_app','theme','plugin','core')),
  artifact_id text NOT NULL
    CHECK (artifact_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  rollback_version text NOT NULL
    CHECK (rollback_version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  channel text NOT NULL DEFAULT 'stable'
    CHECK (channel IN ('stable','beta')),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN
    ('draft','approved','rolling_out','paused','completed',
     'halted','rolled_back')),
  breaking boolean NOT NULL DEFAULT false,
  mandatory_security boolean NOT NULL DEFAULT false,
  security_reason_code text CHECK (security_reason_code IS NULL
    OR security_reason_code IN ('critical_vulnerability',
      'active_exploit','data_loss_risk','auth_bypass')),
  changelog_bn text NOT NULL
    CHECK (char_length(trim(changelog_bn)) >= 1),
  changelog_en text NOT NULL
    CHECK (char_length(trim(changelog_en)) >= 1),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  stages jsonb NOT NULL,
  stage_index integer CHECK (stage_index IS NULL
    OR stage_index BETWEEN 0 AND 4),
  current_percent integer NOT NULL DEFAULT 0
    CHECK (current_percent BETWEEN 0 AND 100),
  halt_reason_code text CHECK (halt_reason_code IS NULL
    OR halt_reason_code IN ('defect_found','security_issue',
      'compatibility_issue','operator_decision')),
  delivery_state text NOT NULL DEFAULT 'declarative_only'
    CHECK (delivery_state = 'declarative_only'),
  owner_id text NOT NULL,
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (rollback_version <> version),
  -- Mandatory security: reason code and stable channel, always.
  CHECK (NOT mandatory_security
    OR (security_reason_code IS NOT NULL AND channel = 'stable')),
  CHECK (mandatory_security OR security_reason_code IS NULL),
  CHECK (state NOT IN ('approved','rolling_out','paused',
      'completed','halted','rolled_back')
    OR approved_by IS NOT NULL),
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (state <> 'halted' OR halt_reason_code IS NOT NULL),
  CHECK (state <> 'completed' OR current_percent = 100),
  PRIMARY KEY (tenant_id, release_id),
  -- A version number is used once per artifact, even after
  -- halting or rolling back.
  UNIQUE (tenant_id, kind, artifact_id, version)
);
CREATE TABLE update_system_rollout_events (
  tenant_id text NOT NULL,
  release_id text NOT NULL,
  seq bigint NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL CHECK (action IN
    ('start','advance','pause','resume','halt','rollback')),
  percent integer CHECK (percent IS NULL
    OR percent BETWEEN 0 AND 100),
  reason_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, release_id, seq),
  FOREIGN KEY (tenant_id, release_id)
    REFERENCES update_system_releases (tenant_id, release_id)
);
CREATE TABLE update_system_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  actor_id text NOT NULL, action text NOT NULL, target_id text,
  outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE update_system_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE update_system_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY update_system_releases_tenant
  ON update_system_releases
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE update_system_rollout_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE update_system_rollout_events FORCE ROW LEVEL SECURITY;
CREATE POLICY update_system_rollout_events_tenant
  ON update_system_rollout_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE update_system_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE update_system_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY update_system_audit_tenant ON update_system_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

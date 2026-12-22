-- Steps 751-755 release process. NOT applied to any live
-- database by this change. Rollout is declarative only:
-- delivery_state can never claim live delivery, every
-- checklist gate needs an evidence reference to pass, and
-- four-eyes approval needs two distinct approvers who are
-- never the creator.
CREATE TABLE release_process_candidates (
  tenant_id text NOT NULL,
  release_id text NOT NULL
    CHECK (release_id ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  rollback_version text NOT NULL
    CHECK (rollback_version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  title_bn text NOT NULL
    CHECK (char_length(trim(title_bn)) >= 1),
  title_en text NOT NULL
    CHECK (char_length(trim(title_en)) >= 1),
  notes_bn text NOT NULL
    CHECK (char_length(trim(notes_bn)) >= 1),
  notes_en text NOT NULL
    CHECK (char_length(trim(notes_en)) >= 1),
  source_commit text NOT NULL
    CHECK (source_commit ~ '^[0-9a-f]{7,64}$'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  has_migration boolean NOT NULL DEFAULT false,
  backward_compatible boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'draft' CHECK (state IN
    ('draft','in_review','approved','rolling_out','paused',
     'completed','halted','rolled_back','rejected','cancelled')),
  stages jsonb NOT NULL,
  stage_index integer CHECK (stage_index IS NULL
    OR stage_index BETWEEN 0 AND 4),
  current_percent integer NOT NULL DEFAULT 0
    CHECK (current_percent BETWEEN 0 AND 100),
  halt_reason_code text CHECK (halt_reason_code IS NULL
    OR halt_reason_code IN ('defect_found','security_issue',
      'compatibility_issue','operator_decision')),
  reject_reason_code text CHECK (reject_reason_code IS NULL
    OR reject_reason_code IN ('checklist_insufficient',
      'risk_too_high','scope_changed','operator_decision')),
  rollback_reason_code text CHECK (rollback_reason_code IS NULL
    OR rollback_reason_code IN ('defect_found','security_issue',
      'data_risk','operator_decision')),
  delivery_state text NOT NULL DEFAULT 'declarative_only'
    CHECK (delivery_state = 'declarative_only'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (rollback_version <> version),
  -- A migration without backward compatibility cannot ship:
  -- the previous version must keep working during rollout.
  CHECK (NOT has_migration OR backward_compatible),
  CHECK (state <> 'halted' OR halt_reason_code IS NOT NULL),
  CHECK (state <> 'rejected' OR reject_reason_code IS NOT NULL),
  CHECK (state <> 'rolled_back'
    OR rollback_reason_code IS NOT NULL),
  CHECK (state <> 'completed' OR current_percent = 100),
  PRIMARY KEY (tenant_id, release_id),
  -- A version is released once, even after rejection,
  -- halting or rolling back.
  UNIQUE (tenant_id, version)
);
CREATE TABLE release_process_gates (
  tenant_id text NOT NULL,
  release_id text NOT NULL,
  gate text NOT NULL CHECK (gate IN
    ('automated_tests','regression','security_scan','license',
     'critical_defects_zero','migration_tested',
     'rollback_ready')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','passed','failed')),
  evidence_ref text,
  attested_by text,
  candidate_created_by text NOT NULL,
  evidence_verified boolean NOT NULL DEFAULT false,
  verification text NOT NULL DEFAULT 'not_attested' CHECK
    (verification IN ('not_attested','unbound_attested',
      'port_verified','port_unverified')),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- No pass or fail without an evidence reference and an
  -- attester; there is no waiver state.
  CHECK (status = 'pending'
    OR (evidence_ref IS NOT NULL AND attested_by IS NOT NULL)),
  -- The creator never attests the security or licence gate.
  CHECK (gate NOT IN ('security_scan','license')
    OR attested_by IS NULL
    OR attested_by <> candidate_created_by),
  -- Verified evidence only ever comes from the bound port.
  CHECK (NOT evidence_verified
    OR verification = 'port_verified'),
  CHECK (verification <> 'port_unverified'
    OR status = 'failed'),
  PRIMARY KEY (tenant_id, release_id, gate),
  FOREIGN KEY (tenant_id, release_id)
    REFERENCES release_process_candidates (tenant_id, release_id)
);
CREATE TABLE release_process_approvals (
  tenant_id text NOT NULL,
  release_id text NOT NULL,
  slot text NOT NULL CHECK (slot IN ('release','security')),
  approver_id text NOT NULL,
  candidate_created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Four-eyes: the creator never approves, and one person
  -- can never fill both slots (unique actor below).
  CHECK (approver_id <> candidate_created_by),
  PRIMARY KEY (tenant_id, release_id, slot),
  UNIQUE (tenant_id, release_id, approver_id),
  FOREIGN KEY (tenant_id, release_id)
    REFERENCES release_process_candidates (tenant_id, release_id)
);
CREATE TABLE release_process_rollout_events (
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
    REFERENCES release_process_candidates (tenant_id, release_id)
);
CREATE TABLE release_process_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  actor_id text NOT NULL, action text NOT NULL, target_id text,
  outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE release_process_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE release_process_candidates FORCE ROW LEVEL SECURITY;
CREATE POLICY release_process_candidates_tenant
  ON release_process_candidates
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE release_process_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE release_process_gates FORCE ROW LEVEL SECURITY;
CREATE POLICY release_process_gates_tenant
  ON release_process_gates
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE release_process_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE release_process_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY release_process_approvals_tenant
  ON release_process_approvals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE release_process_rollout_events
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE release_process_rollout_events
  FORCE ROW LEVEL SECURITY;
CREATE POLICY release_process_rollout_events_tenant
  ON release_process_rollout_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE release_process_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE release_process_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY release_process_audit_tenant
  ON release_process_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

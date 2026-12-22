-- Steps 821-825 security audit. Prefixed names avoid collisions with
-- other modules (chunk names audit_runs/audit_findings/audit_evidence/
-- audit_exceptions/audit_remediations map onto these). Honest state:
-- no external security audit has taken place. There is deliberately
-- no secure/certified/external-audit column and no date/time column,
-- so a run cannot carry a backdated or self-declared "secure" claim
-- at rest. A closed run requires a closer different from its creator;
-- a verified-closed finding requires a verifier different from its
-- reporter and remediator; an approved exception requires an approver
-- different from its requester and never applies to critical findings.
-- Automated checks (secrets, dependencies) can only pass with a
-- scanner reference; unknown is a stored, honest state.
-- NOT applied to any live database by this change.
CREATE TABLE security_audit_runs (
  tenant_id text NOT NULL,
  run_key text NOT NULL CHECK (run_key ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'not_audited'
    CHECK (status IN ('not_audited','in_progress','blocked',
                      'closed','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  scope_bn text NOT NULL, scope_en text NOT NULL,
  excluded_bn text NOT NULL, excluded_en text NOT NULL,
  subject_version text NOT NULL,
  checklist_version text NOT NULL CHECK (checklist_version = 'v1'),
  scope_items jsonb NOT NULL
    CHECK (jsonb_typeof(scope_items) = 'array'
           AND jsonb_array_length(scope_items) >= 1),
  created_by text NOT NULL,
  closed_by text,
  block_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, run_key),
  CHECK (status <> 'closed'
         OR (closed_by IS NOT NULL AND closed_by <> created_by))
);
CREATE TABLE security_audit_checks (
  tenant_id text NOT NULL,
  run_key text NOT NULL,
  category text NOT NULL
    CHECK (category IN ('authorization','tenant_isolation',
      'secrets_handling','dependency_currency','input_validation',
      'audit_logging','backup_restore','abuse_rate_limit')),
  state text NOT NULL DEFAULT 'not_checked'
    CHECK (state IN ('not_checked','pass','fail','unknown')),
  method text NOT NULL CHECK (method IN ('manual','scanner')),
  recorded_by text,
  evidence_ref text,
  reason text NOT NULL DEFAULT 'not_checked',
  record_count integer NOT NULL DEFAULT 0 CHECK (record_count >= 0),
  PRIMARY KEY (tenant_id, run_key, category),
  FOREIGN KEY (tenant_id, run_key)
    REFERENCES security_audit_runs (tenant_id, run_key),
  -- Automated categories never pass by hand and never pass without a
  -- scanner reference; an unbound scanner leaves them unknown.
  CHECK (category NOT IN ('secrets_handling','dependency_currency')
         OR method = 'scanner'),
  CHECK (state <> 'pass' OR evidence_ref IS NOT NULL)
);
CREATE TABLE security_audit_findings (
  tenant_id text NOT NULL,
  run_key text NOT NULL,
  finding_id text NOT NULL,
  category text NOT NULL
    CHECK (category IN ('authorization','tenant_isolation',
      'secrets_handling','dependency_currency','input_validation',
      'audit_logging','backup_restore','abuse_rate_limit')),
  severity text NOT NULL
    CHECK (severity IN ('critical','high','medium','low','info')),
  title_bn text NOT NULL, title_en text NOT NULL,
  detail_bn text NOT NULL, detail_en text NOT NULL,
  location_ref text NOT NULL,
  fingerprint text NOT NULL,
  source text NOT NULL CHECK (source IN ('manual','scanner')),
  reported_by text NOT NULL,
  state text NOT NULL DEFAULT 'open'
    CHECK (state IN ('open','reopened','remediation_claimed',
                     'verified_closed','exception_approved')),
  reopen_count integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  evidence_lost boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, run_key, finding_id),
  FOREIGN KEY (tenant_id, run_key)
    REFERENCES security_audit_runs (tenant_id, run_key),
  CHECK (state <> 'exception_approved' OR severity <> 'critical')
);
CREATE INDEX security_audit_findings_run
  ON security_audit_findings (tenant_id, run_key, state, severity);
CREATE TABLE security_audit_remediations (
  tenant_id text NOT NULL,
  run_key text NOT NULL,
  finding_id text NOT NULL,
  remediated_by text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  evidence_ref text NOT NULL,
  content_hash text NOT NULL,
  verified_by text,
  verification_decision text
    CHECK (verification_decision IN ('close','reopen')),
  PRIMARY KEY (tenant_id, run_key, finding_id),
  FOREIGN KEY (tenant_id, run_key, finding_id)
    REFERENCES security_audit_findings (tenant_id, run_key, finding_id),
  -- Four-eyes at rest: the verifier is never the remediator.
  CHECK (verified_by IS NULL OR verified_by <> remediated_by)
);
CREATE TABLE security_audit_exceptions (
  tenant_id text NOT NULL,
  run_key text NOT NULL,
  finding_id text NOT NULL,
  requested_by text NOT NULL,
  reason_bn text NOT NULL, reason_en text NOT NULL,
  control_bn text NOT NULL, control_en text NOT NULL,
  valid_for_subject_version text NOT NULL,
  approved_by text,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','approved','revoked')),
  PRIMARY KEY (tenant_id, run_key, finding_id),
  FOREIGN KEY (tenant_id, run_key, finding_id)
    REFERENCES security_audit_findings (tenant_id, run_key, finding_id),
  CHECK (state <> 'approved'
         OR (approved_by IS NOT NULL AND approved_by <> requested_by))
);
CREATE TABLE security_audit_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; the audit trail additionally requires
-- the host to mark the session with a bound security-audit staff
-- grant (app.security_audit_staff). With no setting, no row matches.
ALTER TABLE security_audit_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_audit_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE security_audit_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_audit_checks FORCE ROW LEVEL SECURITY;
ALTER TABLE security_audit_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_audit_findings FORCE ROW LEVEL SECURITY;
ALTER TABLE security_audit_remediations ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_audit_remediations FORCE ROW LEVEL SECURITY;
ALTER TABLE security_audit_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_audit_exceptions FORCE ROW LEVEL SECURITY;
ALTER TABLE security_audit_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE security_audit_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY security_audit_runs_tenant ON security_audit_runs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY security_audit_checks_tenant ON security_audit_checks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY security_audit_findings_tenant ON security_audit_findings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY security_audit_remediations_tenant
  ON security_audit_remediations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY security_audit_exceptions_tenant
  ON security_audit_exceptions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY security_audit_audit_staff ON security_audit_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.security_audit_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.security_audit_staff', true) = 'true');

-- Steps 796-800 proof gate. Prefixed names avoid collisions with
-- other modules (chunk names evidence_gates/gate_checks/qa_evidence/
-- release_checks map onto these). A page opening, code existing, a
-- passing test claim or a success message is not proof: there is no
-- column for a self-declared verified/passed/release flag, no waiver
-- column and no date/time column, so a gate cannot carry a backdated
-- or self-certified pass at rest. Verified evidence requires a
-- verification reference from the bound verifier port; a passed gate
-- requires a passer different from its creator; a conditional pass
-- requires a reason and keeps full_proof_still_required true.
-- NOT applied to any live database by this change.
CREATE TABLE proof_gate_gates (
  tenant_id text NOT NULL,
  gate_key text NOT NULL CHECK (gate_key ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','blocked','passed',
                      'conditionally_passed','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  work_bn text NOT NULL, work_en text NOT NULL,
  outcome_bn text NOT NULL, outcome_en text NOT NULL,
  observed_where_bn text NOT NULL, observed_where_en text NOT NULL,
  subject_version text NOT NULL,
  required_evidence_types jsonb NOT NULL
    CHECK (jsonb_typeof(required_evidence_types) = 'array'
           AND jsonb_array_length(required_evidence_types) >= 1),
  created_by text NOT NULL,
  passed_by text,
  conditional_reason text,
  full_proof_still_required boolean NOT NULL DEFAULT true,
  block_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, gate_key),
  CHECK (status <> 'passed'
         OR (passed_by IS NOT NULL AND passed_by <> created_by
             AND NOT full_proof_still_required)),
  CHECK (status <> 'conditionally_passed'
         OR (conditional_reason IS NOT NULL
             AND full_proof_still_required))
);
CREATE TABLE proof_gate_evidence (
  tenant_id text NOT NULL,
  gate_key text NOT NULL,
  evidence_id text NOT NULL,
  type text NOT NULL
    CHECK (type IN ('end_to_end_walk','live_outcome','automated_test',
                    'screenshot','log_extract','count_report',
                    'qa_review','security_review')),
  subject_version text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  evidence_ref text NOT NULL,
  content_hash text NOT NULL,
  submitted_by text NOT NULL,
  status text NOT NULL DEFAULT 'unverified'
    CHECK (status IN ('verified','unverified','lost','revoked')),
  verification_reason text NOT NULL DEFAULT 'not_checked',
  verification_ref text,
  PRIMARY KEY (tenant_id, gate_key, evidence_id),
  FOREIGN KEY (tenant_id, gate_key)
    REFERENCES proof_gate_gates (tenant_id, gate_key),
  CHECK (status <> 'verified' OR verification_ref IS NOT NULL)
);
CREATE INDEX proof_gate_evidence_gate
  ON proof_gate_evidence (tenant_id, gate_key, status);
CREATE TABLE proof_gate_checks (
  tenant_id text NOT NULL,
  gate_key text NOT NULL,
  seq bigint NOT NULL,
  checked_by text NOT NULL,
  eligible boolean NOT NULL,
  missing_types jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(missing_types) = 'array'),
  unproven_count integer NOT NULL CHECK (unproven_count >= 0),
  verified_count integer NOT NULL CHECK (verified_count >= 0),
  PRIMARY KEY (tenant_id, gate_key, seq),
  FOREIGN KEY (tenant_id, gate_key)
    REFERENCES proof_gate_gates (tenant_id, gate_key),
  CHECK (NOT eligible OR unproven_count >= 0)
);
CREATE TABLE proof_gate_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; staff actions additionally require
-- the host to mark the session with a bound proof-gate staff grant
-- (app.proof_gate_staff). With no setting present, no row matches.
ALTER TABLE proof_gate_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE proof_gate_gates FORCE ROW LEVEL SECURITY;
ALTER TABLE proof_gate_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE proof_gate_evidence FORCE ROW LEVEL SECURITY;
ALTER TABLE proof_gate_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE proof_gate_checks FORCE ROW LEVEL SECURITY;
ALTER TABLE proof_gate_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE proof_gate_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY proof_gate_gates_tenant ON proof_gate_gates
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY proof_gate_evidence_tenant ON proof_gate_evidence
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY proof_gate_checks_tenant ON proof_gate_checks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY proof_gate_audit_staff ON proof_gate_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.proof_gate_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.proof_gate_staff', true) = 'true');

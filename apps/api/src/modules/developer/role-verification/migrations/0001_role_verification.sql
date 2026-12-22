-- Steps 741-745 role verification. NOT applied to any live database.
-- Staff/reviewer grants are born here: request -> four-eyes approval
-- by an authority-verified super admin -> active with mandatory
-- expiry -> revoked or expired. No permanent grants, no self-grants:
-- the decider differs from both requester and subject, enforced in
-- the service and mirrored by CHECKs below. Evidence references are
-- mentions only; there is no evidence-verification port, so no
-- evidence_verified column exists to fake.
CREATE TABLE developer_role_verification_grants (
  tenant_id text NOT NULL, id text NOT NULL,
  subject_id text NOT NULL, requester_id text NOT NULL,
  grant_role text NOT NULL CHECK (grant_role IN
    ('reviewer','senior_reviewer','security_reviewer','qa_reviewer',
     'moderator')),
  scope text NOT NULL DEFAULT 'all'
    CHECK (scope IN ('all','theme','plugin','vendor_application')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','active','rejected','revoked','expired')),
  justification text NOT NULL
    CHECK (char_length(justification) BETWEEN 1 AND 1000),
  evidence_ref text,
  validity_days integer NOT NULL CHECK (validity_days BETWEEN 1 AND 365),
  decided_by text, decision_reason text
    CHECK (char_length(decision_reason) <= 500),
  approved_at timestamptz, expires_at timestamptz,
  revoked_by text, revoke_reason text
    CHECK (char_length(revoke_reason) <= 500),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  -- Four-eyes at the database level too.
  CHECK (decided_by IS NULL
    OR (decided_by <> requester_id AND decided_by <> subject_id)),
  -- Pending means undecided; decided means a decider is recorded.
  CHECK ((status = 'pending') = (decided_by IS NULL)),
  -- Active/expired/revoked grants were approved with a real expiry
  -- after approval; expiry is never optional or permanent.
  CHECK (status NOT IN ('active','expired','revoked')
    OR (approved_at IS NOT NULL AND expires_at IS NOT NULL
      AND expires_at > approved_at)),
  CHECK (status <> 'rejected' OR decision_reason IS NOT NULL),
  CHECK (status <> 'revoked'
    OR (revoked_by IS NOT NULL AND revoke_reason IS NOT NULL))
);
-- One pending or active grant per subject, role and scope.
CREATE UNIQUE INDEX developer_role_verification_grants_open
  ON developer_role_verification_grants
    (tenant_id, subject_id, grant_role, scope)
  WHERE status IN ('pending','active');
CREATE UNIQUE INDEX developer_role_verification_grants_idempotency
  ON developer_role_verification_grants (tenant_id, requester_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX developer_role_verification_grants_subject
  ON developer_role_verification_grants (tenant_id, subject_id, status);
CREATE TABLE developer_role_verification_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE developer_role_verification_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_role_verification_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_role_verification_grants_tenant
  ON developer_role_verification_grants
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_role_verification_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_role_verification_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_role_verification_audit_tenant
  ON developer_role_verification_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

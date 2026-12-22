-- Steps 831-835 data deletion. Prefixed names avoid collisions with
-- other modules (chunk names erasure_requests/erasure_steps/
-- erasure_exceptions/erasure_certificates map onto these). Deletion
-- is not hiding, and "deleted" is never claimed without proof: a
-- step is deleted_proven only with a deletion reference from the
-- bound executor port, retained_legal only with a recorded legal
-- exception, and a certificate only when every step is settled.
-- There is no date/time column and no deadline column, so no
-- completion-time promise can be stored at rest. The subject is
-- always the requester; approval requires a different person.
-- NOT applied to any live database by this change.
CREATE TABLE data_deletion_requests (
  tenant_id text NOT NULL,
  request_id text NOT NULL,
  subject_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending_confirmation'
    CHECK (status IN ('pending_confirmation','pending_approval',
                      'pending_execution','executing',
                      'partially_deleted','execution_failed',
                      'blocked_legal','completed',
                      'completed_with_exceptions','withdrawn')),
  categories jsonb NOT NULL
    CHECK (jsonb_typeof(categories) = 'array'
           AND jsonb_array_length(categories) >= 1),
  reason_bn text, reason_en text,
  owner_confirmed boolean NOT NULL DEFAULT false,
  identity_proof_ref text,
  approved_by text,
  blocked_reason_code text
    CHECK (blocked_reason_code IS NULL OR blocked_reason_code IN
      ('legal_retention','financial_record_retention',
       'tax_record_retention','legal_claim_hold')),
  blocked_explanation_bn text, blocked_explanation_en text,
  blocked_by text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, request_id),
  CHECK ((reason_bn IS NULL) = (reason_en IS NULL)),
  CHECK (NOT owner_confirmed OR identity_proof_ref IS NOT NULL),
  CHECK (approved_by IS NULL OR approved_by <> subject_id),
  CHECK (status NOT IN ('pending_execution','executing',
           'partially_deleted','execution_failed','completed',
           'completed_with_exceptions')
         OR (owner_confirmed AND approved_by IS NOT NULL)),
  CHECK (status <> 'blocked_legal'
         OR (blocked_reason_code IS NOT NULL
             AND blocked_explanation_bn IS NOT NULL
             AND blocked_explanation_en IS NOT NULL
             AND blocked_by IS NOT NULL
             AND blocked_by <> subject_id))
);
CREATE TABLE data_deletion_steps (
  tenant_id text NOT NULL,
  request_id text NOT NULL,
  category text NOT NULL
    CHECK (category IN ('profile','user_content','files',
                        'search_index','cache','sessions_tokens',
                        'shared_links','backup_tombstone',
                        'financial_records')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','deleted_proven','retained_legal',
                      'failed')),
  deletion_ref text,
  failure_reason text
    CHECK (failure_reason IS NULL OR failure_reason IN
      ('port_unbound','port_declined','port_failed',
       'port_mismatch')),
  PRIMARY KEY (tenant_id, request_id, category),
  FOREIGN KEY (tenant_id, request_id)
    REFERENCES data_deletion_requests (tenant_id, request_id),
  CHECK (status <> 'deleted_proven' OR deletion_ref IS NOT NULL),
  CHECK (status = 'deleted_proven' OR deletion_ref IS NULL)
);
CREATE INDEX data_deletion_steps_request
  ON data_deletion_steps (tenant_id, request_id, status);
CREATE TABLE data_deletion_exceptions (
  tenant_id text NOT NULL,
  request_id text NOT NULL,
  category text NOT NULL,
  reason_code text NOT NULL
    CHECK (reason_code IN ('legal_retention',
                           'financial_record_retention',
                           'tax_record_retention',
                           'legal_claim_hold')),
  explanation_bn text NOT NULL,
  explanation_en text NOT NULL,
  recorded_by text NOT NULL,
  source text NOT NULL CHECK (source IN ('staff','executor')),
  PRIMARY KEY (tenant_id, request_id, category),
  FOREIGN KEY (tenant_id, request_id, category)
    REFERENCES data_deletion_steps (tenant_id, request_id, category)
);
CREATE TABLE data_deletion_certificates (
  tenant_id text NOT NULL,
  request_id text NOT NULL,
  certificate_ref text NOT NULL,
  total_count integer NOT NULL CHECK (total_count >= 1),
  deleted_proven_count integer NOT NULL
    CHECK (deleted_proven_count >= 0),
  retained_legal_count integer NOT NULL
    CHECK (retained_legal_count >= 0),
  backup_tombstone_proven boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, request_id),
  FOREIGN KEY (tenant_id, request_id)
    REFERENCES data_deletion_requests (tenant_id, request_id),
  CHECK (deleted_proven_count + retained_legal_count = total_count)
);
CREATE TABLE data_deletion_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound data-deletion staff grant
-- (app.data_deletion_staff). With no setting present, no row
-- matches.
ALTER TABLE data_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_steps FORCE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_exceptions FORCE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_certificates FORCE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_deletion_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY data_deletion_requests_tenant
  ON data_deletion_requests
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_deletion_steps_tenant ON data_deletion_steps
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_deletion_exceptions_tenant
  ON data_deletion_exceptions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_deletion_certificates_tenant
  ON data_deletion_certificates
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_deletion_audit_staff ON data_deletion_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.data_deletion_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.data_deletion_staff', true) = 'true');

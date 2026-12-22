-- Steps 846-850 document merge. Prefixed names avoid collisions
-- with other modules. Templates must not contain scripts or
-- external links (enforced in the service before insert; the body
-- is stored so the merge snapshot is reproducible). Only own or
-- own-tenant data may be merged: the job subject is bound to the
-- requester or their tenant. There is no column for merged
-- content, a download URL, a raw token or a self-declared ready
-- flag, and no date/time column (expiry is an opaque host tick),
-- so no time promise is stored. A ready document requires a
-- storage reference, size and hash in document_merge_files.
-- NOT applied to any live database by this change.
CREATE TABLE document_merge_templates (
  tenant_id text NOT NULL,
  template_id text NOT NULL,
  name text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('personal','tenant')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','archived')),
  template_body text NOT NULL,
  created_by text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, template_id)
);
CREATE TABLE document_merge_template_fields (
  tenant_id text NOT NULL,
  template_id text NOT NULL,
  field_name text NOT NULL,
  PRIMARY KEY (tenant_id, template_id, field_name),
  FOREIGN KEY (tenant_id, template_id)
    REFERENCES document_merge_templates (tenant_id, template_id)
);
CREATE TABLE document_merge_jobs (
  tenant_id text NOT NULL,
  job_id text NOT NULL,
  template_id text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('personal','tenant')),
  subject_id text NOT NULL,
  format text NOT NULL CHECK (format IN ('txt','html','pdf')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','ready','failed',
                      'expired','revoked','deletion_pending')),
  requested_by text NOT NULL,
  client_request_key text NOT NULL,
  payload_hash text NOT NULL,
  failure_reason text,
  record_count integer CHECK (record_count IS NULL OR record_count >= 0),
  excluded_other_record_count integer NOT NULL DEFAULT 0
    CHECK (excluded_other_record_count >= 0),
  incomplete_record_count integer NOT NULL DEFAULT 0
    CHECK (incomplete_record_count >= 0),
  sensitive_field_count integer NOT NULL DEFAULT 0
    CHECK (sensitive_field_count >= 0),
  deletion_state text NOT NULL DEFAULT 'not_needed'
    CHECK (deletion_state IN ('none','pending','confirmed',
                              'not_needed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  download_count integer NOT NULL DEFAULT 0
    CHECK (download_count >= 0),
  expiry_tick bigint,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, job_id),
  UNIQUE (tenant_id, requested_by, client_request_key),
  FOREIGN KEY (tenant_id, template_id)
    REFERENCES document_merge_templates (tenant_id, template_id),
  CHECK (subject_type <> 'personal' OR subject_id = requested_by),
  CHECK (subject_type <> 'tenant' OR subject_id = tenant_id),
  CHECK (status <> 'ready'
         OR (record_count IS NOT NULL AND expiry_tick IS NOT NULL))
);
CREATE TABLE document_merge_files (
  tenant_id text NOT NULL,
  job_id text NOT NULL,
  storage_ref text NOT NULL,
  content_hash text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  PRIMARY KEY (tenant_id, job_id),
  FOREIGN KEY (tenant_id, job_id)
    REFERENCES document_merge_jobs (tenant_id, job_id)
);
CREATE TABLE document_merge_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require
-- the host to mark the session with a bound document-merge staff
-- grant (app.document_merge_staff). With no setting, no row matches.
ALTER TABLE document_merge_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_merge_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE document_merge_template_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_merge_template_fields FORCE ROW LEVEL SECURITY;
ALTER TABLE document_merge_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_merge_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE document_merge_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_merge_files FORCE ROW LEVEL SECURITY;
ALTER TABLE document_merge_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_merge_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY document_merge_templates_tenant
  ON document_merge_templates
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY document_merge_template_fields_tenant
  ON document_merge_template_fields
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY document_merge_jobs_tenant ON document_merge_jobs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY document_merge_files_tenant ON document_merge_files
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY document_merge_audit_staff ON document_merge_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.document_merge_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.document_merge_staff', true) = 'true');

-- Steps 836-840 data export. Prefixed names avoid collisions with
-- other modules (chunk names export_jobs/export_files/export_scopes/
-- export_downloads map onto these). Only own or own-tenant data may
-- be exported: subject is bound to the requester or their tenant,
-- there is no column for exported content, a download URL, a raw
-- token or a self-declared ready flag, and no date/time column
-- (expiry is an opaque host tick), so no time promise is stored.
-- A ready file requires a storage reference, size and hash; a
-- download grant is stored only as a hash and is single-use.
-- NOT applied to any live database by this change.
CREATE TABLE data_export_jobs (
  tenant_id text NOT NULL,
  export_id text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('personal','tenant')),
  subject_id text NOT NULL,
  format text NOT NULL CHECK (format IN ('json','csv')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','ready','link_issued',
                      'failed','expired','revoked',
                      'deletion_pending')),
  requested_by text NOT NULL,
  client_request_key text NOT NULL,
  payload_hash text NOT NULL,
  failure_reason text,
  record_count integer CHECK (record_count IS NULL OR record_count >= 0),
  excluded_other_record_count integer NOT NULL DEFAULT 0
    CHECK (excluded_other_record_count >= 0),
  sensitive_field_count integer NOT NULL DEFAULT 0
    CHECK (sensitive_field_count >= 0),
  deletion_state text NOT NULL DEFAULT 'not_needed'
    CHECK (deletion_state IN ('none','pending','confirmed',
                              'not_needed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expiry_tick bigint,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, export_id),
  UNIQUE (tenant_id, requested_by, client_request_key),
  CHECK (subject_type <> 'personal' OR subject_id = requested_by),
  CHECK (subject_type <> 'tenant' OR subject_id = tenant_id),
  CHECK (status NOT IN ('ready','link_issued')
         OR (record_count IS NOT NULL AND expiry_tick IS NOT NULL))
);
CREATE TABLE data_export_scopes (
  tenant_id text NOT NULL,
  export_id text NOT NULL,
  scope text NOT NULL
    CHECK (scope IN ('profile','content','files_metadata',
                     'orders','activity')),
  PRIMARY KEY (tenant_id, export_id, scope),
  FOREIGN KEY (tenant_id, export_id)
    REFERENCES data_export_jobs (tenant_id, export_id)
);
CREATE TABLE data_export_files (
  tenant_id text NOT NULL,
  export_id text NOT NULL,
  storage_ref text NOT NULL,
  content_hash text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  PRIMARY KEY (tenant_id, export_id),
  FOREIGN KEY (tenant_id, export_id)
    REFERENCES data_export_jobs (tenant_id, export_id)
);
CREATE TABLE data_export_downloads (
  tenant_id text NOT NULL,
  export_id text NOT NULL,
  grant_hash text NOT NULL UNIQUE,
  delivery_ref text NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, export_id),
  FOREIGN KEY (tenant_id, export_id)
    REFERENCES data_export_jobs (tenant_id, export_id)
);
CREATE TABLE data_export_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound data-export staff grant
-- (app.data_export_staff). With no setting present, no row matches.
ALTER TABLE data_export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_export_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE data_export_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_export_scopes FORCE ROW LEVEL SECURITY;
ALTER TABLE data_export_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_export_files FORCE ROW LEVEL SECURITY;
ALTER TABLE data_export_downloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_export_downloads FORCE ROW LEVEL SECURITY;
ALTER TABLE data_export_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_export_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY data_export_jobs_tenant ON data_export_jobs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_export_scopes_tenant ON data_export_scopes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_export_files_tenant ON data_export_files
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_export_downloads_tenant ON data_export_downloads
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_export_audit_staff ON data_export_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.data_export_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.data_export_staff', true) = 'true');

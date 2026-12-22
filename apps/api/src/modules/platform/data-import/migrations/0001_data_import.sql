-- Steps 841-845 data import. Prefixed names avoid collisions with
-- other modules (chunk names import_jobs/import_rows/import_errors/
-- import_mappings/import_rollbacks map onto these). Imported rows
-- land only in the requester's own tenant scope: subject is bound
-- to the requester or their tenant, there is no column for a raw
-- source file, a self-declared committed flag or another tenant,
-- and no date/time column, so no time promise is stored. Counts
-- must reconcile: total = valid + error + duplicate, and a fully
-- committed job must have written every row (partial is separate).
-- NOT applied to any live database by this change.
CREATE TABLE data_import_jobs (
  tenant_id text NOT NULL,
  import_id text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('personal','tenant')),
  subject_id text NOT NULL,
  target_scope text NOT NULL
    CHECK (target_scope IN ('contacts','content','products',
                            'members','records')),
  format text NOT NULL CHECK (format IN ('csv','json')),
  file_name text NOT NULL,
  duplicate_policy text NOT NULL
    CHECK (duplicate_policy IN ('skip_duplicates','reject_duplicates')),
  unique_key_field text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','staged','dry_run_ready','committing',
                      'committed','partially_committed','failed',
                      'revoked','rollback_pending','rolled_back')),
  requested_by text NOT NULL,
  client_request_key text NOT NULL,
  payload_hash text NOT NULL,
  failure_reason text,
  total_rows integer CHECK (total_rows IS NULL OR total_rows >= 0),
  valid_rows integer CHECK (valid_rows IS NULL OR valid_rows >= 0),
  error_rows integer CHECK (error_rows IS NULL OR error_rows >= 0),
  duplicate_rows integer
    CHECK (duplicate_rows IS NULL OR duplicate_rows >= 0),
  written_rows integer CHECK (written_rows IS NULL OR written_rows >= 0),
  skipped_rows integer CHECK (skipped_rows IS NULL OR skipped_rows >= 0),
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  content_hash text,
  deletion_state text NOT NULL DEFAULT 'not_needed'
    CHECK (deletion_state IN ('none','pending','confirmed',
                              'not_needed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, import_id),
  UNIQUE (tenant_id, requested_by, client_request_key),
  CHECK (subject_type <> 'personal' OR subject_id = requested_by),
  CHECK (subject_type <> 'tenant' OR subject_id = tenant_id),
  CHECK (target_scope <> 'members' OR subject_type = 'tenant'),
  CHECK (total_rows IS NULL OR valid_rows IS NULL
         OR total_rows = valid_rows + error_rows + duplicate_rows),
  CHECK (status <> 'committed'
         OR (written_rows = total_rows AND skipped_rows = 0)),
  CHECK (status <> 'partially_committed'
         OR (written_rows > 0 AND written_rows < total_rows
             AND written_rows + skipped_rows = total_rows))
);
CREATE TABLE data_import_mappings (
  tenant_id text NOT NULL,
  import_id text NOT NULL,
  source_column text NOT NULL,
  target_field text NOT NULL,
  PRIMARY KEY (tenant_id, import_id, source_column),
  UNIQUE (tenant_id, import_id, target_field),
  FOREIGN KEY (tenant_id, import_id)
    REFERENCES data_import_jobs (tenant_id, import_id)
);
-- Staged rows are private to the tenant and never leave through
-- the error report (which carries row number, code and field only).
CREATE TABLE data_import_rows (
  tenant_id text NOT NULL,
  import_id text NOT NULL,
  row_number integer NOT NULL CHECK (row_number >= 1),
  payload jsonb NOT NULL,
  row_state text NOT NULL DEFAULT 'staged'
    CHECK (row_state IN ('staged','valid','error','duplicate',
                         'written','skipped')),
  written_ref text,
  PRIMARY KEY (tenant_id, import_id, row_number),
  FOREIGN KEY (tenant_id, import_id)
    REFERENCES data_import_jobs (tenant_id, import_id)
);
CREATE TABLE data_import_errors (
  tenant_id text NOT NULL,
  import_id text NOT NULL,
  row_number integer NOT NULL CHECK (row_number >= 1),
  code text NOT NULL,
  field text,
  PRIMARY KEY (tenant_id, import_id, row_number, code),
  FOREIGN KEY (tenant_id, import_id)
    REFERENCES data_import_jobs (tenant_id, import_id)
);
CREATE TABLE data_import_rollbacks (
  tenant_id text NOT NULL,
  import_id text NOT NULL,
  rollback_state text NOT NULL DEFAULT 'pending'
    CHECK (rollback_state IN ('pending','confirmed')),
  rolled_back_count integer
    CHECK (rolled_back_count IS NULL OR rolled_back_count >= 0),
  PRIMARY KEY (tenant_id, import_id),
  FOREIGN KEY (tenant_id, import_id)
    REFERENCES data_import_jobs (tenant_id, import_id)
);
CREATE TABLE data_import_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound data-import staff grant
-- (app.data_import_staff). With no setting present, no row matches.
ALTER TABLE data_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_import_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE data_import_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_import_mappings FORCE ROW LEVEL SECURITY;
ALTER TABLE data_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_import_rows FORCE ROW LEVEL SECURITY;
ALTER TABLE data_import_errors ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_import_errors FORCE ROW LEVEL SECURITY;
ALTER TABLE data_import_rollbacks ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_import_rollbacks FORCE ROW LEVEL SECURITY;
ALTER TABLE data_import_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_import_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY data_import_jobs_tenant ON data_import_jobs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_import_mappings_tenant ON data_import_mappings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_import_rows_tenant ON data_import_rows
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_import_errors_tenant ON data_import_errors
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_import_rollbacks_tenant ON data_import_rollbacks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY data_import_audit_staff ON data_import_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.data_import_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.data_import_staff', true) = 'true');

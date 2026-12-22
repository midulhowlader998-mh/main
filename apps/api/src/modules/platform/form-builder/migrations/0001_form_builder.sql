-- Steps 871-875 form builder. Prefixed names avoid collisions with
-- other modules (chunk names forms/form_fields/form_submissions/
-- form_submission_files/form_notifications map onto these). There is
-- no column for a script, a formula, an arbitrary pattern, a webhook
-- or a date/time, so a form cannot carry code or a backdated state
-- at rest. Sensitive collection is barred at rest too: slugs and
-- field keys naming password, token, secret, otp, card or credential
-- data cannot be inserted. A stored submission requires a store
-- reference from the bound submission port (unbound stays pending);
-- a sent notification requires a notification reference from the
-- bound notification port (unbound stays not_sent). NOT applied to
-- any live database.
CREATE TABLE form_builder_forms (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{1,63}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','archived')),
  submissions_open boolean NOT NULL DEFAULT true,
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text, description_en text,
  success_message_bn text NOT NULL, success_message_en text NOT NULL,
  notify_email text,
  created_by text NOT NULL,
  archive_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  CHECK (slug !~ '(password|passwd|token|secret|otp|credential|card)'),
  CHECK (status <> 'archived' OR archive_reason IS NOT NULL),
  CHECK (status <> 'archived' OR submissions_open = false)
);
CREATE TABLE form_builder_fields (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  field_key text NOT NULL
    CHECK (field_key ~ '^[a-z][a-z0-9_-]{1,63}$'),
  position integer NOT NULL CHECK (position >= 1),
  type text NOT NULL
    CHECK (type IN ('text','long_text','number','date','boolean',
                    'choice','multi_choice','file')),
  label_bn text NOT NULL, label_en text NOT NULL,
  help_bn text, help_en text,
  required boolean NOT NULL DEFAULT false,
  classification text NOT NULL DEFAULT 'standard'
    CHECK (classification IN ('standard','personal')),
  sensitive boolean NOT NULL DEFAULT false,
  purpose_bn text, purpose_en text,
  options jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(options) = 'array'),
  validation jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(validation) = 'object'),
  visibility jsonb
    CHECK (visibility IS NULL OR jsonb_typeof(visibility) = 'object'),
  PRIMARY KEY (tenant_id, slug, field_key),
  UNIQUE (tenant_id, slug, position),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES form_builder_forms (tenant_id, slug),
  CHECK (field_key !~
    '(password|passwd|token|secret|otp|credential|card)'),
  CHECK (classification <> 'personal'
         OR (purpose_bn IS NOT NULL AND purpose_en IS NOT NULL)),
  CHECK (sensitive = false OR classification = 'personal')
);
CREATE TABLE form_builder_submissions (
  tenant_id text NOT NULL,
  submission_id text NOT NULL,
  slug text NOT NULL,
  submitter_id text NOT NULL,
  idempotency_key text NOT NULL,
  values_digest text NOT NULL,
  values jsonb NOT NULL CHECK (jsonb_typeof(values) = 'object'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','stored')),
  store_ref text,
  review_status text NOT NULL DEFAULT 'unreviewed'
    CHECK (review_status IN ('unreviewed','reviewed')),
  PRIMARY KEY (tenant_id, submission_id),
  UNIQUE (tenant_id, slug, submitter_id, idempotency_key),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES form_builder_forms (tenant_id, slug),
  CHECK (status <> 'stored' OR store_ref IS NOT NULL)
);
CREATE INDEX form_builder_submissions_form
  ON form_builder_submissions (tenant_id, slug, status);
CREATE TABLE form_builder_submission_files (
  tenant_id text NOT NULL,
  submission_id text NOT NULL,
  field_key text NOT NULL,
  file_ref text NOT NULL,
  mime_type text NOT NULL
    CHECK (mime_type IN ('application/pdf','image/png',
                         'image/jpeg','image/webp','text/plain')),
  size_bytes integer NOT NULL
    CHECK (size_bytes >= 1 AND size_bytes <= 26214400),
  verification_ref text NOT NULL,
  PRIMARY KEY (tenant_id, submission_id, field_key),
  FOREIGN KEY (tenant_id, submission_id)
    REFERENCES form_builder_submissions (tenant_id, submission_id)
);
CREATE TABLE form_builder_notifications (
  tenant_id text NOT NULL,
  submission_id text NOT NULL,
  notify_email text,
  status text NOT NULL DEFAULT 'not_sent'
    CHECK (status IN ('not_configured','not_sent','sent','failed')),
  notification_ref text,
  PRIMARY KEY (tenant_id, submission_id),
  FOREIGN KEY (tenant_id, submission_id)
    REFERENCES form_builder_submissions (tenant_id, submission_id),
  CHECK (status <> 'sent' OR notification_ref IS NOT NULL),
  CHECK (status <> 'not_configured' OR notify_email IS NULL)
);
CREATE TABLE form_builder_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound form-builder staff grant
-- (app.form_builder_staff). Submission-viewer separation (editors do
-- not read submissions, sensitive values masked) is enforced in the
-- service layer above this tenant boundary. With no setting
-- present, no row matches.
ALTER TABLE form_builder_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_builder_forms FORCE ROW LEVEL SECURITY;
ALTER TABLE form_builder_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_builder_fields FORCE ROW LEVEL SECURITY;
ALTER TABLE form_builder_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_builder_submissions FORCE ROW LEVEL SECURITY;
ALTER TABLE form_builder_submission_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_builder_submission_files FORCE ROW LEVEL SECURITY;
ALTER TABLE form_builder_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_builder_notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE form_builder_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_builder_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY form_builder_forms_tenant ON form_builder_forms
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY form_builder_fields_tenant ON form_builder_fields
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY form_builder_submissions_tenant
  ON form_builder_submissions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY form_builder_submission_files_tenant
  ON form_builder_submission_files
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY form_builder_notifications_tenant
  ON form_builder_notifications
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY form_builder_audit_staff ON form_builder_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.form_builder_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.form_builder_staff', true) = 'true');

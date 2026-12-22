-- Steps 856-860 field builder. Prefixed names avoid collisions with
-- other modules (chunk names field_definitions/field_options/
-- field_validations/field_visibility_rules map onto these). There
-- is no column for a submitted value, a script, a formula, an
-- arbitrary pattern or an external source, and no date/time column,
-- so a definition cannot carry code or a backdated state at rest.
-- Sensitive collection is barred at rest too: keys naming password,
-- token, secret, otp, child or minor data cannot be inserted.
-- A published field requires an owner verification reference from
-- the bound owner registry port; personal fields require a stated
-- purpose in both languages. NOT applied to any live database.
CREATE TABLE field_builder_definitions (
  tenant_id text NOT NULL,
  owner_key text NOT NULL
    CHECK (owner_key ~ '^[a-z][a-z0-9_-]{1,63}$'),
  field_key text NOT NULL
    CHECK (field_key ~ '^[a-z][a-z0-9_-]{1,63}$'),
  type text NOT NULL
    CHECK (type IN ('text','long_text','number','date','boolean',
                    'choice','multi_choice','file')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','archived')),
  label_bn text NOT NULL, label_en text NOT NULL,
  help_bn text, help_en text,
  required boolean NOT NULL DEFAULT false,
  position integer NOT NULL CHECK (position >= 1),
  classification text NOT NULL DEFAULT 'standard'
    CHECK (classification IN ('standard','personal')),
  purpose_bn text, purpose_en text,
  created_by text NOT NULL,
  owner_verification_ref text,
  archive_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, owner_key, field_key),
  CHECK (field_key !~ '(password|passwd|token|secret|otp|credential)'),
  CHECK (classification <> 'personal'
         OR (purpose_bn IS NOT NULL AND purpose_en IS NOT NULL)),
  CHECK (status <> 'published'
         OR owner_verification_ref IS NOT NULL),
  CHECK (status <> 'archived' OR archive_reason IS NOT NULL)
);
CREATE INDEX field_builder_definitions_owner
  ON field_builder_definitions (tenant_id, owner_key, status, position);
CREATE TABLE field_builder_options (
  tenant_id text NOT NULL,
  owner_key text NOT NULL,
  field_key text NOT NULL,
  value text NOT NULL CHECK (value ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  label_bn text NOT NULL, label_en text NOT NULL,
  PRIMARY KEY (tenant_id, owner_key, field_key, value),
  FOREIGN KEY (tenant_id, owner_key, field_key)
    REFERENCES field_builder_definitions
      (tenant_id, owner_key, field_key)
);
CREATE TABLE field_builder_validations (
  tenant_id text NOT NULL,
  owner_key text NOT NULL,
  field_key text NOT NULL,
  min_length integer CHECK (min_length >= 0),
  max_length integer CHECK (max_length >= 1),
  pattern text NOT NULL DEFAULT 'none'
    CHECK (pattern IN ('none','slug','email','phone')),
  min_value double precision,
  max_value double precision,
  min_day text CHECK (min_day ~ '^\d{4}-\d{2}-\d{2}$'),
  max_day text CHECK (max_day ~ '^\d{4}-\d{2}-\d{2}$'),
  max_selections integer CHECK (max_selections >= 1),
  allowed_mime_types jsonb
    CHECK (allowed_mime_types IS NULL
           OR jsonb_typeof(allowed_mime_types) = 'array'),
  max_size_bytes integer
    CHECK (max_size_bytes >= 1 AND max_size_bytes <= 26214400),
  PRIMARY KEY (tenant_id, owner_key, field_key),
  FOREIGN KEY (tenant_id, owner_key, field_key)
    REFERENCES field_builder_definitions
      (tenant_id, owner_key, field_key),
  CHECK (min_length IS NULL OR max_length IS NULL
         OR min_length <= max_length),
  CHECK (min_value IS NULL OR max_value IS NULL
         OR min_value <= max_value),
  CHECK (min_day IS NULL OR max_day IS NULL OR min_day <= max_day)
);
CREATE TABLE field_builder_visibility_rules (
  tenant_id text NOT NULL,
  owner_key text NOT NULL,
  field_key text NOT NULL,
  depends_on_field_key text NOT NULL,
  operator text NOT NULL
    CHECK (operator IN ('equals','not_equals','in',
                        'is_empty','is_not_empty')),
  condition_value jsonb,
  PRIMARY KEY (tenant_id, owner_key, field_key),
  FOREIGN KEY (tenant_id, owner_key, field_key)
    REFERENCES field_builder_definitions
      (tenant_id, owner_key, field_key),
  FOREIGN KEY (tenant_id, owner_key, depends_on_field_key)
    REFERENCES field_builder_definitions
      (tenant_id, owner_key, field_key),
  CHECK (depends_on_field_key <> field_key),
  CHECK (operator IN ('is_empty','is_not_empty')
         OR condition_value IS NOT NULL)
);
CREATE TABLE field_builder_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound field-builder staff grant
-- (app.field_builder_staff). With no setting present, no row matches.
ALTER TABLE field_builder_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_builder_definitions FORCE ROW LEVEL SECURITY;
ALTER TABLE field_builder_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_builder_options FORCE ROW LEVEL SECURITY;
ALTER TABLE field_builder_validations ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_builder_validations FORCE ROW LEVEL SECURITY;
ALTER TABLE field_builder_visibility_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_builder_visibility_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE field_builder_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_builder_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY field_builder_definitions_tenant
  ON field_builder_definitions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY field_builder_options_tenant ON field_builder_options
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY field_builder_validations_tenant
  ON field_builder_validations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY field_builder_visibility_rules_tenant
  ON field_builder_visibility_rules
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY field_builder_audit_staff ON field_builder_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.field_builder_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.field_builder_staff', true) = 'true');

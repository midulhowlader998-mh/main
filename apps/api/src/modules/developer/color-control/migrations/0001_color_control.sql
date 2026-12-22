-- Steps 706-710 colour control. NOT applied to any live database by
-- this change. A palette row stores semantic colour tokens only:
-- there is no column for raw CSS, scripts or external addresses, so
-- a palette cannot carry them at rest. The publish gate is kept by
-- CHECKs (published/yanked implies an approved review, and a palette
-- with colour-vision warnings cannot publish without acknowledgement),
-- brand overrides are a tenant row whose resolved modes were contrast
-- checked by the service, and is_live is pinned false because the
-- screen materialization port is not connected.
CREATE TABLE color_control_palettes (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9-]{2,39}$'
    AND slug NOT IN ('screen','tokens','contrast-check','brand','admin','preview')),
  owner_tenant_id text NOT NULL,
  owner_id text NOT NULL,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','approved','rejected','published','yanked')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  name_bn text, name_en text,
  description_bn text, description_en text,
  modes jsonb NOT NULL CHECK (jsonb_typeof(modes) = 'object'
    AND modes ? 'light' AND modes ? 'dark' AND modes ? 'paper'),
  status_indicators jsonb NOT NULL CHECK (jsonb_typeof(status_indicators) = 'object'),
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(warnings) = 'array'),
  filled_tokens jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(filled_tokens) = 'array'),
  colorblind_acknowledged boolean NOT NULL DEFAULT false,
  reviewer_id text,
  review_decision text CHECK (review_decision IN ('approved','rejected')),
  review_reason text,
  yank_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (name_bn IS NOT NULL OR name_en IS NOT NULL),
  CHECK (status NOT IN ('approved','published','yanked') OR review_decision = 'approved'),
  CHECK (status <> 'rejected' OR (review_decision = 'rejected' AND review_reason IS NOT NULL)),
  CHECK (status <> 'yanked' OR yank_reason IS NOT NULL),
  CHECK (status <> 'published' OR jsonb_array_length(warnings) = 0
    OR colorblind_acknowledged),
  CHECK (reviewer_id IS NULL OR review_decision IS NOT NULL)
);
CREATE INDEX color_control_palettes_status ON color_control_palettes (status);
CREATE INDEX color_control_palettes_owner ON color_control_palettes (owner_tenant_id);
-- One brand assignment per tenant; apply replaces it in one transaction
-- so a half-applied brand cannot be written. Previous is kept for return.
-- Overrides may name only the brand token subset; the service enforces
-- the subset and re-checks contrast on the resolved modes before write.
CREATE TABLE color_control_brand_assignments (
  tenant_id text PRIMARY KEY,
  slug text NOT NULL REFERENCES color_control_palettes (slug),
  overrides jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(overrides) = 'object'),
  resolved_modes jsonb NOT NULL CHECK (jsonb_typeof(resolved_modes) = 'object'),
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(warnings) = 'array'),
  previous_slug text REFERENCES color_control_palettes (slug),
  previous_overrides jsonb,
  previous_resolved_modes jsonb,
  previous_warnings jsonb,
  fallback_required boolean NOT NULL DEFAULT false,
  is_live boolean NOT NULL DEFAULT false CHECK (is_live = false),
  applied_by text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
-- Contrast results recorded at create, submit, publish and brand apply,
-- so a publish decision can be re-counted instead of trusted.
CREATE TABLE color_control_contrast_log (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  slug text NOT NULL,
  total_pairs integer NOT NULL CHECK (total_pairs >= 0),
  passed_pairs integer NOT NULL CHECK (passed_pairs >= 0 AND passed_pairs <= total_pairs),
  failed_pairs integer NOT NULL CHECK (failed_pairs >= 0),
  warning_count integer NOT NULL CHECK (warning_count >= 0),
  at timestamptz NOT NULL DEFAULT now(),
  CHECK (passed_pairs + failed_pairs = total_pairs)
);
CREATE INDEX color_control_contrast_log_slug ON color_control_contrast_log (slug);
CREATE TABLE color_control_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing. Catalogue rows are
-- readable for public palettes or the owner tenant; the service still
-- enforces published-only visibility for other tenants.
ALTER TABLE color_control_palettes ENABLE ROW LEVEL SECURITY;
ALTER TABLE color_control_palettes FORCE ROW LEVEL SECURITY;
CREATE POLICY color_control_palettes_read ON color_control_palettes
  USING (visibility = 'public'
    OR owner_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (owner_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE color_control_brand_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE color_control_brand_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY color_control_brand_assignments_tenant ON color_control_brand_assignments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE color_control_contrast_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE color_control_contrast_log FORCE ROW LEVEL SECURITY;
CREATE POLICY color_control_contrast_log_tenant ON color_control_contrast_log
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE color_control_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE color_control_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY color_control_audit_tenant ON color_control_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

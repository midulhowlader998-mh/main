-- Steps 701-705 design system. Prefixed names avoid collisions with
-- the existing design/accessibility tables (design_tokens there).
-- Tokens and components are declarative jsonb only: there is no
-- column for server code, scripts, raw HTML/CSS or external URLs,
-- so a design version cannot carry them at rest. The service
-- validates the declarative shape and WCAG contrast gate; the
-- CHECKs below keep the publish gate honest even for a buggy caller:
-- published implies an independent reviewer approved it and the
-- gate passed. NOT applied to any live database by this change.
CREATE TABLE design_system_versions (
  version text PRIMARY KEY
    CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','approved','rejected',
                      'published','yanked')),
  name_bn text NOT NULL,
  name_en text NOT NULL,
  design jsonb NOT NULL CHECK (jsonb_typeof(design) = 'object'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by text NOT NULL,
  submitted_by text,
  reviewer_id text,
  review_decision text CHECK (review_decision IN ('approved','rejected')),
  review_reason text,
  gate_ok boolean NOT NULL DEFAULT false,
  yank_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('approved','published','yanked')
         OR (review_decision = 'approved' AND reviewer_id IS NOT NULL)),
  CHECK (reviewer_id IS NULL OR reviewer_id <> created_by),
  CHECK (status <> 'published' OR gate_ok),
  CHECK (status <> 'rejected'
         OR (review_decision = 'rejected' AND review_reason IS NOT NULL)),
  CHECK (status <> 'yanked' OR yank_reason IS NOT NULL)
);
CREATE INDEX design_system_versions_status
  ON design_system_versions (status);
-- At most one current published pointer row (platform scope).
CREATE TABLE design_system_current (
  id integer PRIMARY KEY CHECK (id = 1),
  version text REFERENCES design_system_versions (version)
);
-- Tenant overrides: brand-token subset only, enforced by the
-- service contrast check; tenant_id scopes every row. No logo URL
-- column: initials are derived from the display name.
CREATE TABLE design_system_tenant_overrides (
  tenant_id text PRIMARY KEY,
  overrides jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(overrides) = 'object'),
  display_name_bn text,
  display_name_en text,
  based_on_version text REFERENCES design_system_versions (version),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE design_system_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok',
  at timestamptz NOT NULL DEFAULT now()
);
-- Row-level security is the production boundary: published versions
-- are readable by any tenant session, drafts only when the host
-- marks the session as design staff (super-admin/reviewer grant);
-- overrides are strictly tenant-scoped; audit is staff-only.
-- With no setting present, no draft, override or audit row matches.
ALTER TABLE design_system_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE design_system_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE design_system_current ENABLE ROW LEVEL SECURITY;
ALTER TABLE design_system_current FORCE ROW LEVEL SECURITY;
ALTER TABLE design_system_tenant_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE design_system_tenant_overrides FORCE ROW LEVEL SECURITY;
ALTER TABLE design_system_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE design_system_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY design_system_versions_read ON design_system_versions
  FOR SELECT USING (status = 'published'
    OR current_setting('app.design_system_staff', true) = 'true');
CREATE POLICY design_system_versions_write ON design_system_versions
  FOR ALL USING (current_setting('app.design_system_staff', true) = 'true')
  WITH CHECK (current_setting('app.design_system_staff', true) = 'true');
CREATE POLICY design_system_current_read ON design_system_current
  FOR SELECT USING (true);
CREATE POLICY design_system_current_write ON design_system_current
  FOR ALL USING (current_setting('app.design_system_staff', true) = 'true')
  WITH CHECK (current_setting('app.design_system_staff', true) = 'true');
CREATE POLICY design_system_overrides_tenant
  ON design_system_tenant_overrides
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY design_system_audit_staff ON design_system_audit
  USING (current_setting('app.design_system_staff', true) = 'true')
  WITH CHECK (current_setting('app.design_system_staff', true) = 'true');

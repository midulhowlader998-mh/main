-- Steps 601-605 mini-app structure. Prefixed names avoid collisions with
-- existing developer tables. Declarative manifests only: the manifest
-- jsonb CHECK rejects top-level code/script/eval fields (the service
-- rejects them at every nesting level), and there is no column for
-- executable code, external URLs or runtime sessions beyond a launch
-- ledger. NOT applied to any live database by this change.
CREATE TABLE mini_app_structure_apps (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9-]{2,39}$'),
  owner_tenant_id text NOT NULL,
  owner_id text NOT NULL,
  visibility text NOT NULL DEFAULT 'public'
    CHECK (visibility IN ('public','private')),
  current_published text
);
CREATE TABLE mini_app_structure_versions (
  slug text NOT NULL REFERENCES mini_app_structure_apps(slug),
  version text NOT NULL CHECK (version ~ '^\d+\.\d+\.\d+$'),
  owner_tenant_id text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('public','private')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','approved','rejected','published','yanked')),
  manifest jsonb NOT NULL
    CHECK (NOT (manifest ?| ARRAY['code','script','scripts','eval','command',
      'exec','function','html','css','wasm','url','href','endpoint','fetch']))
    CHECK (manifest->>'originalWorkAttestation' = 'true'),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  copy_hold boolean NOT NULL DEFAULT false,
  copy_suspect_of text,
  review_note text,
  yank_reason text,
  CHECK (status <> 'yanked' OR yank_reason IS NOT NULL),
  CHECK (NOT copy_hold OR status = 'submitted'),
  PRIMARY KEY (slug, version)
);
CREATE TABLE mini_app_structure_launches (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  actor_id text NOT NULL,
  slug text NOT NULL, version text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('launched','failed')),
  code text,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE mini_app_structure_events (
  seq bigint PRIMARY KEY, event_type text NOT NULL,
  actor_id text NOT NULL, role text NOT NULL, tenant_id text,
  slug text, version text
);
-- Tenant isolation: unset tenant matches nothing. Owner-tenant rows are
-- visible to their tenant; published public versions are readable by any
-- tenant session; staff roles (reviewer/security/super_admin) see all
-- for review. Private and unpublished rows never cross tenants.
ALTER TABLE mini_app_structure_apps ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_structure_apps FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_structure_apps_tenant ON mini_app_structure_apps FOR ALL
  USING (
    owner_tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
    OR NULLIF(current_setting('app.role', true), '')
       IN ('reviewer','security_operator','super_admin')
    OR (visibility = 'public' AND current_published IS NOT NULL
        AND NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL))
  WITH CHECK (
    owner_tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
    OR NULLIF(current_setting('app.role', true), '') = 'super_admin');
ALTER TABLE mini_app_structure_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_structure_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_structure_versions_tenant ON mini_app_structure_versions FOR ALL
  USING (
    owner_tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
    OR NULLIF(current_setting('app.role', true), '')
       IN ('reviewer','security_operator','super_admin')
    OR (visibility = 'public' AND status = 'published'
        AND NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL))
  WITH CHECK (
    owner_tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
    OR NULLIF(current_setting('app.role', true), '')
       IN ('reviewer','super_admin'));
ALTER TABLE mini_app_structure_launches ENABLE ROW LEVEL SECURITY;
ALTER TABLE mini_app_structure_launches FORCE ROW LEVEL SECURITY;
CREATE POLICY mini_app_structure_launches_tenant ON mini_app_structure_launches FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

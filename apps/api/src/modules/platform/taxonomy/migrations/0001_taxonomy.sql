-- Steps 861-865 taxonomy. Prefixed names avoid collisions with other
-- modules (chunk names taxonomies/taxonomy_terms/term_assignments/
-- term_aliases map onto these). Another tenant's classification can
-- never be borrowed: every row carries tenant_id and RLS binds it.
-- The term tree cannot cycle (parent must differ from the term; the
-- service additionally rejects descendant parents and depth > 5,
-- which a row CHECK cannot express) and there is no date/time
-- column, so no backdated structure can be claimed at rest. An
-- assignment is 'confirmed' only with a visibility from the bound
-- content port; 'unknown' keeps visibility 'unknown' — there is no
-- self-declared confirmed/indexed flag. NOT applied to any live
-- database by this change.
CREATE TABLE platform_taxonomy_taxonomies (
  tenant_id text NOT NULL,
  taxonomy_key text NOT NULL
    CHECK (taxonomy_key ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  kind text NOT NULL CHECK (kind IN ('hierarchical','flat')),
  name_bn text NOT NULL, name_en text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  index_state text NOT NULL DEFAULT 'unknown'
    CHECK (index_state IN ('indexed','unknown')),
  index_reason text,
  index_ref text,
  created_by text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, taxonomy_key),
  CHECK (index_state <> 'indexed' OR index_ref IS NOT NULL)
);
CREATE TABLE platform_taxonomy_terms (
  tenant_id text NOT NULL,
  taxonomy_key text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  name_bn text NOT NULL, name_en text NOT NULL,
  parent_slug text,
  sort_order integer NOT NULL DEFAULT 0
    CHECK (sort_order >= 0 AND sort_order <= 100000),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  merged_into text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, taxonomy_key, slug),
  FOREIGN KEY (tenant_id, taxonomy_key)
    REFERENCES platform_taxonomy_taxonomies (tenant_id, taxonomy_key),
  FOREIGN KEY (tenant_id, taxonomy_key, parent_slug)
    REFERENCES platform_taxonomy_terms (tenant_id, taxonomy_key, slug),
  CHECK (parent_slug IS NULL OR parent_slug <> slug),
  CHECK (merged_into IS NULL OR merged_into <> slug),
  CHECK (merged_into IS NULL OR status = 'withdrawn')
);
CREATE INDEX platform_taxonomy_terms_parent
  ON platform_taxonomy_terms (tenant_id, taxonomy_key, parent_slug,
                              sort_order);
CREATE TABLE platform_taxonomy_assignments (
  tenant_id text NOT NULL,
  taxonomy_key text NOT NULL,
  term_slug text NOT NULL,
  entry_ref text NOT NULL,
  state text NOT NULL DEFAULT 'unknown'
    CHECK (state IN ('confirmed','unknown')),
  visibility text NOT NULL DEFAULT 'unknown'
    CHECK (visibility IN ('published','draft','unknown')),
  reason text,
  assigned_by text NOT NULL,
  PRIMARY KEY (tenant_id, taxonomy_key, term_slug, entry_ref),
  FOREIGN KEY (tenant_id, taxonomy_key, term_slug)
    REFERENCES platform_taxonomy_terms (tenant_id, taxonomy_key, slug),
  CHECK ((state = 'confirmed' AND visibility IN ('published','draft'))
      OR (state = 'unknown' AND visibility = 'unknown'))
);
CREATE INDEX platform_taxonomy_assignments_term
  ON platform_taxonomy_assignments (tenant_id, taxonomy_key, term_slug,
                                    state);
CREATE TABLE platform_taxonomy_aliases (
  tenant_id text NOT NULL,
  taxonomy_key text NOT NULL,
  alias text NOT NULL CHECK (alias ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  term_slug text NOT NULL,
  PRIMARY KEY (tenant_id, taxonomy_key, alias),
  FOREIGN KEY (tenant_id, taxonomy_key, term_slug)
    REFERENCES platform_taxonomy_terms (tenant_id, taxonomy_key, slug)
);
CREATE TABLE platform_taxonomy_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound taxonomy staff grant
-- (app.taxonomy_staff). With no setting present, no row matches.
ALTER TABLE platform_taxonomy_taxonomies ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_taxonomies FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_terms FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_aliases FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_taxonomy_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_taxonomy_taxonomies_tenant
  ON platform_taxonomy_taxonomies
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_taxonomy_terms_tenant
  ON platform_taxonomy_terms
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_taxonomy_assignments_tenant
  ON platform_taxonomy_assignments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_taxonomy_aliases_tenant
  ON platform_taxonomy_aliases
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_taxonomy_audit_staff
  ON platform_taxonomy_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.taxonomy_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.taxonomy_staff', true) = 'true');

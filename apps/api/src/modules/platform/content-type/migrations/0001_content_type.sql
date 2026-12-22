-- Steps 851-855 content type. Prefixed names avoid collisions with
-- other modules (chunk names content_types/content_type_versions/
-- content_entries/content_entry_revisions map onto these). Tenant
-- defined digital and physical content schemas: purpose includes
-- physical_product/inventory/warehouse/restaurant_order/
-- travel_booking/marketplace_listing for platform sellers
-- (2026-12-21 correction; the owner sells no physical goods
-- himself). A type definition alone enables no checkout or
-- fulfilment. Social-feed posts stay out of current scope.
-- Child safety class is bound in
-- the definition (child_directed is never public; adult_only is
-- always entitled). Published requires a publication reference from
-- the bound publish port; publish_pending carries none, so an
-- unconnected port can never look published at rest. No date/time
-- column anywhere. NOT applied to any live database by this change.
CREATE TABLE content_type_types (
  tenant_id text NOT NULL,
  type_key text NOT NULL CHECK (type_key ~ '^[a-z][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','active','retired','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text NOT NULL, description_en text NOT NULL,
  purpose text NOT NULL
    CHECK (purpose IN ('lesson','announcement','article',
                       'product_info','course_material','document',
                       'event_info','media_info','physical_product',
                       'inventory','warehouse','restaurant_order',
                       'travel_booking','marketplace_listing')),
  audience_class text NOT NULL
    CHECK (audience_class IN ('general','teen','child_directed',
                              'adult_only')),
  access_class text NOT NULL DEFAULT 'members'
    CHECK (access_class IN ('public','members','entitled')),
  publish_rule text NOT NULL DEFAULT 'review_required'
    CHECK (publish_rule IN ('review_required','editor_direct')),
  safeguarding_note_bn text, safeguarding_note_en text,
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  created_by text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, type_key),
  CHECK (audience_class <> 'child_directed'
         OR access_class <> 'public'),
  CHECK (audience_class = 'general'
         OR publish_rule = 'review_required'),
  CHECK (audience_class <> 'adult_only'
         OR access_class = 'entitled'),
  CHECK (audience_class NOT IN ('child_directed','teen')
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL))
);
CREATE TABLE content_type_versions (
  tenant_id text NOT NULL,
  type_key text NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  fields jsonb NOT NULL
    CHECK (jsonb_typeof(fields) = 'array'
           AND jsonb_array_length(fields) >= 1),
  PRIMARY KEY (tenant_id, type_key, schema_version),
  FOREIGN KEY (tenant_id, type_key)
    REFERENCES content_type_types (tenant_id, type_key)
);
CREATE TABLE content_type_entries (
  tenant_id text NOT NULL,
  type_key text NOT NULL,
  entry_id text NOT NULL CHECK (entry_id ~ '^[a-z][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','changes_requested',
                      'publish_pending','published','withdrawn')),
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  author_id text NOT NULL,
  reviewed_by text,
  values jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(values) = 'object'),
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, type_key, entry_id),
  FOREIGN KEY (tenant_id, type_key, schema_version)
    REFERENCES content_type_versions
      (tenant_id, type_key, schema_version),
  -- Publishing permission is separate from author permission, and a
  -- published entry must carry the publish port's reference.
  CHECK (status <> 'published'
         OR (publication_ref IS NOT NULL
             AND reviewed_by IS NOT NULL
             AND reviewed_by <> author_id)),
  CHECK (status <> 'publish_pending' OR publication_ref IS NULL)
);
CREATE INDEX content_type_entries_type
  ON content_type_entries (tenant_id, type_key, status);
CREATE TABLE content_type_revisions (
  tenant_id text NOT NULL,
  type_key text NOT NULL,
  entry_id text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  edited_by text NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  values jsonb NOT NULL CHECK (jsonb_typeof(values) = 'object'),
  PRIMARY KEY (tenant_id, type_key, entry_id, revision),
  FOREIGN KEY (tenant_id, type_key, entry_id)
    REFERENCES content_type_entries (tenant_id, type_key, entry_id)
);
CREATE TABLE content_type_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's definition or draft
-- does not exist). Staff roles have no policy path into tenant rows;
-- membership role checks stay in the service. With no tenant setting
-- present, no row matches.
ALTER TABLE content_type_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_type_types FORCE ROW LEVEL SECURITY;
ALTER TABLE content_type_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_type_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE content_type_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_type_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE content_type_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_type_revisions FORCE ROW LEVEL SECURITY;
ALTER TABLE content_type_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_type_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY content_type_types_tenant ON content_type_types
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY content_type_versions_tenant ON content_type_versions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY content_type_entries_tenant ON content_type_entries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY content_type_revisions_tenant ON content_type_revisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY content_type_audit_tenant ON content_type_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

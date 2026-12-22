-- Steps 911-915 CV site. Prefixed names avoid collisions with the
-- portfolio module (chunk names cv_profiles/cv_entries/cv_skills/
-- cv_exports map onto these). Every claim is self-declared and
-- unchecked at rest too: claim_status can only be
-- 'self_declared_unverified' and there is no credential-check
-- or endorsement column anywhere. Adult declaration is stored as a
-- declaration only (no age-check column and no identity
-- document number). Contact details are owner-controlled columns with a
-- separate exposure choice, hidden by default. Published requires
-- the publish port's reference and public visibility; pending
-- carries none, so an unconnected port can never look published at
-- rest. A ready export requires the export port's file reference.
-- No calendar/clock column anywhere; entry start/end are text
-- labels. NOT applied to any live database by this change.
CREATE TABLE platform_cv_profiles (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,63}$'),
  owner_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','publish_pending','published',
                      'withdrawn')),
  headline_bn text NOT NULL, headline_en text NOT NULL,
  summary_bn text NOT NULL, summary_en text NOT NULL,
  visibility text NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private','public')),
  contact_visibility text NOT NULL DEFAULT 'hidden'
    CHECK (contact_visibility IN ('hidden','employers','public')),
  contact_email text, contact_phone text,
  adult_declared boolean NOT NULL DEFAULT false
    CHECK (adult_declared = true),
  claim_status text NOT NULL DEFAULT 'self_declared_unverified'
    CHECK (claim_status = 'self_declared_unverified'),
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  published_revision integer CHECK (published_revision >= 1),
  pending_revision integer CHECK (pending_revision >= 1),
  published_snapshot jsonb
    CHECK (published_snapshot IS NULL
           OR jsonb_typeof(published_snapshot) = 'object'),
  withdrawn_by text CHECK (withdrawn_by IN ('owner','moderator')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  UNIQUE (tenant_id, owner_id),
  CHECK (status <> 'published'
         OR (visibility = 'public' AND publication_ref IS NOT NULL
             AND published_revision IS NOT NULL
             AND published_snapshot IS NOT NULL)),
  CHECK (status <> 'publish_pending'
         OR (published_revision IS NULL AND publication_ref IS NULL)),
  CHECK (status <> 'withdrawn' OR withdrawn_by IS NOT NULL)
);
CREATE TABLE platform_cv_entries (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  entry_id text NOT NULL CHECK (entry_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  entry_kind text NOT NULL
    CHECK (entry_kind IN ('education','experience','project',
                          'language','certificate_claim')),
  title_bn text NOT NULL, title_en text NOT NULL,
  organization_bn text, organization_en text,
  start_label text, end_label text,
  description_bn text, description_en text,
  evidence_url text CHECK (evidence_url IS NULL
                           OR evidence_url LIKE 'https://%'),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  claim_status text NOT NULL DEFAULT 'self_declared_unverified'
    CHECK (claim_status = 'self_declared_unverified'),
  PRIMARY KEY (tenant_id, slug, entry_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_cv_profiles (tenant_id, slug),
  CHECK (start_label IS NULL
         OR start_label ~ '^(19|20)[0-9][0-9](-(0[1-9]|1[0-2]))?$'),
  CHECK (end_label IS NULL OR end_label = 'present'
         OR end_label ~ '^(19|20)[0-9][0-9](-(0[1-9]|1[0-2]))?$'),
  CHECK (start_label IS NULL OR end_label IS NULL
         OR end_label = 'present' OR end_label >= start_label)
);
CREATE TABLE platform_cv_skills (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  skill_id text NOT NULL CHECK (skill_id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  skill_name_bn text NOT NULL, skill_name_en text NOT NULL,
  level_label text NOT NULL
    CHECK (level_label IN ('beginner','intermediate','advanced',
                           'expert')),
  evidence_url text CHECK (evidence_url IS NULL
                           OR evidence_url LIKE 'https://%'),
  claim_status text NOT NULL DEFAULT 'self_declared_unverified'
    CHECK (claim_status = 'self_declared_unverified'),
  PRIMARY KEY (tenant_id, slug, skill_id),
  UNIQUE (tenant_id, slug, skill_name_en),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_cv_profiles (tenant_id, slug)
);
CREATE TABLE platform_cv_exports (
  tenant_id text NOT NULL,
  slug text NOT NULL,
  export_id text NOT NULL,
  format text NOT NULL DEFAULT 'pdf' CHECK (format IN ('pdf')),
  status text NOT NULL DEFAULT 'export_pending'
    CHECK (status IN ('export_pending','export_ready','revoked')),
  file_ref text,
  generated_from_revision integer NOT NULL
    CHECK (generated_from_revision >= 1),
  includes_contact boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, slug, export_id),
  FOREIGN KEY (tenant_id, slug)
    REFERENCES platform_cv_profiles (tenant_id, slug),
  CHECK (status <> 'export_ready' OR file_ref IS NOT NULL),
  CHECK (status <> 'export_pending' OR file_ref IS NULL)
);
CREATE TABLE platform_cv_audit (
  tenant_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  actor_id text NOT NULL,
  role text NOT NULL
    CHECK (role IN ('cv_owner','employer','viewer','moderator')),
  action text NOT NULL,
  target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
    CHECK (outcome IN ('ok','pending')),
  PRIMARY KEY (tenant_id, seq)
);
-- Row-level security: a row is visible/writable only inside its own
-- tenant setting. Staff roles have no policy path into tenant rows;
-- membership role checks stay in the service. With no tenant
-- setting present, no row matches.
ALTER TABLE platform_cv_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_skills FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_exports FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_cv_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_cv_profiles_tenant ON platform_cv_profiles
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_cv_entries_tenant ON platform_cv_entries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_cv_skills_tenant ON platform_cv_skills
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_cv_exports_tenant ON platform_cv_exports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_cv_audit_tenant ON platform_cv_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

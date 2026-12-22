-- Steps 771-775 language RTL. Prefixed names avoid collisions with
-- the bilingual tables (translation_keys there). Only bn/en are
-- live; ar/ur/fa/he are registered planned RTL locales and the
-- CHECKs keep direction honest (bn/en ltr, ar/ur/fa/he rtl).
-- Machine text can never rest as reviewed: reviewed requires a
-- reviewer different from the submitter, or core_seed provenance
-- for the bn/en base strings. No time columns anywhere: ordering
-- is by seq/revision only. NOT applied to any live database.
CREATE TABLE language_rtl_locales (
  code text PRIMARY KEY CHECK (code ~ '^[a-z]{2,3}$'),
  tag text NOT NULL,
  name_bn text NOT NULL,
  name_en text NOT NULL,
  native_name text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('ltr','rtl')),
  script text NOT NULL,
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','preview','live','suspended')),
  fallback_locale text NOT NULL REFERENCES language_rtl_locales (code),
  numbering_system text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK (code NOT IN ('bn','en') OR direction = 'ltr'),
  CHECK (code NOT IN ('ar','ur','fa','he') OR direction = 'rtl'),
  CHECK (code NOT IN ('bn','en') OR status = 'live')
);
CREATE TABLE language_rtl_translations (
  locale text NOT NULL REFERENCES language_rtl_locales (code),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
  source text NOT NULL CHECK (source IN ('human','machine')),
  provenance text NOT NULL
    CHECK (provenance IN ('human','machine','core_seed')),
  status text NOT NULL CHECK (status IN
    ('reviewed','machine_unreviewed','draft_unreviewed',
     'rejected','withdrawn')),
  submitted_by text,
  reviewer_id text,
  review_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (locale, key),
  -- Plain text only at rest: no markup, no direction controls.
  CHECK (text !~ '[<>]'),
  CHECK (status <> 'machine_unreviewed' OR source = 'machine'),
  CHECK (status <> 'reviewed'
         OR provenance = 'core_seed'
         OR (reviewer_id IS NOT NULL
             AND reviewer_id <> submitted_by)),
  CHECK (status <> 'rejected' OR review_reason IS NOT NULL),
  CHECK (provenance <> 'core_seed' OR locale IN ('bn','en'))
);
CREATE INDEX language_rtl_translations_status
  ON language_rtl_translations (locale, status);
-- Tenant preference: default/allowed/fallback locales; the service
-- proves every allowed locale is live before writing.
CREATE TABLE language_rtl_tenant_preferences (
  tenant_id text PRIMARY KEY,
  default_locale text NOT NULL REFERENCES language_rtl_locales (code),
  allowed_locales text[] NOT NULL
    CHECK (cardinality(allowed_locales) >= 1),
  fallback_locale text NOT NULL REFERENCES language_rtl_locales (code),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK (default_locale = ANY (allowed_locales)),
  CHECK (fallback_locale = ANY (allowed_locales))
);
CREATE TABLE language_rtl_user_preferences (
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  locale text NOT NULL REFERENCES language_rtl_locales (code),
  PRIMARY KEY (tenant_id, actor_id)
);
CREATE TABLE language_rtl_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: the registry is
-- readable by any tenant session (planned stays labelled planned),
-- writes and unreviewed text are staff-only, preferences are
-- strictly tenant/actor scoped, audit is staff-only. With no
-- setting present, no preference or audit row matches.
ALTER TABLE language_rtl_locales ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_locales FORCE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_translations ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_translations FORCE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_tenant_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_tenant_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_user_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE language_rtl_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY language_rtl_locales_read ON language_rtl_locales
  FOR SELECT USING (true);
CREATE POLICY language_rtl_locales_write ON language_rtl_locales
  FOR ALL USING (current_setting('app.language_rtl_staff', true) = 'true')
  WITH CHECK (current_setting('app.language_rtl_staff', true) = 'true');
CREATE POLICY language_rtl_translations_read
  ON language_rtl_translations
  FOR SELECT USING (status = 'reviewed'
    OR current_setting('app.language_rtl_staff', true) = 'true');
CREATE POLICY language_rtl_translations_write
  ON language_rtl_translations
  FOR ALL USING (current_setting('app.language_rtl_staff', true) = 'true')
  WITH CHECK (current_setting('app.language_rtl_staff', true) = 'true');
CREATE POLICY language_rtl_tenant_pref_tenant
  ON language_rtl_tenant_preferences
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY language_rtl_user_pref_actor
  ON language_rtl_user_preferences
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true));
CREATE POLICY language_rtl_audit_staff ON language_rtl_audit
  USING (current_setting('app.language_rtl_staff', true) = 'true')
  WITH CHECK (current_setting('app.language_rtl_staff', true) = 'true');

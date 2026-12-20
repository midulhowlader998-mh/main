-- Institution onboarding (classes/sections/subjects/terms auto-create).
-- PostgreSQL. Mirrors service.js. EVERY row carries tenant_id; composite
-- foreign keys (tenant_id, id) make cross-tenant references impossible at
-- the database level, and RLS policies below scope reads/writes to the
-- app.tenant_id setting as defense in depth behind the service checks.
BEGIN;

CREATE TABLE institution_institutions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN (
    'kindergarten','primary_school','school','college','school_and_college',
    'madrasa','university','polytechnic','coaching','custom')),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 160),
  name_bn TEXT,
  eiin TEXT CHECK (eiin ~ '^[0-9]{4,10}$'),
  locale TEXT NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  academic_year INT NOT NULL CHECK (academic_year BETWEEN 2000 AND 2100),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  idempotency_key TEXT NOT NULL,
  payload_fingerprint TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE institution_classes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  ordinal INT NOT NULL,
  stage TEXT NOT NULL,
  unit_code TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, institution_id)
    REFERENCES institution_institutions (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX institution_classes_tenant_idx ON institution_classes (tenant_id, status, ordinal);

CREATE TABLE institution_sections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  ordinal INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, class_id, name),
  FOREIGN KEY (tenant_id, class_id)
    REFERENCES institution_classes (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX institution_sections_class_idx ON institution_sections (tenant_id, class_id, ordinal);

CREATE TABLE institution_subjects (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

-- section_id NULL = subject for the whole class; set = group/stream subject.
CREATE TABLE institution_class_subjects (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  section_id TEXT,
  subject_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'compulsory' CHECK (kind IN ('compulsory','optional')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, class_id)
    REFERENCES institution_classes (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, section_id)
    REFERENCES institution_sections (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, subject_id)
    REFERENCES institution_subjects (tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX institution_class_subjects_uq
  ON institution_class_subjects (tenant_id, class_id, COALESCE(section_id, ''), subject_id);

CREATE TABLE institution_terms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  ordinal INT NOT NULL CHECK (ordinal BETWEEN 1 AND 12),
  academic_year INT NOT NULL CHECK (academic_year BETWEEN 2000 AND 2100),
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL CHECK (starts_on <= ends_on),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, academic_year, code),
  FOREIGN KEY (tenant_id, institution_id)
    REFERENCES institution_institutions (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX institution_terms_tenant_idx ON institution_terms (tenant_id, academic_year, ordinal);

CREATE TABLE institution_audit_log (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX institution_audit_tenant_idx ON institution_audit_log (tenant_id, created_at);

CREATE TABLE institution_kill_switch (
  flag TEXT PRIMARY KEY CHECK (flag IN ('module','onboarding','structureMutation')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  changed_by TEXT,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Row-level security: parent app sets app.tenant_id per request/transaction.
-- Composite FKs above already block cross-tenant references; RLS blocks
-- cross-tenant reads/writes even if a service check is ever missed.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['institution_institutions','institution_classes',
    'institution_sections','institution_subjects','institution_class_subjects',
    'institution_terms','institution_audit_log']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) '
      || 'WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))',
      t || '_tenant_isolation', t);
  END LOOP;
END $$;

COMMIT;

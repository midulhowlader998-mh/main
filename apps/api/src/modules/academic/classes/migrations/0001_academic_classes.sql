-- Class (steps 211-215): academic_class_levels, academic_classes,
-- academic_class_memberships, academic_class_audit. Mirrors service.js.
-- Every row carries tenant_id; composite (tenant_id, id) foreign keys
-- make cross-tenant references impossible, RLS is forced with no
-- permissive policy for the app role (service sets app.tenant_id and
-- the coordinator adds the scoped policy when wiring). Classes are
-- never hard-deleted: membership FK is ON DELETE RESTRICT and status
-- only moves active <-> inactive.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE academic_class_levels (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  ordinal INT CHECK (ordinal BETWEEN 1 AND 10000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, institution_id, code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE academic_classes (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_type TEXT NOT NULL CHECK (institution_type IN (
    'kindergarten','primary_school','school','college',
    'school_and_college','madrasa','university','polytechnic',
    'coaching','custom')),
  kind TEXT NOT NULL CHECK (kind IN (
    'level','grade','year','jamaat','semester_cohort','semester',
    'batch','custom')),
  academic_year INT NOT NULL CHECK (academic_year BETWEEN 2000 AND 2100),
  level_id UUID,
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  ordinal INT NOT NULL CHECK (ordinal >= 1),
  capacity INT CHECK (capacity BETWEEN 1 AND 500),
  homeroom_teacher_id TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','inactive')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  deactivated_at TIMESTAMPTZ,
  deactivation_reason TEXT CHECK (char_length(deactivation_reason) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status = 'active' OR deactivated_at IS NOT NULL),
  -- Kind must match the institution type's meaning of a class.
  CHECK (
    (institution_type = 'kindergarten' AND kind = 'level') OR
    (institution_type IN ('primary_school','school') AND kind = 'grade') OR
    (institution_type = 'college' AND kind = 'year') OR
    (institution_type = 'school_and_college'
      AND kind IN ('grade','year')) OR
    (institution_type = 'madrasa' AND kind = 'jamaat') OR
    (institution_type = 'university' AND kind = 'semester_cohort') OR
    (institution_type = 'polytechnic' AND kind = 'semester') OR
    (institution_type = 'coaching' AND kind = 'batch') OR
    (institution_type = 'custom' AND kind = 'custom')),
  UNIQUE (tenant_id, institution_id, academic_year, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, level_id)
    REFERENCES academic_class_levels (tenant_id, id) ON DELETE RESTRICT
);
-- Names unique per scope, normalised like the service (trim + fold).
CREATE UNIQUE INDEX academic_classes_name_bn_uq ON academic_classes
  (tenant_id, institution_id, academic_year, lower(btrim(name_bn)));
CREATE UNIQUE INDEX academic_classes_name_en_uq ON academic_classes
  (tenant_id, institution_id, academic_year, lower(btrim(name_en)));
-- Ordinal unique among active classes in scope.
CREATE UNIQUE INDEX academic_classes_ordinal_uq ON academic_classes
  (tenant_id, institution_id, academic_year, ordinal)
  WHERE status = 'active';
CREATE INDEX academic_classes_scope_idx ON academic_classes
  (tenant_id, institution_id, academic_year, status, ordinal);

CREATE TABLE academic_class_memberships (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  class_id UUID NOT NULL,
  account_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student','teacher','guardian')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','ended')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (char_length(end_reason) <= 300),
  added_by TEXT NOT NULL,
  CHECK (status = 'active' OR ended_at IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, class_id)
    REFERENCES academic_classes (tenant_id, id) ON DELETE RESTRICT
);
-- One active membership per account+role per class; ended rows remain.
CREATE UNIQUE INDEX academic_class_memberships_active_uq
  ON academic_class_memberships (tenant_id, class_id, account_id, role)
  WHERE status = 'active';
CREATE INDEX academic_class_memberships_account_idx
  ON academic_class_memberships (tenant_id, account_id, status);

CREATE TABLE academic_class_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  class_id UUID,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, class_id)
    REFERENCES academic_classes (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX academic_class_audit_class_idx
  ON academic_class_audit (tenant_id, class_id, created_at);

ALTER TABLE academic_class_levels ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_class_levels FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_classes FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_class_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_class_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_class_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_class_audit FORCE ROW LEVEL SECURITY;

COMMIT;

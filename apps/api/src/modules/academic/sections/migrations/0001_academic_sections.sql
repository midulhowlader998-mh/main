-- Section (steps 216-220): academic_sections,
-- academic_section_memberships, academic_section_teachers,
-- academic_section_audit. Mirrors service.js. Requires the classes
-- migration (0001_academic_classes) first for the composite class FK.
-- Every row carries tenant_id; composite (tenant_id, id) foreign keys
-- make cross-tenant references impossible, RLS is forced with no
-- permissive policy for the app role (service sets app.tenant_id and
-- the coordinator adds the scoped policy when wiring). Sections are
-- never hard-deleted: membership FK is ON DELETE RESTRICT and status
-- only moves active <-> inactive. Capacity is guarded by a trigger
-- that locks the section row, so the last seat cannot be sold twice.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE academic_sections (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  class_id UUID NOT NULL,
  code TEXT NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  ordinal INT NOT NULL CHECK (ordinal >= 1),
  capacity INT CHECK (capacity BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','inactive')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  deactivated_at TIMESTAMPTZ,
  deactivation_reason TEXT CHECK (char_length(deactivation_reason) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status = 'active' OR deactivated_at IS NOT NULL),
  UNIQUE (tenant_id, class_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, class_id)
    REFERENCES academic_classes (tenant_id, id) ON DELETE RESTRICT
);
-- Names unique per class, normalised like the service (trim + fold).
CREATE UNIQUE INDEX academic_sections_name_bn_uq ON academic_sections
  (tenant_id, class_id, lower(btrim(name_bn)));
CREATE UNIQUE INDEX academic_sections_name_en_uq ON academic_sections
  (tenant_id, class_id, lower(btrim(name_en)));
-- Ordinal unique among active sections of a class.
CREATE UNIQUE INDEX academic_sections_ordinal_uq ON academic_sections
  (tenant_id, class_id, ordinal) WHERE status = 'active';
CREATE INDEX academic_sections_class_idx ON academic_sections
  (tenant_id, class_id, status, ordinal);

CREATE TABLE academic_section_memberships (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  section_id UUID NOT NULL,
  -- Denormalised from the section: enables the one-active-section-per-
  -- class-per-student partial unique index below.
  class_id UUID NOT NULL,
  account_id TEXT NOT NULL,
  is_minor BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','ended')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  end_reason TEXT CHECK (char_length(end_reason) BETWEEN 1 AND 300),
  transfer_id UUID,
  previous_section_id UUID,
  guardian_notice TEXT
    CHECK (guardian_notice IN ('pending_host_delivery')),
  added_by TEXT NOT NULL,
  CHECK (status = 'active' OR ended_at IS NOT NULL),
  CHECK (status = 'active' OR end_reason IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, section_id)
    REFERENCES academic_sections (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, class_id)
    REFERENCES academic_classes (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, previous_section_id)
    REFERENCES academic_sections (tenant_id, id) ON DELETE RESTRICT
);
-- One active section per student per class; ended rows remain.
CREATE UNIQUE INDEX academic_section_memberships_active_uq
  ON academic_section_memberships (tenant_id, class_id, account_id)
  WHERE status = 'active';
CREATE INDEX academic_section_memberships_section_idx
  ON academic_section_memberships (tenant_id, section_id, status);
CREATE INDEX academic_section_memberships_account_idx
  ON academic_section_memberships (tenant_id, account_id, status);

-- Capacity guard: lock the section row, then count. Concurrent
-- inserts for the last seat serialise on the row lock.
CREATE FUNCTION academic_section_capacity_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cap INT;
  taken INT;
BEGIN
  IF NEW.status <> 'active' THEN
    RETURN NEW;
  END IF;
  SELECT capacity INTO cap FROM academic_sections
    WHERE tenant_id = NEW.tenant_id AND id = NEW.section_id
    FOR UPDATE;
  IF cap IS NOT NULL THEN
    SELECT count(*) INTO taken FROM academic_section_memberships
      WHERE tenant_id = NEW.tenant_id AND section_id = NEW.section_id
        AND status = 'active' AND id <> NEW.id;
    IF taken >= cap THEN
      RAISE EXCEPTION 'SECTION_FULL' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER academic_section_memberships_capacity
  BEFORE INSERT OR UPDATE OF status, section_id
  ON academic_section_memberships
  FOR EACH ROW EXECUTE FUNCTION academic_section_capacity_guard();

CREATE TABLE academic_section_teachers (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  section_id UUID NOT NULL,
  account_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('primary','assistant')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','ended')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  assigned_by TEXT NOT NULL,
  CHECK (status = 'active' OR ended_at IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, section_id)
    REFERENCES academic_sections (tenant_id, id) ON DELETE RESTRICT
);
-- At most one active class (primary) teacher per section; replacing
-- ends the old row first. One active row per teacher+role per section.
CREATE UNIQUE INDEX academic_section_teachers_primary_uq
  ON academic_section_teachers (tenant_id, section_id)
  WHERE status = 'active' AND role = 'primary';
CREATE UNIQUE INDEX academic_section_teachers_active_uq
  ON academic_section_teachers (tenant_id, section_id, account_id, role)
  WHERE status = 'active';

CREATE TABLE academic_section_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  section_id UUID,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, section_id)
    REFERENCES academic_sections (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX academic_section_audit_section_idx
  ON academic_section_audit (tenant_id, section_id, created_at);

ALTER TABLE academic_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_sections FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_section_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_section_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_section_teachers ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_section_teachers FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_section_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_section_audit FORCE ROW LEVEL SECURITY;

COMMIT;

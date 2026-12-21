-- Routine (steps 236-240): academic_routines, academic_routine_slots,
-- academic_routine_conflicts, academic_routine_versions,
-- academic_routine_substitutions, academic_routine_notifications,
-- academic_routine_audit. Mirrors service.js. Every row carries
-- tenant_id; composite (tenant_id, id) foreign keys make cross-tenant
-- references impossible, RLS is forced with no permissive policy for
-- the app role (service sets app.tenant_id and the coordinator adds
-- the scoped policy when wiring). Draft slots may conflict or be
-- incomplete by design (board building); publish is blocked in the
-- service until conflicts are zero and every lesson slot is complete,
-- so there is deliberately no unique teacher/room/time index here.
-- Published versions are immutable snapshots; revert copies a snapshot
-- back into a draft, never edits history.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE academic_routines (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  academic_year INT NOT NULL CHECK (academic_year BETWEEN 2000 AND 2100),
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  published_version INT NOT NULL DEFAULT 0 CHECK (published_version >= 0),
  created_by TEXT NOT NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status = 'draft' OR published_version >= 1),
  CHECK (published_version = 0 OR published_at IS NOT NULL),
  UNIQUE (tenant_id, id)
);
-- Name unique per scope, normalised like the service (trim + fold).
CREATE UNIQUE INDEX academic_routines_name_bn_uq ON academic_routines
  (tenant_id, institution_id, academic_year, lower(btrim(name_bn)));
CREATE UNIQUE INDEX academic_routines_name_en_uq ON academic_routines
  (tenant_id, institution_id, academic_year, lower(btrim(name_en)));
CREATE INDEX academic_routines_scope_idx ON academic_routines
  (tenant_id, institution_id, academic_year, status);

CREATE TABLE academic_routine_slots (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  routine_id UUID NOT NULL,
  kind TEXT NOT NULL DEFAULT 'lesson' CHECK (kind IN ('lesson','break')),
  class_id TEXT NOT NULL,
  section_id TEXT,
  subject_id TEXT,
  subject_name_bn TEXT CHECK (char_length(subject_name_bn) <= 120),
  subject_name_en TEXT CHECK (char_length(subject_name_en) <= 120),
  teacher_id TEXT,
  mode TEXT CHECK (mode IN ('physical','online')),
  room_id TEXT,
  room_label TEXT CHECK (char_length(room_label) <= 80),
  online_room_id TEXT,
  online_url TEXT CHECK (char_length(online_url) <= 500
    AND online_url LIKE 'https://%'),
  day_of_week INT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  period_ordinal INT NOT NULL CHECK (period_ordinal BETWEEN 1 AND 20),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_time > start_time),
  CHECK (end_time - start_time <= INTERVAL '480 minutes'),
  -- Breaks carry no subject or teacher.
  CHECK (kind = 'lesson' OR (subject_id IS NULL AND teacher_id IS NULL)),
  CHECK (mode IS NOT NULL OR (room_id IS NULL AND online_room_id IS NULL
    AND online_url IS NULL)),
  CHECK (mode <> 'physical' OR (online_room_id IS NULL
    AND online_url IS NULL)),
  CHECK (mode <> 'online' OR room_id IS NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, routine_id)
    REFERENCES academic_routines (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX academic_routine_slots_routine_idx ON academic_routine_slots
  (tenant_id, routine_id, day_of_week, period_ordinal);
CREATE INDEX academic_routine_slots_teacher_idx ON academic_routine_slots
  (tenant_id, teacher_id, day_of_week) WHERE teacher_id IS NOT NULL;
CREATE INDEX academic_routine_slots_section_idx ON academic_routine_slots
  (tenant_id, class_id, section_id, day_of_week);

CREATE TABLE academic_routine_conflicts (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  routine_id UUID NOT NULL,
  conflict_type TEXT NOT NULL
    CHECK (conflict_type IN ('teacher','section','room')),
  slot_a_id UUID NOT NULL,
  slot_b_id UUID NOT NULL,
  day_of_week INT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, routine_id)
    REFERENCES academic_routines (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX academic_routine_conflicts_routine_idx
  ON academic_routine_conflicts (tenant_id, routine_id, checked_at);

CREATE TABLE academic_routine_versions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  routine_id UUID NOT NULL,
  version INT NOT NULL CHECK (version >= 1),
  slots JSONB NOT NULL,
  published_by TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, routine_id, version),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, routine_id)
    REFERENCES academic_routines (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE academic_routine_substitutions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  routine_id UUID NOT NULL,
  slot_id UUID NOT NULL,
  substitution_date DATE NOT NULL,
  original_teacher_id TEXT NOT NULL,
  substitute_teacher_id TEXT NOT NULL,
  reason TEXT CHECK (char_length(reason) <= 300),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','cancelled')),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ,
  CHECK (substitute_teacher_id <> original_teacher_id),
  CHECK (status = 'active' OR cancelled_at IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, routine_id)
    REFERENCES academic_routines (tenant_id, id) ON DELETE RESTRICT
);
-- One active substitute per slot per date; cancelled rows remain.
CREATE UNIQUE INDEX academic_routine_substitutions_active_uq
  ON academic_routine_substitutions (tenant_id, slot_id, substitution_date)
  WHERE status = 'active';
CREATE INDEX academic_routine_substitutions_teacher_idx
  ON academic_routine_substitutions
  (tenant_id, substitute_teacher_id, substitution_date)
  WHERE status = 'active';

CREATE TABLE academic_routine_notifications (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  routine_id UUID NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('routine.published','routine.substitution')),
  published_version INT NOT NULL CHECK (published_version >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sent','failed')),
  class_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  section_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  teacher_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, routine_id)
    REFERENCES academic_routines (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX academic_routine_notifications_pending_idx
  ON academic_routine_notifications (tenant_id, status, created_at);

CREATE TABLE academic_routine_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  routine_id UUID,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, routine_id)
    REFERENCES academic_routines (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX academic_routine_audit_routine_idx
  ON academic_routine_audit (tenant_id, routine_id, created_at);

ALTER TABLE academic_routines ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_routines FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_slots FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_conflicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_conflicts FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_substitutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_substitutions FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE academic_routine_audit FORCE ROW LEVEL SECURITY;

COMMIT;

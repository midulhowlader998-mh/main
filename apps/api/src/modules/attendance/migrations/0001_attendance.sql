-- Attendance: routine (weekly timetable) + sessions + records + leave. PostgreSQL.
-- Mirrors service.js. Honesty constraints at the database level:
--  * excused records MUST reference a leave row (leave_id NOT NULL for excused,
--    NULL otherwise); the app additionally verifies it is approved + covering.
--  * leave cannot be decided by the person or the requester (CHECK), and a
--    rejection must carry a note.
--  * one session per slot+date, one record per session+person.
--  * unmarked is the ABSENCE of a record row — there is no 'unmarked' status
--    to store, so nothing can quietly turn unmarked into absent.
-- Slot conflict (same group/teacher, overlapping time+dates) and membership /
-- leave overlap are enforced in service.js; exclusion constraints would need
-- the btree_gist extension and are left to the parent if it wants them.
BEGIN;

CREATE TABLE attendance_routines (
  id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  title TEXT NOT NULL,
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  created_by TEXT NOT NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE INDEX attendance_routines_scope_idx ON attendance_routines (scope_id, group_id, status);

CREATE TABLE attendance_slots (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL REFERENCES attendance_routines(id) ON DELETE RESTRICT,
  weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0=Sunday
  start_minute SMALLINT NOT NULL CHECK (start_minute BETWEEN 0 AND 1440),
  end_minute SMALLINT NOT NULL CHECK (end_minute BETWEEN 0 AND 1440),
  title TEXT NOT NULL,
  teacher_id TEXT,
  room TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_minute > start_minute) -- no overnight slots
);
CREATE INDEX attendance_slots_routine_idx ON attendance_slots (routine_id, weekday, start_minute);
CREATE INDEX attendance_slots_teacher_idx ON attendance_slots (teacher_id, weekday);

CREATE TABLE attendance_members (
  id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  joined_on DATE NOT NULL,
  left_on DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (left_on IS NULL OR left_on >= joined_on)
);
CREATE INDEX attendance_members_group_idx ON attendance_members (scope_id, group_id, person_id);

CREATE TABLE attendance_leave (
  id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  on_behalf BOOLEAN NOT NULL DEFAULT FALSE,
  type TEXT NOT NULL CHECK (type IN
    ('sick','casual','earned','maternity','paternity','study','unpaid','other')),
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','cancelled')),
  retrospective BOOLEAN NOT NULL DEFAULT FALSE,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  cancelled_by TEXT,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on AND ends_on - starts_on < 366),
  CHECK (on_behalf = (requested_by <> person_id)),
  -- No self-approval, ever: decider is neither the person nor the requester.
  CHECK (decided_by IS NULL OR (decided_by <> person_id AND decided_by <> requested_by)),
  CHECK (status NOT IN ('approved','rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR decision_note IS NOT NULL),
  CHECK (status <> 'cancelled' OR (cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL))
);
CREATE INDEX attendance_leave_person_idx ON attendance_leave (scope_id, person_id, status, starts_on);

CREATE TABLE attendance_sessions (
  id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  date DATE NOT NULL,
  title TEXT NOT NULL,               -- snapshot of slot title at creation
  teacher_id TEXT,                   -- snapshot
  start_minute SMALLINT CHECK (start_minute BETWEEN 0 AND 1440),
  end_minute SMALLINT CHECK (end_minute BETWEEN 0 AND 1440),
  routine_id TEXT REFERENCES attendance_routines(id) ON DELETE RESTRICT,
  slot_id TEXT REFERENCES attendance_slots(id) ON DELETE RESTRICT,
  roster JSONB NOT NULL DEFAULT '[]'::jsonb, -- person_id snapshot at creation
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by TEXT NOT NULL,
  closed_at TIMESTAMPTZ,
  closed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (start_minute IS NULL OR end_minute IS NULL OR end_minute > start_minute),
  CHECK ((routine_id IS NULL) = (slot_id IS NULL)),
  CHECK (status <> 'closed' OR (closed_at IS NOT NULL AND closed_by IS NOT NULL))
);
-- One session per routine slot per date (ad-hoc sessions have slot_id NULL).
CREATE UNIQUE INDEX attendance_sessions_slot_date_uniq
  ON attendance_sessions (slot_id, date) WHERE slot_id IS NOT NULL;
CREATE INDEX attendance_sessions_group_idx ON attendance_sessions (scope_id, group_id, date);

CREATE TABLE attendance_records (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES attendance_sessions(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present','absent','late','excused')),
  source TEXT NOT NULL CHECK (source IN ('marker','marker_bulk','self_checkin','approved_leave')),
  marked_by TEXT NOT NULL,
  marked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  late_entry BOOLEAN NOT NULL DEFAULT FALSE,
  leave_id TEXT REFERENCES attendance_leave(id) ON DELETE RESTRICT,
  leave_conflict BOOLEAN NOT NULL DEFAULT FALSE,
  note TEXT,
  UNIQUE (session_id, person_id),
  -- Excused <=> backed by a leave row; the app verifies approved + covering.
  CHECK ((status = 'excused') = (leave_id IS NOT NULL)),
  CHECK (source <> 'self_checkin' OR (status = 'present' AND marked_by = person_id))
);
CREATE INDEX attendance_records_person_idx ON attendance_records (person_id, marked_at);

CREATE TABLE attendance_audit_log (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX attendance_audit_entity_idx ON attendance_audit_log (entity_id, created_at);

COMMIT;

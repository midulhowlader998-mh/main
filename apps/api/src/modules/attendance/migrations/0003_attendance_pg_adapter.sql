-- attendance: PostgreSQL adapter round-trip table (Wave 16).
-- 0001/0002 are NOT edited (checksum drift would block every
-- already-applied database).
--
-- kill-switch.js keeps flags + append-only history with no table in
-- 0001/0002, so a restart would silently re-enable a disabled
-- attendance module. Persist the history; current flags derive from
-- the newest row per flag. Service-role only, like the other
-- kill-switch tables (0002 pattern).
BEGIN;

CREATE TABLE attendance_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN ('module','routine','attendance','leave')),
  value BOOLEAN NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX attendance_kill_switch_flag_idx
  ON attendance_kill_switch_history (flag, id DESC);
ALTER TABLE attendance_kill_switch_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_kill_switch_history FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_kill_switch_tenant_read
  ON attendance_kill_switch_history FOR SELECT USING (true);

COMMIT;

-- courses: kill-switch history (Wave 18 write-through). Append-only;
-- latest row per flag wins on hydrate. Service connection only, like
-- every courses_* table in 0001 (no tenant_id, no RLS).
BEGIN;
CREATE TABLE courses_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN
    ('module','publishing','enrolment','progress','certificates')),
  value BOOLEAN NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX courses_kill_switch_flag_idx
  ON courses_kill_switch_history (flag, id DESC);
COMMIT;

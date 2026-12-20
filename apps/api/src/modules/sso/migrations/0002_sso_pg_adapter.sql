-- sso: PostgreSQL adapter round-trip table (Wave 16).
-- 0001 is NOT edited (checksum drift would block every already-applied
-- database).
--
-- kill-switch.js keeps flags + append-only history with no table in
-- 0001, so a restart would silently re-enable a disabled SSO module
-- (and introspection would report tokens active again). Persist the
-- history; current flags derive from the newest row per flag.
BEGIN;

CREATE TABLE sso_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN
    ('module','clientRegistration','authorization','tokenIssuance')),
  value BOOLEAN NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX sso_kill_switch_flag_idx ON sso_kill_switch_history (flag, id DESC);

COMMIT;

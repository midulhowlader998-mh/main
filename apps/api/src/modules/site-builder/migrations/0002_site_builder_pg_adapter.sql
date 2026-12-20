-- site-builder: PostgreSQL adapter round-trip columns (Wave 16).
-- 0001 is NOT edited (checksum drift would block every already-applied
-- database).
--
-- store.js keeps three pieces of site state 0001 had no column for:
-- the suspension record + pre-suspension status (liftSuspension must
-- restore exactly), and domain.attachedAt. It also has a kill-switch
-- (kill-switch.js flags + append-only history) with no table at all,
-- so a restart would silently re-enable a disabled module. Persist
-- all of it; current flags derive from the newest row per flag.
BEGIN;

ALTER TABLE sb_sites ADD COLUMN suspension JSONB;
ALTER TABLE sb_sites ADD COLUMN status_before_suspension TEXT
  CHECK (status_before_suspension IN ('draft','published','archived'));
ALTER TABLE sb_sites ADD COLUMN domain_attached_at TIMESTAMPTZ;
ALTER TABLE sb_sites ADD CONSTRAINT sb_sites_suspension_coherent
  CHECK ((status = 'suspended') = (suspension IS NOT NULL));

CREATE TABLE sb_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN
    ('module','siteCreation','publishing','publicRendering')),
  value BOOLEAN NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX sb_kill_switch_flag_idx ON sb_kill_switch_history (flag, id DESC);

COMMIT;

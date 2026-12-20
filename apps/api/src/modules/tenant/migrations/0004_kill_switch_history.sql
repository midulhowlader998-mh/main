-- tenant: kill-switch history (Wave 22). Append-only; latest row per
-- flag wins on hydrate. Platform-global table (the toggle is a
-- platform decision, never a tenant/user one): ENABLE+FORCE row
-- level security with NO policy is the deny-all classification for
-- history tables (actor_id + reason are ops data) — app role gets
-- nothing, service/BYPASSRLS role only, which is how the module's
-- postgres store already connects. Earlier migrations are NOT
-- edited (checksum drift would block applied databases).
BEGIN;
CREATE TABLE tenant_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN ('module','creation','membership')),
  value BOOLEAN NOT NULL,
  actor_id TEXT NOT NULL CHECK (char_length(btrim(actor_id)) > 0),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX tenant_kill_switch_flag_idx
  ON tenant_kill_switch_history (flag, id DESC);
ALTER TABLE tenant_kill_switch_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_kill_switch_history FORCE ROW LEVEL SECURITY;
COMMIT;

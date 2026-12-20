-- ai: kill-switch history (Wave 22). Append-only; latest row per flag
-- wins on hydrate. Platform-global (no tenant_id in this module, see
-- 0001 header): like shop/courses/site-builder/sso history, no RLS —
-- platform modules gain RLS only module-wide (rls-coverage gate);
-- reached only through the service connection, never app-readable
-- routes (actor_id + reason are ops data).
BEGIN;
CREATE TABLE ai_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN ('module', 'completions')),
  value BOOLEAN NOT NULL,
  actor_id TEXT NOT NULL CHECK (char_length(btrim(actor_id)) > 0),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX ai_kill_switch_flag_idx
  ON ai_kill_switch_history (flag, id DESC);
COMMIT;

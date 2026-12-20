-- payments: kill-switch history (Wave 18 write-through). Append-only;
-- latest row per flag wins on hydrate. Platform-scoped like
-- payments_audit_log: FORCE RLS with no policy = deny-all for the app
-- role; host/service role (BYPASSRLS) only.
BEGIN;
CREATE TABLE payments_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN ('module','checkout','webhooks','refunds')),
  value BOOLEAN NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX payments_kill_switch_flag_idx
  ON payments_kill_switch_history (flag, id DESC);
ALTER TABLE payments_kill_switch_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments_kill_switch_history FORCE ROW LEVEL SECURITY;
COMMIT;

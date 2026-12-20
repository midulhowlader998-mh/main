-- shop: kill-switch history (Wave 18 write-through). Append-only;
-- latest row per flag wins on hydrate. Service connection only, like
-- every shop_* table in 0001 (no tenant_id, no RLS).
BEGIN;
CREATE TABLE shop_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN
    ('module','shopCreation','publishing','checkout','payments','refunds')),
  value BOOLEAN NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (value OR reason IS NOT NULL)
);
CREATE INDEX shop_kill_switch_flag_idx
  ON shop_kill_switch_history (flag, id DESC);
COMMIT;

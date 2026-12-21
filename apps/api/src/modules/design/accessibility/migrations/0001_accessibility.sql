-- Accessibility foundation (steps 166-170): per-rule check records
-- and the design-token mirror whose contrast is verified server-side.
-- Records are written only by the host check runner; there is no API
-- write path, so a fake passing record cannot be planted.
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE accessibility_checks (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id TEXT NOT NULL CHECK (char_length(tenant_id) BETWEEN 1 AND 120),
  screen_id TEXT NOT NULL CHECK (char_length(screen_id) BETWEEN 1 AND 120),
  component_id TEXT CHECK (component_id IS NULL
    OR char_length(component_id) BETWEEN 1 AND 120),
  rule_code TEXT NOT NULL CHECK (rule_code IN
    ('keyboard-reachable','focus-visible','accessible-name',
     'label-in-name','contrast-aa','touch-target','reduced-motion',
     'not-color-only','alt-text','focus-management','error-announced',
     'no-invisible-interactive','label-wrap','screen-structure')),
  severity TEXT NOT NULL CHECK (severity IN ('critical','major','minor')),
  status TEXT NOT NULL CHECK (status IN ('pass','fail')),
  detail TEXT NOT NULL DEFAULT '' CHECK (char_length(detail) <= 500),
  checked_by TEXT NOT NULL DEFAULT 'host',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX accessibility_checks_tenant_screen_idx
  ON accessibility_checks (tenant_id, screen_id, checked_at DESC);
CREATE INDEX accessibility_checks_fail_idx
  ON accessibility_checks (tenant_id, status) WHERE status = 'fail';

CREATE TABLE design_tokens (
  tenant_id TEXT NOT NULL CHECK (char_length(tenant_id) BETWEEN 1 AND 120),
  theme TEXT NOT NULL CHECK (theme IN ('light','dark','paper')),
  token_path TEXT NOT NULL CHECK (token_path ~ '^[a-zA-Z][a-zA-Z0-9_.]{0,79}$'),
  token_value TEXT NOT NULL CHECK (char_length(token_value) BETWEEN 1 AND 120),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, theme, token_path)
);

-- RLS: service-role only (no permissive policy for the app role under
-- FORCE). Tenant scope is enforced in the service from the session
-- actor; users never read these tables directly.
ALTER TABLE accessibility_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE accessibility_checks FORCE ROW LEVEL SECURITY;
ALTER TABLE design_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE design_tokens FORCE ROW LEVEL SECURITY;

COMMIT;

-- Steps 191-195: kill switch. Per-feature/provider switches, an
-- append-only change log (who, why, previous state) and blocked
-- evaluation records. There is deliberately no way to represent a
-- switch for a security check: the category CHECK admits only
-- feature/provider and the key CHECK rejects security-control names,
-- mirroring the service. Tenant exceptions live as jsonb on the flag
-- (restrict-only; global off always wins in the service).
CREATE TABLE IF NOT EXISTS feature_flags (
  key text PRIMARY KEY
    CHECK (key ~ '^[a-z][a-z0-9_-]{1,40}(\.[a-z][a-z0-9_-]{1,40}){0,3}$')
    CHECK (key !~ '(^|[._-])(security|auth|authn|authz|permission|permissions|rbac|audit|ledger|session|sessions|mfa|password|passkey|rate[._-]?limit|tenant[._-]?isolation|encryption|signature|webhook[._-]?verify)([._-]|$)'),
  category text NOT NULL CHECK (category IN ('feature', 'provider')),
  label_bn text NOT NULL CHECK (char_length(label_bn) BETWEEN 1 AND 120),
  label_en text NOT NULL CHECK (char_length(label_en) BETWEEN 1 AND 120),
  default_enabled boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  tenant_exceptions_allowed boolean NOT NULL DEFAULT false,
  tenant_overrides jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(tenant_overrides) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  disabled_since timestamptz,
  last_reason text CHECK (last_reason IS NULL
    OR char_length(last_reason) BETWEEN 10 AND 500),
  last_changed_by text,
  last_changed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (enabled = true OR disabled_since IS NOT NULL),
  CHECK (tenant_exceptions_allowed = true
         OR tenant_overrides = '{}'::jsonb)
);

CREATE TABLE IF NOT EXISTS flag_changes (
  id uuid PRIMARY KEY,
  flag_key text NOT NULL
    REFERENCES feature_flags (key) ON DELETE RESTRICT,
  scope text NOT NULL CHECK (scope IN ('global', 'tenant')),
  tenant_id text,
  previous_enabled boolean NOT NULL,
  new_enabled boolean NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500),
  changed_by text NOT NULL,
  changed_by_role text NOT NULL CHECK (changed_by_role = 'platform_admin'),
  version_after integer NOT NULL CHECK (version_after >= 2),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A recorded change is a real transition; no-ops are not recorded.
  CHECK (previous_enabled <> new_enabled),
  CHECK ((scope = 'tenant') = (tenant_id IS NOT NULL)),
  UNIQUE (changed_by, idempotency_key)
);

CREATE TABLE IF NOT EXISTS flag_evaluations (
  id uuid PRIMARY KEY,
  flag_key text NOT NULL
    REFERENCES feature_flags (key) ON DELETE RESTRICT,
  tenant_id text,
  decision text NOT NULL CHECK (decision IN ('allowed', 'blocked')),
  source text NOT NULL
    CHECK (source IN ('global_on', 'global_off', 'tenant_exception')),
  flag_version integer NOT NULL CHECK (flag_version >= 1),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS flag_changes_flag_idx
  ON flag_changes (flag_key, created_at DESC);
CREATE INDEX IF NOT EXISTS flag_changes_tenant_idx
  ON flag_changes (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS flag_evaluations_flag_idx
  ON flag_evaluations (flag_key, created_at DESC);

-- Platform service data: RLS forced, no permissive policy for the app
-- role (tenant/member sessions read nothing here; the effective view
-- is computed by the service from the session tenant). Change
-- history cannot be erased through the flag row either:
-- flag_changes references feature_flags ON DELETE RESTRICT.
ALTER TABLE feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_flags FORCE ROW LEVEL SECURITY;
ALTER TABLE flag_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE flag_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE flag_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE flag_evaluations FORCE ROW LEVEL SECURITY;

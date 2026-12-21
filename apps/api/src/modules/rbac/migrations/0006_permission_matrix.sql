-- RBAC permission matrix: shared version counter + append-only
-- cell-change ledger. The grid itself stays derived from catalog.js
-- (system roles) and rbac_roles/rbac_role_permissions (tenant custom
-- roles, 0001); this migration adds what the grid lacked: a version
-- every instance can read to invalidate cached effective permissions,
-- and a recorded reason for every cell grant/revoke.
-- Scope separation matches 0001/0003: platform rows have tenant_id
-- NULL and are service-role only under RLS; tenant rows carry exactly
-- one tenant and are visible/writable only in that tenant context.
BEGIN;

CREATE TABLE rbac_permission_matrix_versions (
  scope      TEXT NOT NULL CHECK (scope IN ('platform', 'tenant')),
  tenant_id  TEXT,
  tenant_key TEXT GENERATED ALWAYS AS (COALESCE(tenant_id, '')) STORED,
  version    BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((scope = 'platform') = (tenant_id IS NULL)),
  UNIQUE (scope, tenant_key)
);

CREATE TABLE rbac_permission_matrix_changes (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope           TEXT NOT NULL CHECK (scope IN ('platform', 'tenant')),
  tenant_id       TEXT,
  role_code       TEXT NOT NULL CHECK (role_code ~ '^[a-z][a-z0-9_]{2,39}$'),
  permission_code TEXT NOT NULL CHECK (permission_code ~ '^(platform|tenant)\.[a-z0-9_.]+$'),
  action          TEXT NOT NULL CHECK (action IN ('grant', 'revoke')),
  actor_id        TEXT NOT NULL,
  reason          TEXT NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  matrix_version  BIGINT NOT NULL CHECK (matrix_version >= 2),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((scope = 'platform') = (tenant_id IS NULL)),
  -- A cell change never crosses scope: platform.* only in platform
  -- rows, tenant.* only in tenant rows.
  CHECK (split_part(permission_code, '.', 1) = scope)
);
CREATE INDEX rbac_matrix_changes_tenant_idx
  ON rbac_permission_matrix_changes (tenant_id, created_at);
CREATE INDEX rbac_matrix_changes_role_idx
  ON rbac_permission_matrix_changes (role_code, permission_code);

-- Append-only: the change ledger cannot be rewritten or erased row by
-- row (same contract as rbac_audit_log in 0001).
CREATE OR REPLACE FUNCTION rbac_matrix_changes_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'rbac_permission_matrix_changes is append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_matrix_changes_no_update
  BEFORE UPDATE OR DELETE ON rbac_permission_matrix_changes
  FOR EACH ROW EXECUTE FUNCTION rbac_matrix_changes_append_only();
CREATE TRIGGER rbac_matrix_changes_no_truncate
  BEFORE TRUNCATE ON rbac_permission_matrix_changes
  FOR EACH STATEMENT EXECUTE FUNCTION rbac_matrix_changes_append_only();

-- RLS (0003 contract): app role with a tenant context sees/writes only
-- its own tenant rows; platform rows (tenant_id NULL) match no tenant
-- context and are reachable only by the BYPASSRLS service role. Unset
-- app.tenant_id matches nothing (NULLIF), never everything.
ALTER TABLE rbac_permission_matrix_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_permission_matrix_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY rbac_matrix_versions_tenant_isolation
  ON rbac_permission_matrix_versions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE rbac_permission_matrix_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE rbac_permission_matrix_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY rbac_matrix_changes_tenant_isolation
  ON rbac_permission_matrix_changes
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

-- Matrix audit event types join the append-only audit log's vocabulary.
ALTER TABLE rbac_audit_log DROP CONSTRAINT IF EXISTS rbac_audit_log_type_check;
ALTER TABLE rbac_audit_log ADD CONSTRAINT rbac_audit_log_type_check
  CHECK (type IN (
    'role_assigned', 'role_revoked', 'custom_role_created',
    'custom_role_updated', 'custom_role_deleted',
    'bootstrap_granted', 'permission_denied', 'kill_switch_changed',
    'matrix_permission_granted', 'matrix_permission_revoked',
    'matrix_exported', 'matrix_change_rolled_back'));

COMMIT;

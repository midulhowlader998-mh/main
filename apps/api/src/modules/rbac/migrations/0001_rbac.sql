-- RBAC: roles, permission matrix, assignments, audit. PostgreSQL.
-- Mirrors catalog.js/service.js. Two scopes, strictly separated:
--   platform roles/assignments have tenant_id NULL;
--   tenant roles/assignments carry exactly one tenant_id.
-- Permission codes are scope-prefixed (platform.* / tenant.*); a trigger
-- refuses to put a permission of one scope into a role of the other, so the
-- separation holds even against a buggy or malicious writer with DB access.
-- Deny-by-default lives in the application (unknown permission / no active
-- assignment = deny); this schema stores only positive grants.
BEGIN;

CREATE TABLE rbac_roles (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{2,39}$'),
  scope       TEXT NOT NULL CHECK (scope IN ('platform', 'tenant')),
  tenant_id   TEXT,  -- NULL for system roles; set for tenant custom roles
  name        TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  is_system   BOOLEAN NOT NULL DEFAULT false,
  version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Custom roles exist only inside a tenant; platform roles are system-only.
  CHECK ((scope = 'platform') = (tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NULL AND is_system)),
  CHECK (scope = 'tenant' OR is_system),
  CHECK (NOT is_system OR created_by IS NULL)
);
-- System role codes are globally unique; custom codes unique per tenant.
CREATE UNIQUE INDEX rbac_roles_system_code_idx ON rbac_roles (code) WHERE is_system;
CREATE UNIQUE INDEX rbac_roles_custom_code_idx ON rbac_roles (tenant_id, code) WHERE NOT is_system;

CREATE TABLE rbac_role_permissions (
  role_id         TEXT NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
  permission_code TEXT NOT NULL CHECK (permission_code ~ '^(platform|tenant)\.[a-z0-9_.]+$'),
  PRIMARY KEY (role_id, permission_code)
);
CREATE INDEX rbac_role_permissions_perm_idx ON rbac_role_permissions (permission_code);

-- Scope guard: platform.* only in platform roles, tenant.* only in tenant roles.
CREATE OR REPLACE FUNCTION rbac_guard_permission_scope() RETURNS trigger AS $$
DECLARE role_scope TEXT;
BEGIN
  SELECT scope INTO role_scope FROM rbac_roles WHERE id = NEW.role_id;
  IF role_scope IS NULL THEN
    RAISE EXCEPTION 'rbac: role % does not exist', NEW.role_id;
  END IF;
  IF split_part(NEW.permission_code, '.', 1) <> role_scope THEN
    RAISE EXCEPTION 'rbac: % permission % cannot go into a % role',
      split_part(NEW.permission_code, '.', 1), NEW.permission_code, role_scope;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_role_permissions_scope_guard
  BEFORE INSERT OR UPDATE ON rbac_role_permissions
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_permission_scope();

CREATE TABLE rbac_role_assignments (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  role_id          TEXT NOT NULL REFERENCES rbac_roles(id),
  role_code        TEXT NOT NULL,  -- denormalised for audit/history readability
  scope            TEXT NOT NULL CHECK (scope IN ('platform', 'tenant')),
  tenant_id        TEXT,
  granted_by       TEXT NOT NULL,
  can_delegate     BOOLEAN NOT NULL DEFAULT false,
  delegation_depth INTEGER NOT NULL DEFAULT 0 CHECK (delegation_depth BETWEEN 0 AND 10),
  expires_at       TIMESTAMPTZ,
  revoked_at       TIMESTAMPTZ,
  revoke_reason    TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((scope = 'platform') = (tenant_id IS NULL)),
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  -- A delegatable grant must expire (application caps it at 90 days).
  CHECK (NOT can_delegate OR expires_at IS NOT NULL OR delegation_depth = 0)
);
-- One active assignment per user+role+scope+tenant.
CREATE UNIQUE INDEX rbac_assignments_active_unique_idx
  ON rbac_role_assignments (user_id, role_code, scope, COALESCE(tenant_id, ''))
  WHERE revoked_at IS NULL;
CREATE INDEX rbac_assignments_user_idx
  ON rbac_role_assignments (user_id, scope, tenant_id) WHERE revoked_at IS NULL;
CREATE INDEX rbac_assignments_tenant_idx
  ON rbac_role_assignments (tenant_id, role_code) WHERE revoked_at IS NULL;

-- Assignment scope/tenant must match its role (custom role => same tenant).
CREATE OR REPLACE FUNCTION rbac_guard_assignment_scope() RETURNS trigger AS $$
DECLARE r RECORD;
BEGIN
  SELECT scope, tenant_id, code INTO r FROM rbac_roles WHERE id = NEW.role_id;
  IF r IS NULL THEN
    RAISE EXCEPTION 'rbac: role % does not exist', NEW.role_id;
  END IF;
  IF NEW.scope <> r.scope OR NEW.role_code <> r.code THEN
    RAISE EXCEPTION 'rbac: assignment scope/code does not match its role';
  END IF;
  IF r.tenant_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM r.tenant_id THEN
    RAISE EXCEPTION 'rbac: custom role assignment must stay in its tenant';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_assignments_scope_guard
  BEFORE INSERT OR UPDATE ON rbac_role_assignments
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_assignment_scope();

CREATE TABLE rbac_audit_log (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type          TEXT NOT NULL CHECK (type IN (
                  'role_assigned', 'role_revoked', 'custom_role_created',
                  'custom_role_updated', 'custom_role_deleted',
                  'bootstrap_granted', 'permission_denied', 'kill_switch_changed')),
  actor_id      TEXT,
  user_id       TEXT,
  tenant_id     TEXT,
  role_code     TEXT,
  assignment_id TEXT,
  detail        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX rbac_audit_tenant_idx ON rbac_audit_log (tenant_id, created_at);
CREATE INDEX rbac_audit_actor_idx ON rbac_audit_log (actor_id, created_at);
-- Append-only: audit history cannot be rewritten or erased row by row.
CREATE OR REPLACE FUNCTION rbac_audit_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'rbac_audit_log is append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_audit_no_update BEFORE UPDATE OR DELETE ON rbac_audit_log
  FOR EACH ROW EXECUTE FUNCTION rbac_audit_append_only();

-- System roles + matrix seed. GENERATED from catalog.js ROLE_DEFINITIONS;
-- tests/rbac.test.js asserts this seed equals the code matrix exactly, so
-- regenerate (do not hand-edit) when the catalog changes.
INSERT INTO rbac_roles (id, code, scope, tenant_id, name, is_system) VALUES
  ('role_platform_super_admin', 'platform_super_admin', 'platform', NULL, 'Full platform operator', true),
  ('role_platform_ops', 'platform_ops', 'platform', NULL, 'Day-to-day platform operations (no role assignment, config or kill-switch)', true),
  ('role_platform_support', 'platform_support', 'platform', NULL, 'Support desk only', true),
  ('role_platform_auditor', 'platform_auditor', 'platform', NULL, 'Read-only platform auditor', true),
  ('role_tenant_owner', 'tenant_owner', 'tenant', NULL, 'Tenant owner — every tenant permission', true),
  ('role_tenant_admin', 'tenant_admin', 'tenant', NULL, 'Tenant administrator (no billing management, no data deletion)', true),
  ('role_tenant_manager', 'tenant_manager', 'tenant', NULL, 'Manages members and resources, cannot assign roles', true),
  ('role_tenant_member', 'tenant_member', 'tenant', NULL, 'Regular tenant member', true),
  ('role_tenant_viewer', 'tenant_viewer', 'tenant', NULL, 'Read-only tenant access', true);
INSERT INTO rbac_role_permissions (role_id, permission_code) VALUES
  ('role_platform_super_admin', 'platform.audit.export'),
  ('role_platform_super_admin', 'platform.audit.read'),
  ('role_platform_super_admin', 'platform.billing.read'),
  ('role_platform_super_admin', 'platform.billing.refund'),
  ('role_platform_super_admin', 'platform.content.moderate'),
  ('role_platform_super_admin', 'platform.kill_switch.toggle'),
  ('role_platform_super_admin', 'platform.payment.operate'),
  ('role_platform_super_admin', 'platform.payment.read'),
  ('role_platform_super_admin', 'platform.rbac.assign'),
  ('role_platform_super_admin', 'platform.rbac.read'),
  ('role_platform_super_admin', 'platform.rbac.revoke'),
  ('role_platform_super_admin', 'platform.support.read'),
  ('role_platform_super_admin', 'platform.support.reply'),
  ('role_platform_super_admin', 'platform.system.configure'),
  ('role_platform_super_admin', 'platform.tenant.create'),
  ('role_platform_super_admin', 'platform.tenant.delete'),
  ('role_platform_super_admin', 'platform.tenant.read'),
  ('role_platform_super_admin', 'platform.tenant.review'),
  ('role_platform_super_admin', 'platform.tenant.suspend'),
  ('role_platform_super_admin', 'platform.user.read'),
  ('role_platform_super_admin', 'platform.user.suspend'),
  ('role_platform_super_admin', 'platform.wallet.operate'),
  ('role_platform_super_admin', 'platform.wallet.points'),
  ('role_platform_super_admin', 'platform.wallet.read'),
  ('role_platform_ops', 'platform.audit.read'),
  ('role_platform_ops', 'platform.billing.read'),
  ('role_platform_ops', 'platform.content.moderate'),
  ('role_platform_ops', 'platform.payment.read'),
  ('role_platform_ops', 'platform.rbac.read'),
  ('role_platform_ops', 'platform.support.read'),
  ('role_platform_ops', 'platform.support.reply'),
  ('role_platform_ops', 'platform.tenant.read'),
  ('role_platform_ops', 'platform.tenant.review'),
  ('role_platform_ops', 'platform.tenant.suspend'),
  ('role_platform_ops', 'platform.user.read'),
  ('role_platform_ops', 'platform.user.suspend'),
  ('role_platform_ops', 'platform.wallet.read'),
  ('role_platform_support', 'platform.rbac.read'),
  ('role_platform_support', 'platform.support.read'),
  ('role_platform_support', 'platform.support.reply'),
  ('role_platform_support', 'platform.tenant.read'),
  ('role_platform_support', 'platform.user.read'),
  ('role_platform_auditor', 'platform.audit.export'),
  ('role_platform_auditor', 'platform.audit.read'),
  ('role_platform_auditor', 'platform.billing.read'),
  ('role_platform_auditor', 'platform.payment.read'),
  ('role_platform_auditor', 'platform.rbac.read'),
  ('role_platform_auditor', 'platform.tenant.read'),
  ('role_platform_auditor', 'platform.user.read'),
  ('role_platform_auditor', 'platform.wallet.read'),
  ('role_tenant_owner', 'tenant.admission.manage'),
  ('role_tenant_owner', 'tenant.admission.read'),
  ('role_tenant_owner', 'tenant.admission.review'),
  ('role_tenant_owner', 'tenant.attendance.manage'),
  ('role_tenant_owner', 'tenant.attendance.read'),
  ('role_tenant_owner', 'tenant.attendance.self'),
  ('role_tenant_owner', 'tenant.attendance.write'),
  ('role_tenant_owner', 'tenant.audit.export'),
  ('role_tenant_owner', 'tenant.audit.read'),
  ('role_tenant_owner', 'tenant.billing.manage'),
  ('role_tenant_owner', 'tenant.billing.read'),
  ('role_tenant_owner', 'tenant.billing.sell'),
  ('role_tenant_owner', 'tenant.billing.write'),
  ('role_tenant_owner', 'tenant.content.moderate'),
  ('role_tenant_owner', 'tenant.data.delete'),
  ('role_tenant_owner', 'tenant.data.export'),
  ('role_tenant_owner', 'tenant.exam.attempt'),
  ('role_tenant_owner', 'tenant.exam.manage'),
  ('role_tenant_owner', 'tenant.exam.read'),
  ('role_tenant_owner', 'tenant.fees.collect'),
  ('role_tenant_owner', 'tenant.fees.manage'),
  ('role_tenant_owner', 'tenant.fees.read'),
  ('role_tenant_owner', 'tenant.institution.manage'),
  ('role_tenant_owner', 'tenant.institution.read'),
  ('role_tenant_owner', 'tenant.integration.manage'),
  ('role_tenant_owner', 'tenant.member.invite'),
  ('role_tenant_owner', 'tenant.member.read'),
  ('role_tenant_owner', 'tenant.member.remove'),
  ('role_tenant_owner', 'tenant.payment.read'),
  ('role_tenant_owner', 'tenant.payment.write'),
  ('role_tenant_owner', 'tenant.profile.read'),
  ('role_tenant_owner', 'tenant.profile.update'),
  ('role_tenant_owner', 'tenant.rbac.assign'),
  ('role_tenant_owner', 'tenant.rbac.custom.create'),
  ('role_tenant_owner', 'tenant.rbac.custom.delete'),
  ('role_tenant_owner', 'tenant.rbac.custom.update'),
  ('role_tenant_owner', 'tenant.rbac.read'),
  ('role_tenant_owner', 'tenant.rbac.revoke'),
  ('role_tenant_owner', 'tenant.resource.create'),
  ('role_tenant_owner', 'tenant.resource.delete'),
  ('role_tenant_owner', 'tenant.resource.publish'),
  ('role_tenant_owner', 'tenant.resource.read'),
  ('role_tenant_owner', 'tenant.resource.update'),
  ('role_tenant_owner', 'tenant.settings.update'),
  ('role_tenant_owner', 'tenant.wallet.read'),
  ('role_tenant_owner', 'tenant.wallet.write'),
  ('role_tenant_admin', 'tenant.admission.manage'),
  ('role_tenant_admin', 'tenant.admission.read'),
  ('role_tenant_admin', 'tenant.admission.review'),
  ('role_tenant_admin', 'tenant.attendance.manage'),
  ('role_tenant_admin', 'tenant.attendance.read'),
  ('role_tenant_admin', 'tenant.attendance.self'),
  ('role_tenant_admin', 'tenant.attendance.write'),
  ('role_tenant_admin', 'tenant.audit.export'),
  ('role_tenant_admin', 'tenant.audit.read'),
  ('role_tenant_admin', 'tenant.billing.read'),
  ('role_tenant_admin', 'tenant.billing.sell'),
  ('role_tenant_admin', 'tenant.billing.write'),
  ('role_tenant_admin', 'tenant.content.moderate'),
  ('role_tenant_admin', 'tenant.data.export'),
  ('role_tenant_admin', 'tenant.exam.attempt'),
  ('role_tenant_admin', 'tenant.exam.manage'),
  ('role_tenant_admin', 'tenant.exam.read'),
  ('role_tenant_admin', 'tenant.fees.collect'),
  ('role_tenant_admin', 'tenant.fees.manage'),
  ('role_tenant_admin', 'tenant.fees.read'),
  ('role_tenant_admin', 'tenant.institution.manage'),
  ('role_tenant_admin', 'tenant.institution.read'),
  ('role_tenant_admin', 'tenant.integration.manage'),
  ('role_tenant_admin', 'tenant.member.invite'),
  ('role_tenant_admin', 'tenant.member.read'),
  ('role_tenant_admin', 'tenant.member.remove'),
  ('role_tenant_admin', 'tenant.payment.read'),
  ('role_tenant_admin', 'tenant.payment.write'),
  ('role_tenant_admin', 'tenant.profile.read'),
  ('role_tenant_admin', 'tenant.profile.update'),
  ('role_tenant_admin', 'tenant.rbac.assign'),
  ('role_tenant_admin', 'tenant.rbac.custom.create'),
  ('role_tenant_admin', 'tenant.rbac.custom.delete'),
  ('role_tenant_admin', 'tenant.rbac.custom.update'),
  ('role_tenant_admin', 'tenant.rbac.read'),
  ('role_tenant_admin', 'tenant.rbac.revoke'),
  ('role_tenant_admin', 'tenant.resource.create'),
  ('role_tenant_admin', 'tenant.resource.delete'),
  ('role_tenant_admin', 'tenant.resource.publish'),
  ('role_tenant_admin', 'tenant.resource.read'),
  ('role_tenant_admin', 'tenant.resource.update'),
  ('role_tenant_admin', 'tenant.settings.update'),
  ('role_tenant_admin', 'tenant.wallet.read'),
  ('role_tenant_admin', 'tenant.wallet.write'),
  ('role_tenant_manager', 'tenant.admission.read'),
  ('role_tenant_manager', 'tenant.admission.review'),
  ('role_tenant_manager', 'tenant.attendance.read'),
  ('role_tenant_manager', 'tenant.attendance.self'),
  ('role_tenant_manager', 'tenant.attendance.write'),
  ('role_tenant_manager', 'tenant.audit.read'),
  ('role_tenant_manager', 'tenant.billing.read'),
  ('role_tenant_manager', 'tenant.billing.sell'),
  ('role_tenant_manager', 'tenant.billing.write'),
  ('role_tenant_manager', 'tenant.content.moderate'),
  ('role_tenant_manager', 'tenant.exam.attempt'),
  ('role_tenant_manager', 'tenant.exam.manage'),
  ('role_tenant_manager', 'tenant.exam.read'),
  ('role_tenant_manager', 'tenant.fees.collect'),
  ('role_tenant_manager', 'tenant.fees.read'),
  ('role_tenant_manager', 'tenant.institution.read'),
  ('role_tenant_manager', 'tenant.member.invite'),
  ('role_tenant_manager', 'tenant.member.read'),
  ('role_tenant_manager', 'tenant.payment.read'),
  ('role_tenant_manager', 'tenant.payment.write'),
  ('role_tenant_manager', 'tenant.profile.read'),
  ('role_tenant_manager', 'tenant.rbac.read'),
  ('role_tenant_manager', 'tenant.resource.create'),
  ('role_tenant_manager', 'tenant.resource.publish'),
  ('role_tenant_manager', 'tenant.resource.read'),
  ('role_tenant_manager', 'tenant.resource.update'),
  ('role_tenant_manager', 'tenant.wallet.read'),
  ('role_tenant_manager', 'tenant.wallet.write'),
  ('role_tenant_member', 'tenant.admission.read'),
  ('role_tenant_member', 'tenant.attendance.read'),
  ('role_tenant_member', 'tenant.attendance.self'),
  ('role_tenant_member', 'tenant.billing.read'),
  ('role_tenant_member', 'tenant.billing.write'),
  ('role_tenant_member', 'tenant.exam.attempt'),
  ('role_tenant_member', 'tenant.exam.read'),
  ('role_tenant_member', 'tenant.fees.read'),
  ('role_tenant_member', 'tenant.institution.read'),
  ('role_tenant_member', 'tenant.member.read'),
  ('role_tenant_member', 'tenant.payment.read'),
  ('role_tenant_member', 'tenant.payment.write'),
  ('role_tenant_member', 'tenant.profile.read'),
  ('role_tenant_member', 'tenant.resource.create'),
  ('role_tenant_member', 'tenant.resource.read'),
  ('role_tenant_member', 'tenant.resource.update'),
  ('role_tenant_member', 'tenant.wallet.read'),
  ('role_tenant_member', 'tenant.wallet.write'),
  ('role_tenant_viewer', 'tenant.admission.read'),
  ('role_tenant_viewer', 'tenant.attendance.read'),
  ('role_tenant_viewer', 'tenant.billing.read'),
  ('role_tenant_viewer', 'tenant.exam.read'),
  ('role_tenant_viewer', 'tenant.fees.read'),
  ('role_tenant_viewer', 'tenant.institution.read'),
  ('role_tenant_viewer', 'tenant.member.read'),
  ('role_tenant_viewer', 'tenant.payment.read'),
  ('role_tenant_viewer', 'tenant.profile.read'),
  ('role_tenant_viewer', 'tenant.resource.read'),
  ('role_tenant_viewer', 'tenant.wallet.read');

COMMIT;

-- RBAC 0005: role-lifecycle guards at the database layer (steps 26-30).
-- The application layer (roles/lifecycle.js over service.js) enforces
-- these rules; this migration makes them hold even against a buggy or
-- malicious writer with direct DB access, and closes the concurrent
-- last-holder revoke race that no single-process check can see.
-- Earlier migrations are NOT edited (checksum drift).
--
-- Guards:
--  1. Custom roles cannot take a reserved code (system codes +
--     impersonation bait) — previously only the app refused this; a
--     direct INSERT could create a tenant custom role coded
--     'tenant_owner' or 'admin'.
--  2. Custom role display names cannot impersonate a reserved role
--     name (normalized: lower-cased, whitespace collapsed; equal or
--     reserved-prefix). Keep the list in sync with roles/names.js.
--  3. Non-delegatable tenant permissions (the eight sensitive powers
--     in catalog.js) can never enter a custom role. The 0001 trigger
--     only checked scope; tenant.rbac.assign in a custom role was
--     refused by the app alone.
--  4. Custom role version never goes backwards, never jumps, and a
--     same-version write cannot rename (stale-editor overwrite).
--     Same-version same-name upsert stays allowed (idempotent retry).
--  5. Revoking the last active tenant_owner / platform_super_admin,
--     or the last active holder of <scope>.rbac.assign, is refused.
--     A transaction advisory lock serializes concurrent revokes so
--     two parallel transactions cannot each see "another holder"
--     and orphan the tenant/platform between them.
--     The guard covers every write that ends holder status (revoke,
--     delete, expiry shortened into the past, role/scope/tenant
--     moved), not only revoked_at. Escape hatch: the host membership
--     mirror sets
--     app.rbac_force_last_holder='on' for its transaction ONLY after
--     the tenant module enforced its own LAST_OWNER rule and a
--     successor membership exists (mirrors syncTenantMembership
--     force). Nothing else may set it.
--  6. System roles are immutable at this layer: is_system cannot
--     flip either way, a system role's code/scope/tenant cannot
--     change, system roles and their permission rows cannot be
--     deleted, and a custom role cannot move tenant or scope.
--     (Inserting a permission row into a system role stays allowed:
--     catalog migrations such as 0004 do exactly that.)
--  7. Assignments cannot be resurrected: a revoked assignment
--     cannot be un-revoked, and an expired assignment's expiry
--     cannot be extended back to life. Renewal is a new assignment.
--  8. One display name per tenant (normalized), enforced by a
--     unique index. If pre-existing duplicates exist this migration
--     fails loudly and they must be cleaned first — silently
--     keeping impersonating duplicates is worse.
-- Not guarded here, honestly: concurrent bootstrap double-mint (a
-- second owner insert is also a legitimate assignment; the DB cannot
-- tell bootstrap from assign) — that stays a service/host concern.
BEGIN;

-- 1 + 2: reserved code and impersonating display name on custom roles.
CREATE OR REPLACE FUNCTION rbac_guard_custom_role_identity() RETURNS trigger AS $$
DECLARE normalized TEXT;
BEGIN
  IF NEW.is_system THEN
    RETURN NEW;
  END IF;
  IF NEW.code IN (
    'platform_super_admin', 'platform_ops', 'platform_support',
    'platform_auditor', 'tenant_owner', 'tenant_admin',
    'tenant_manager', 'tenant_member', 'tenant_viewer',
    'system', 'platform', 'root', 'superadmin', 'super_admin',
    'admin', 'owner'
  ) THEN
    RAISE EXCEPTION 'rbac: custom role code is reserved: %', NEW.code;
  END IF;
  normalized := lower(regexp_replace(
    normalize(NEW.name, NFKC), '\s+', ' ', 'g'));
  normalized := btrim(normalized);
  IF normalized ~ '(^|[\s\-—(:._/!])(owner|admin|administrator|moderator|root|superadmin|official|verified|মালিক|প্রশাসক|মহাপ্রশাসক|অ্যাডমিন|এডমিন|ওনার|মডারেটর)([\s\-—):._/!]|$)'
     OR normalized ~ '^(tenant owner|tenant admin|tenant administrator|tenant manager|tenant member|tenant viewer|platform super admin|platform admin|platform ops|platform support|platform auditor|super admin|superadmin|system admin|system administrator|owner|admin|administrator|system|root|moderator|support|auditor|official|verified|মালিক|প্রশাসক|মহাপ্রশাসক|সুপার অ্যাডমিন|ব্যবস্থাপক|সদস্য|দর্শক|সিস্টেম|সহায়তা|নিরীক্ষক|অফিসিয়াল)([ \-—(:]|$)'
     OR replace(normalized, '_', ' ') IN (
       'platform super admin', 'platform ops', 'platform support',
       'platform auditor', 'tenant owner', 'tenant admin',
       'tenant manager', 'tenant member', 'tenant viewer')
  THEN
    RAISE EXCEPTION 'rbac: custom role name impersonates a reserved role: %', NEW.name;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_roles_custom_identity_guard
  BEFORE INSERT OR UPDATE ON rbac_roles
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_custom_role_identity();

-- 3: non-delegatable permissions never enter a custom role.
CREATE OR REPLACE FUNCTION rbac_guard_custom_role_permissions() RETURNS trigger AS $$
DECLARE r RECORD;
BEGIN
  SELECT is_system INTO r FROM rbac_roles WHERE id = NEW.role_id;
  IF r IS NULL THEN
    RAISE EXCEPTION 'rbac: role % does not exist', NEW.role_id;
  END IF;
  IF NOT r.is_system AND NEW.permission_code IN (
    'tenant.rbac.assign', 'tenant.billing.manage',
    'tenant.integration.manage', 'tenant.data.delete',
    'tenant.institution.manage', 'tenant.attendance.manage',
    'tenant.fees.manage', 'tenant.admission.manage'
  ) THEN
    RAISE EXCEPTION 'rbac: permission % may only come from a system role, not a custom role',
      NEW.permission_code;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_role_permissions_custom_guard
  BEFORE INSERT OR UPDATE ON rbac_role_permissions
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_custom_role_permissions();

-- 4: custom role version discipline (optimistic concurrency in SQL).
CREATE OR REPLACE FUNCTION rbac_guard_custom_role_version() RETURNS trigger AS $$
BEGIN
  IF NEW.is_system OR OLD.is_system THEN
    RETURN NEW;
  END IF;
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'rbac: custom role version cannot go backwards (% -> %)',
      OLD.version, NEW.version;
  END IF;
  IF NEW.version > OLD.version + 1 THEN
    RAISE EXCEPTION 'rbac: custom role version cannot jump (% -> %)',
      OLD.version, NEW.version;
  END IF;
  IF NEW.version = OLD.version AND NEW.name <> OLD.name THEN
    RAISE EXCEPTION 'rbac: stale custom role write (version % already used for another name)',
      OLD.version;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_roles_custom_version_guard
  BEFORE UPDATE ON rbac_roles
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_custom_role_version();

-- 5: last holder / last assign-capable admin revoke guard, race-safe.
CREATE OR REPLACE FUNCTION rbac_guard_last_holder_revoke() RETURNS trigger AS $$
DECLARE
  others INTEGER;
  grants_assign BOOLEAN;
BEGIN
  -- Only an assignment that currently holds the status matters, and
  -- only when this write ends that status: revoke, delete, expiry
  -- shortened into the past, or role/scope/tenant moved away.
  IF OLD.revoked_at IS NOT NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.revoked_at IS NULL
     AND (NEW.expires_at IS NULL OR NEW.expires_at > now())
     AND NEW.role_code = OLD.role_code
     AND NEW.role_id IS NOT DISTINCT FROM OLD.role_id
     AND NEW.scope = OLD.scope
     AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id THEN
    RETURN NEW; -- still the same active holder after this write
  END IF;
  -- An already-expired assignment grants nothing; closing it is fine.
  IF OLD.expires_at IS NOT NULL AND OLD.expires_at <= now() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF current_setting('app.rbac_force_last_holder', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- Serialize concurrent revokes for this scope/tenant; in READ
  -- COMMITTED the counts below then see the winner's committed row.
  PERFORM pg_advisory_xact_lock(hashtext(
    'rbac:last-holder:' || OLD.scope || ':' || COALESCE(OLD.tenant_id, '')));

  IF OLD.role_code IN ('tenant_owner', 'platform_super_admin') THEN
    SELECT count(*) INTO others FROM rbac_role_assignments
     WHERE id <> OLD.id AND role_code = OLD.role_code
       AND scope = OLD.scope
       AND tenant_id IS NOT DISTINCT FROM OLD.tenant_id
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > now());
    IF others = 0 THEN
      RAISE EXCEPTION 'rbac: cannot revoke the last active %; assign a successor first',
        OLD.role_code;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM rbac_role_permissions
     WHERE role_id = OLD.role_id
       AND permission_code = OLD.scope || '.rbac.assign'
  ) INTO grants_assign;
  IF grants_assign THEN
    SELECT count(*) INTO others
      FROM rbac_role_assignments a
      JOIN rbac_role_permissions p
        ON p.role_id = a.role_id
       AND p.permission_code = OLD.scope || '.rbac.assign'
     WHERE a.id <> OLD.id AND a.scope = OLD.scope
       AND a.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
       AND a.revoked_at IS NULL
       AND (a.expires_at IS NULL OR a.expires_at > now());
    IF others = 0 THEN
      RAISE EXCEPTION 'rbac: cannot revoke the last active holder of %.rbac.assign; assign a successor first',
        OLD.scope;
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_assignments_last_holder_guard
  BEFORE UPDATE OR DELETE ON rbac_role_assignments
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_last_holder_revoke();

-- 6: system-role immutability + custom role tenant/scope pinning.
CREATE OR REPLACE FUNCTION rbac_guard_role_immutability() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_system THEN
      RAISE EXCEPTION 'rbac: system role % cannot be deleted', OLD.code;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.is_system <> NEW.is_system THEN
    RAISE EXCEPTION 'rbac: is_system cannot change for role %', OLD.code;
  END IF;
  IF OLD.is_system AND (NEW.code <> OLD.code OR NEW.scope <> OLD.scope
      OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
    RAISE EXCEPTION 'rbac: system role identity cannot change: %', OLD.code;
  END IF;
  IF NOT OLD.is_system AND (NEW.scope <> OLD.scope
      OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
    RAISE EXCEPTION 'rbac: custom role cannot move tenant or scope: %', OLD.code;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_roles_immutability_guard
  BEFORE UPDATE OR DELETE ON rbac_roles
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_role_immutability();

CREATE OR REPLACE FUNCTION rbac_guard_system_role_permissions() RETURNS trigger AS $$
DECLARE r RECORD;
BEGIN
  SELECT is_system, code INTO r FROM rbac_roles WHERE id = OLD.role_id;
  IF r.is_system THEN
    RAISE EXCEPTION 'rbac: system role % permissions cannot be removed or moved', r.code;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_role_permissions_system_guard
  BEFORE UPDATE OR DELETE ON rbac_role_permissions
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_system_role_permissions();

-- 7: no resurrection of revoked/expired assignments.
CREATE OR REPLACE FUNCTION rbac_guard_assignment_resurrection() RETURNS trigger AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'rbac: a revoked assignment cannot be un-revoked';
  END IF;
  IF OLD.expires_at IS NOT NULL AND OLD.expires_at <= now()
     AND (NEW.expires_at IS NULL OR NEW.expires_at > OLD.expires_at) THEN
    RAISE EXCEPTION 'rbac: an expired assignment cannot be extended back to life';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER rbac_assignments_resurrection_guard
  BEFORE UPDATE ON rbac_role_assignments
  FOR EACH ROW EXECUTE FUNCTION rbac_guard_assignment_resurrection();

-- 8: one normalized display name per tenant for custom roles.
CREATE UNIQUE INDEX rbac_roles_custom_name_unique_idx
  ON rbac_roles (tenant_id,
    btrim(lower(regexp_replace(normalize(name, NFKC), '\s+', ' ', 'g'))))
  WHERE NOT is_system;

COMMIT;

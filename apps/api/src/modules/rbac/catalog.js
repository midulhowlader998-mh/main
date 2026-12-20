/**
 * Permission catalog + system role/permission matrix.
 *
 * Two strictly separated scopes:
 *  - platform: operates the whole platform. Assignments have tenantId = null.
 *  - tenant:   operates inside exactly one tenant. Assignments carry that
 *              tenantId and grant nothing in any other tenant.
 * A platform permission NEVER satisfies a tenant check and vice versa — not
 * even for platform_super_admin / tenant_owner. Permission codes are prefixed
 * with their scope (`platform.*` / `tenant.*`) so the separation is visible in
 * every log line and enforceable in SQL (see migrations/).
 *
 * Deny-by-default: a permission that is not in this catalog does not exist,
 * there are no wildcards, and there are no direct per-user grants — access
 * only ever comes from an active role assignment in the exact scope.
 *
 * `delegatable: false` permissions are sensitive powers that may only ever
 * come from a system role; they can never be put into a tenant custom role.
 */

export const SCOPES = Object.freeze(["platform", "tenant"]);

const p = (code, description, opts = {}) => Object.freeze({
  code,
  scope: code.split(".")[0],
  description,
  sensitive: Boolean(opts.sensitive),
  delegatable: opts.delegatable !== false,
});

export const PERMISSIONS = Object.freeze([
  // ---- platform scope (18) ----
  p("platform.tenant.read", "View tenants on the platform"),
  p("platform.tenant.create", "Create / provision a tenant"),
  p("platform.tenant.suspend", "Suspend or reactivate a tenant"),
  p("platform.tenant.delete", "Delete a tenant and its data", { sensitive: true, delegatable: false }),
  p("platform.user.read", "View platform user accounts"),
  p("platform.user.suspend", "Suspend or reactivate a user account"),
  p("platform.rbac.read", "View platform roles, matrix and assignments"),
  p("platform.rbac.assign", "Assign platform roles", { sensitive: true, delegatable: false }),
  p("platform.rbac.revoke", "Revoke platform role assignments"),
  p("platform.audit.read", "View the platform audit log"),
  p("platform.audit.export", "Export the platform audit log", { sensitive: true }),
  p("platform.billing.read", "View platform billing"),
  p("platform.billing.refund", "Issue refunds", { sensitive: true, delegatable: false }),
  p("platform.content.moderate", "Moderate content platform-wide"),
  p("platform.support.read", "View support tickets"),
  p("platform.support.reply", "Reply to support tickets"),
  p("platform.system.configure", "Change platform system configuration", { sensitive: true, delegatable: false }),
  p("platform.kill_switch.toggle", "Toggle module kill-switches", { sensitive: true, delegatable: false }),
  // ---- tenant scope (25) ----
  p("tenant.profile.read", "View the tenant profile / public site identity"),
  p("tenant.profile.update", "Update the tenant profile"),
  p("tenant.member.read", "View tenant members"),
  p("tenant.member.invite", "Invite members to the tenant"),
  p("tenant.member.remove", "Remove members from the tenant"),
  p("tenant.rbac.read", "View tenant roles, matrix and assignments"),
  p("tenant.rbac.assign", "Assign tenant roles", { sensitive: true, delegatable: false }),
  p("tenant.rbac.revoke", "Revoke tenant role assignments"),
  p("tenant.rbac.custom.create", "Create tenant custom roles"),
  p("tenant.rbac.custom.update", "Update tenant custom roles"),
  p("tenant.rbac.custom.delete", "Delete tenant custom roles"),
  p("tenant.billing.read", "View tenant billing"),
  p("tenant.billing.manage", "Manage tenant billing / payment methods", { sensitive: true, delegatable: false }),
  p("tenant.resource.read", "View tenant resources (content, courses, products, pages)"),
  p("tenant.resource.create", "Create tenant resources"),
  p("tenant.resource.update", "Update tenant resources"),
  p("tenant.resource.delete", "Delete tenant resources"),
  p("tenant.resource.publish", "Publish tenant resources"),
  p("tenant.content.moderate", "Moderate content inside the tenant"),
  p("tenant.audit.read", "View the tenant audit log"),
  p("tenant.audit.export", "Export the tenant audit log", { sensitive: true }),
  p("tenant.settings.update", "Update tenant settings"),
  p("tenant.integration.manage", "Manage tenant integrations / API keys", { sensitive: true, delegatable: false }),
  p("tenant.data.export", "Export tenant data", { sensitive: true }),
  p("tenant.data.delete", "Delete tenant data", { sensitive: true, delegatable: false }),
]);

export const PERMISSION_BY_CODE = new Map(PERMISSIONS.map((x) => [x.code, x]));
export const PLATFORM_PERMISSIONS = Object.freeze(
  PERMISSIONS.filter((x) => x.scope === "platform").map((x) => x.code));
export const TENANT_PERMISSIONS = Object.freeze(
  PERMISSIONS.filter((x) => x.scope === "tenant").map((x) => x.code));

const role = (code, scope, description, permissions) => Object.freeze({
  code, scope, description, system: true,
  permissions: Object.freeze([...permissions].sort()),
});

const without = (all, ...drop) => all.filter((x) => !drop.includes(x));

/** The system matrix. Explicit sets — no inheritance is resolved at runtime. */
export const ROLE_DEFINITIONS = Object.freeze([
  role("platform_super_admin", "platform", "Full platform operator", PLATFORM_PERMISSIONS),
  role("platform_ops", "platform", "Day-to-day platform operations (no role assignment, config or kill-switch)", [
    "platform.tenant.read", "platform.tenant.suspend",
    "platform.user.read", "platform.user.suspend",
    "platform.rbac.read", "platform.audit.read", "platform.billing.read",
    "platform.content.moderate", "platform.support.read", "platform.support.reply",
  ]),
  role("platform_support", "platform", "Support desk only", [
    "platform.tenant.read", "platform.user.read", "platform.rbac.read",
    "platform.support.read", "platform.support.reply",
  ]),
  role("platform_auditor", "platform", "Read-only platform auditor", [
    "platform.tenant.read", "platform.user.read", "platform.rbac.read",
    "platform.audit.read", "platform.audit.export", "platform.billing.read",
  ]),
  role("tenant_owner", "tenant", "Tenant owner — every tenant permission", TENANT_PERMISSIONS),
  role("tenant_admin", "tenant", "Tenant administrator (no billing management, no data deletion)",
    without(TENANT_PERMISSIONS, "tenant.billing.manage", "tenant.data.delete")),
  role("tenant_manager", "tenant", "Manages members and resources, cannot assign roles", [
    "tenant.profile.read", "tenant.member.read", "tenant.member.invite",
    "tenant.rbac.read", "tenant.resource.read", "tenant.resource.create",
    "tenant.resource.update", "tenant.resource.publish",
    "tenant.content.moderate", "tenant.audit.read",
  ]),
  role("tenant_member", "tenant", "Regular tenant member", [
    "tenant.profile.read", "tenant.member.read",
    "tenant.resource.read", "tenant.resource.create", "tenant.resource.update",
  ]),
  role("tenant_viewer", "tenant", "Read-only tenant access", [
    "tenant.profile.read", "tenant.member.read", "tenant.resource.read",
  ]),
]);

export const ROLE_BY_CODE = new Map(ROLE_DEFINITIONS.map((r) => [r.code, r]));

/** Codes a tenant custom role may never take (system codes + impersonation bait). */
export const RESERVED_ROLE_CODES = Object.freeze([
  ...ROLE_DEFINITIONS.map((r) => r.code),
  "system", "platform", "root", "superadmin", "super_admin", "admin", "owner",
]);

// Catalog invariants, checked at import: a broken matrix must never boot.
for (const r of ROLE_DEFINITIONS) {
  for (const code of r.permissions) {
    const perm = PERMISSION_BY_CODE.get(code);
    if (!perm) throw new Error(`rbac catalog: role ${r.code} references unknown permission ${code}`);
    if (perm.scope !== r.scope) {
      throw new Error(`rbac catalog: ${r.scope} role ${r.code} holds ${perm.scope} permission ${code}`);
    }
  }
}
for (const perm of PERMISSIONS) {
  if (!SCOPES.includes(perm.scope)) throw new Error(`rbac catalog: bad scope in ${perm.code}`);
}

/** Deep-copied, JSON-safe view of the system matrix (for APIs / admin UI). */
export function permissionMatrix() {
  return {
    scopes: [...SCOPES],
    permissions: PERMISSIONS.map((x) => ({ ...x })),
    roles: ROLE_DEFINITIONS.map((r) => ({ ...r, permissions: [...r.permissions] })),
  };
}

import { ROLE_BY_CODE } from "../catalog.js";

/**
 * Post-login landing resolution (steps 26-30): which screen a user
 * reaches for each role they hold. The permission engine existed;
 * nothing decided the destination, the multi-role choice, or the
 * honest no-role state. This module is pure decision logic over the
 * service's active assignments — the host renders the destination key
 * and must never invent its own ranking.
 *
 * Ranking (tenant): owner 40 > admin 30 > manager 20 > custom 15 >
 * member 10 > viewer 0. A custom role outranks plain membership (it
 * was granted for a job) but never outranks the tenant's own manager
 * line. Platform roles each have their own screen and are never
 * mixed into a tenant choice.
 */

export const ROLE_RANK = Object.freeze({
  tenant_owner: 40,
  tenant_admin: 30,
  tenant_manager: 20,
  tenant_member: 10,
  tenant_viewer: 0,
});
export const CUSTOM_ROLE_RANK = 15;

const PLATFORM_RANK = Object.freeze({
  platform_super_admin: 40,
  platform_ops: 30,
  platform_support: 20,
  platform_auditor: 10,
});

/** Destination screen keys per system role. Custom roles land on the
 *  tenant home; their extra permissions surface inside it. */
export const ROLE_DESTINATIONS = Object.freeze({
  platform_super_admin: "platform-admin",
  platform_ops: "platform-ops",
  platform_support: "platform-support",
  platform_auditor: "platform-audit",
  tenant_owner: "tenant-admin",
  tenant_admin: "tenant-admin",
  tenant_manager: "tenant-manage",
  tenant_member: "tenant-home",
  tenant_viewer: "tenant-view",
});
export const CUSTOM_ROLE_DESTINATION = "tenant-home";
export const NO_ROLE_DESTINATION = "onboarding";
export const PICKER_DESTINATION = "choose-workspace";

/** Bilingual labels for system roles; custom roles carry their name. */
export const ROLE_LABELS = Object.freeze({
  platform_super_admin: { bn: "প্ল্যাটফর্ম মহাপ্রশাসক", en: "Platform Super Admin" },
  platform_ops: { bn: "প্ল্যাটফর্ম পরিচালনা", en: "Platform Operations" },
  platform_support: { bn: "প্ল্যাটফর্ম সহায়তা", en: "Platform Support" },
  platform_auditor: { bn: "প্ল্যাটফর্ম নিরীক্ষক", en: "Platform Auditor" },
  tenant_owner: { bn: "মালিক", en: "Owner" },
  tenant_admin: { bn: "প্রশাসক", en: "Admin" },
  tenant_manager: { bn: "ব্যবস্থাপক", en: "Manager" },
  tenant_member: { bn: "সদস্য", en: "Member" },
  tenant_viewer: { bn: "দর্শক", en: "Viewer" },
});

function describeAssignment(service, a) {
  const system = ROLE_BY_CODE.get(a.roleCode);
  if (system) {
    return {
      assignmentId: a.id, roleCode: a.roleCode, scope: a.scope,
      tenantId: a.tenantId, system: true, roleMissing: false,
      rank: a.scope === "platform"
        ? PLATFORM_RANK[a.roleCode] ?? 0
        : ROLE_RANK[a.roleCode] ?? 0,
      destination: ROLE_DESTINATIONS[a.roleCode] ?? null,
      labels: { ...ROLE_LABELS[a.roleCode] },
      expiresAt: a.expiresAt,
    };
  }
  // Custom role: resolve its display name inside its own tenant. A
  // deleted custom role leaves an assignment that grants nothing;
  // surface it as roleMissing with no destination, never hide it and
  // never let it win a landing choice.
  let custom = null;
  if (a.tenantId) {
    custom = service.listCustomRoles(a.tenantId)
      .find((r) => r.code === a.roleCode) ?? null;
  }
  if (!custom) {
    return {
      assignmentId: a.id, roleCode: a.roleCode, scope: a.scope,
      tenantId: a.tenantId, system: false, roleMissing: true,
      rank: -1, destination: null,
      labels: { bn: a.roleCode, en: a.roleCode },
      expiresAt: a.expiresAt,
    };
  }
  return {
    assignmentId: a.id, roleCode: a.roleCode, scope: a.scope,
    tenantId: a.tenantId, system: false, roleMissing: false,
    rank: CUSTOM_ROLE_RANK, destination: CUSTOM_ROLE_DESTINATION,
    labels: { bn: custom.name, en: custom.name },
    expiresAt: a.expiresAt,
  };
}

const byRankThenCode = (x, y) =>
  y.rank - x.rank || x.roleCode.localeCompare(y.roleCode);

/**
 * The caller's own active roles, grouped: platform roles, and tenant
 * roles per tenant. Expired and revoked assignments never appear
 * (activeOnly). This is a self view; the host must only ever call it
 * for the authenticated user, exactly like /rbac/me/effective.
 */
export function myRoles(service, userId) {
  const active = service.listAssignments({ userId, activeOnly: true })
    .map((a) => describeAssignment(service, a));
  const platform = active.filter((r) => r.scope === "platform")
    .sort(byRankThenCode);
  const tenants = new Map();
  for (const r of active.filter((x) => x.scope === "tenant")) {
    if (!tenants.has(r.tenantId)) tenants.set(r.tenantId, []);
    tenants.get(r.tenantId).push(r);
  }
  const tenantGroups = [...tenants.entries()]
    .map(([tenantId, roles]) => ({ tenantId, roles: roles.sort(byRankThenCode) }))
    .sort((x, y) =>
      (y.roles[0]?.rank ?? -1) - (x.roles[0]?.rank ?? -1) ||
      x.tenantId.localeCompare(y.tenantId));
  return { userId, platform, tenants: tenantGroups };
}

/**
 * Deterministic landing decision.
 *
 *  - tenantId given: highest-ranked usable role in that tenant;
 *    no usable role there -> honest no-access for that tenant
 *    (never silently fall back to another tenant's screen).
 *  - no tenantId: platform role wins its own screen; else a single
 *    tenant goes straight in; several tenants -> picker; none ->
 *    onboarding with reason no_active_role.
 *
 * `choices` always lists the alternatives the user may pick instead,
 * in the same deterministic order.
 */
export function resolveLanding(service, userId, { tenantId = null } = {}) {
  // Module kill-switch off: every permission denies, so landing on
  // an admin screen would be a dishonest state. Say so plainly.
  if (service.killSwitch && !service.killSwitch.isEnabled("module")) {
    return {
      userId, destination: "service-unavailable", reason: "module_disabled",
      tenantId, role: null, choices: [],
    };
  }
  const mine = myRoles(service, userId);
  const usable = (roles) => roles.filter((r) => !r.roleMissing && r.destination);

  if (tenantId != null) {
    const group = mine.tenants.find((g) => g.tenantId === tenantId);
    const roles = group ? usable(group.roles) : [];
    if (!roles.length) {
      return {
        userId, destination: NO_ROLE_DESTINATION, reason: "no_active_role_in_tenant",
        tenantId, role: null, choices: [],
      };
    }
    return {
      userId, destination: roles[0].destination, reason: "tenant_role",
      tenantId, role: roles[0], choices: roles.slice(1),
    };
  }

  const platform = usable(mine.platform);
  if (platform.length) {
    return {
      userId, destination: platform[0].destination, reason: "platform_role",
      tenantId: null, role: platform[0],
      choices: [
        ...platform.slice(1),
        ...mine.tenants.flatMap((g) => usable(g.roles).slice(0, 1)),
      ],
    };
  }

  const tenantChoices = mine.tenants
    .map((g) => usable(g.roles)[0])
    .filter(Boolean);
  if (tenantChoices.length === 1) {
    return {
      userId, destination: tenantChoices[0].destination, reason: "single_tenant",
      tenantId: tenantChoices[0].tenantId, role: tenantChoices[0], choices: [],
    };
  }
  if (tenantChoices.length > 1) {
    return {
      userId, destination: PICKER_DESTINATION, reason: "multiple_tenants",
      tenantId: null, role: null, choices: tenantChoices,
    };
  }
  return {
    userId, destination: NO_ROLE_DESTINATION, reason: "no_active_role",
    tenantId: null, role: null, choices: [],
  };
}

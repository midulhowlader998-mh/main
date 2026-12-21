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
  // ---- platform scope (27) ----
  p("platform.tenant.read", "View tenants on the platform"),
  p("platform.tenant.review", "Review and activate tenants submitted for review"),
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
  // Steps 101-105: plan catalog management is its own sensitive power,
  // separable from billing read/refund. Only platform_super_admin
  // holds it (via PLATFORM_PERMISSIONS); ops/auditor deliberately do not.
  p("platform.billing.plan.manage", "Create, publish and deactivate billing plans", { sensitive: true, delegatable: false }),
  // Money operations (Wave 11): wallet/payment ops are platform-only so a
  // tenant admin can never execute their own payout, confirm their own
  // top-up, mint points, or refund a payment to themselves. The services
  // still scope records to the bound tenant; these codes only say who
  // may operate, never which tenant's records are reachable.
  p("platform.wallet.read", "View wallet operations state"),
  p("platform.wallet.operate", "Freeze/unfreeze wallets, resolve escrow, execute/reject payouts, confirm top-ups", { sensitive: true, delegatable: false }),
  p("platform.wallet.points", "Grant wallet points", { sensitive: true, delegatable: false }),
  p("platform.payment.read", "View payments, settlements and provider state"),
  p("platform.payment.operate", "Reconcile payments and issue payment refunds", { sensitive: true, delegatable: false }),
  p("platform.content.moderate", "Moderate content platform-wide"),
  p("platform.support.read", "View support tickets"),
  p("platform.support.reply", "Reply to support tickets"),
  p("platform.system.configure", "Change platform system configuration", { sensitive: true, delegatable: false }),
  p("platform.kill_switch.toggle", "Toggle module kill-switches", { sensitive: true, delegatable: false }),
  // Wave 26: publishing terms is a legal act, separable from general
  // system configuration — its own sensitive, non-delegatable code.
  // Only platform_super_admin holds it (via PLATFORM_PERMISSIONS);
  // platform_ops deliberately does not.
  p("platform.terms.manage", "Register and make effective platform terms versions", { sensitive: true, delegatable: false }),
  // Steps 46-50: ops-added reserved names (brand protection).
  p("platform.reserved_names.manage", "Add or remove ops reserved names", { sensitive: true, delegatable: false }),
  // ---- tenant scope (46) ----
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
  p("tenant.billing.read", "View own invoices and tenant prices"),
  p("tenant.billing.write", "Buy: checkout, payment intents, subscriptions"),
  p("tenant.billing.sell", "Sell: create prices and record revenue splits"),
  p("tenant.billing.manage", "Manage tenant billing / payment methods", { sensitive: true, delegatable: false }),
  p("tenant.wallet.read", "View own wallet balance, statement, limits and points"),
  p("tenant.wallet.write", "Use own wallet: open, top up, transfer, escrow, request payout, spend points"),
  p("tenant.payment.read", "View own payments and configured providers"),
  p("tenant.payment.write", "Start a payment as the payer"),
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
  // Education operations (Wave 12): institution structure, exams,
  // attendance, fees and admission inside one tenant. The *.manage
  // codes are owner/admin powers (onboarding/structure, fee plans +
  // waivers + reversals, admission cycles, leave decisions + roster)
  // and are never custom-role delegatable; the staff codes
  // (exam.manage, attendance.write, fees.collect, admission.review)
  // ARE delegatable so a tenant can build teacher / accountant /
  // reviewer custom roles. Reads are own-record scoped in the module
  // routes for member/viewer; staff reads are tenant-wide.
  p("tenant.institution.read", "View institution structure (classes, sections, subjects, terms)"),
  p("tenant.institution.manage", "Onboard the institution and change its structure", { sensitive: true, delegatable: false }),
  p("tenant.exam.read", "View published exams (student view, no answer keys) and own results"),
  p("tenant.exam.attempt", "Sit exams: start/submit own attempts"),
  p("tenant.exam.manage", "Author/publish/close exams, mark CQ, publish and view all results"),
  p("tenant.attendance.read", "View routines/sessions and own attendance and leave records"),
  p("tenant.attendance.self", "Self check-in and own leave requests"),
  p("tenant.attendance.write", "Manage routines/sessions and mark attendance for others"),
  p("tenant.attendance.manage", "Roster changes, reopen sessions, decide leave", { sensitive: true, delegatable: false }),
  p("tenant.fees.read", "View fee plans and own fee invoices, collections and receipts"),
  p("tenant.fees.collect", "Issue fee invoices and record/verify collections (accountant work)"),
  p("tenant.fees.manage", "Fee plans, waivers, voids, collection reversals, fee audit", { sensitive: true, delegatable: false }),
  p("tenant.admission.read", "View admission cycles of the tenant (staff view)"),
  p("tenant.admission.review", "Review admission applications, verify documents, make offers"),
  p("tenant.admission.manage", "Create/open/close admission cycles and set seat capacity", { sensitive: true, delegatable: false }),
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
    "platform.tenant.read", "platform.tenant.review", "platform.tenant.suspend",
    "platform.user.read", "platform.user.suspend",
    "platform.rbac.read", "platform.audit.read", "platform.billing.read",
    "platform.wallet.read", "platform.payment.read",
    "platform.content.moderate", "platform.support.read", "platform.support.reply",
    "platform.reserved_names.manage",
  ]),
  role("platform_support", "platform", "Support desk only", [
    "platform.tenant.read", "platform.user.read", "platform.rbac.read",
    "platform.support.read", "platform.support.reply",
  ]),
  role("platform_auditor", "platform", "Read-only platform auditor", [
    "platform.tenant.read", "platform.user.read", "platform.rbac.read",
    "platform.audit.read", "platform.audit.export", "platform.billing.read",
    "platform.wallet.read", "platform.payment.read",
  ]),
  role("tenant_owner", "tenant", "Tenant owner — every tenant permission", TENANT_PERMISSIONS),
  role("tenant_admin", "tenant", "Tenant administrator (no billing management, no data deletion)",
    without(TENANT_PERMISSIONS, "tenant.billing.manage", "tenant.data.delete")),
  role("tenant_manager", "tenant", "Manages members and resources, sells, education staff (teacher/accountant/reviewer), cannot assign roles", [
    "tenant.profile.read", "tenant.member.read", "tenant.member.invite",
    "tenant.rbac.read", "tenant.resource.read", "tenant.resource.create",
    "tenant.resource.update", "tenant.resource.publish",
    "tenant.content.moderate", "tenant.audit.read",
    "tenant.wallet.read", "tenant.wallet.write",
    "tenant.billing.read", "tenant.billing.write", "tenant.billing.sell",
    "tenant.payment.read", "tenant.payment.write",
    // Wave 12 education staff: author/mark exams, mark attendance,
    // collect fees, review admissions — but no *.manage powers.
    "tenant.institution.read",
    "tenant.exam.read", "tenant.exam.attempt", "tenant.exam.manage",
    "tenant.attendance.read", "tenant.attendance.self", "tenant.attendance.write",
    "tenant.fees.read", "tenant.fees.collect",
    "tenant.admission.read", "tenant.admission.review",
  ]),
  role("tenant_member", "tenant", "Regular tenant member (own wallet/billing/payments, student: exams, attendance, own fees)", [
    "tenant.profile.read", "tenant.member.read",
    "tenant.resource.read", "tenant.resource.create", "tenant.resource.update",
    "tenant.wallet.read", "tenant.wallet.write",
    "tenant.billing.read", "tenant.billing.write",
    "tenant.payment.read", "tenant.payment.write",
    "tenant.institution.read",
    "tenant.exam.read", "tenant.exam.attempt",
    "tenant.attendance.read", "tenant.attendance.self",
    "tenant.fees.read", "tenant.admission.read",
  ]),
  role("tenant_viewer", "tenant", "Read-only tenant access (incl. own money/education records)", [
    "tenant.profile.read", "tenant.member.read", "tenant.resource.read",
    "tenant.wallet.read", "tenant.billing.read", "tenant.payment.read",
    "tenant.institution.read", "tenant.exam.read", "tenant.attendance.read",
    "tenant.fees.read", "tenant.admission.read",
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

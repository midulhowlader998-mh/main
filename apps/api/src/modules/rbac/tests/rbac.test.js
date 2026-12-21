import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PERMISSIONS, PLATFORM_PERMISSIONS, ROLE_DEFINITIONS, TENANT_PERMISSIONS,
  RbacService, createRbacRoutes,
} from "../index.js";

const T1 = "tenant-1";
const T2 = "tenant-2";
const DAY = 24 * 60 * 60 * 1000;

function makeService(over = {}) {
  let nowMs = Date.parse("2026-12-20T00:00:00Z");
  const service = new RbacService({ now: () => nowMs, ...over });
  return { service, advance: (ms) => { nowMs += ms; }, now: () => nowMs };
}
/** Bootstrapped platform super admin + tenant owner, the normal starting point. */
function seeded(over = {}) {
  const ctx = makeService(over);
  ctx.service.bootstrapPlatformSuperAdmin("root", { reason: "initial platform setup" });
  ctx.service.bootstrapTenantOwner(T1, "owner1", { reason: "tenant created" });
  return ctx;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("catalog/matrix invariants: 73 permissions, 9 roles, scope-pure, counted", () => {
  assert.equal(PERMISSIONS.length, 73);
  assert.equal(PLATFORM_PERMISSIONS.length, 27);
  assert.equal(TENANT_PERMISSIONS.length, 46);
  assert.equal(ROLE_DEFINITIONS.length, 9);
  assert.equal(ROLE_DEFINITIONS.reduce((n, r) => n + r.permissions.length, 0), 201);
  for (const r of ROLE_DEFINITIONS) {
    assert.ok(r.permissions.every((c) => c.startsWith(`${r.scope}.`)), r.code);
    assert.equal(new Set(r.permissions).size, r.permissions.length, r.code);
  }
  const byCode = Object.fromEntries(ROLE_DEFINITIONS.map((r) => [r.code, r.permissions]));
  assert.deepEqual([...byCode.platform_super_admin].sort(), [...PLATFORM_PERMISSIONS].sort());
  assert.deepEqual([...byCode.tenant_owner].sort(), [...TENANT_PERMISSIONS].sort());
  // Read-only roles hold only read/export permissions.
  for (const c of [...byCode.platform_auditor, ...byCode.tenant_viewer]) {
    assert.match(c, /\.(read|export)$/);
  }
  // Subset chains the delegation rules rely on.
  const subset = (a, b) => byCode[a].every((c) => byCode[b].includes(c));
  assert.ok(subset("tenant_viewer", "tenant_member"));
  assert.ok(subset("tenant_member", "tenant_manager"));
  assert.ok(subset("tenant_manager", "tenant_admin"));
  assert.ok(subset("tenant_admin", "tenant_owner"));
  assert.ok(subset("platform_support", "platform_ops"));
  assert.ok(subset("platform_ops", "platform_super_admin"));
  // SEC-11: tenant review/suspension are platform decisions — ops and
  // super-admin hold them, no tenant role (owner included) ever does.
  for (const c of ["platform.tenant.review", "platform.tenant.suspend"]) {
    assert.ok(byCode.platform_ops.includes(c), c);
    assert.ok(byCode.platform_super_admin.includes(c), c);
    assert.ok(!byCode.tenant_owner.includes(c), `${c} must stay out of tenant scope`);
  }
  // Wave 11: self-service money codes are tenant-scoped; operating
  // powers (payout execute, top-up confirm, points, refunds) are
  // platform-scoped only, so no tenant role can hold them.
  for (const c of ["tenant.wallet.read", "tenant.wallet.write",
    "tenant.billing.write", "tenant.billing.sell",
    "tenant.payment.read", "tenant.payment.write"]) {
    assert.ok(byCode.tenant_member.includes(c) || c === "tenant.billing.sell", c);
    assert.ok(byCode.tenant_manager.includes(c), c);
  }
  assert.ok(!byCode.tenant_member.includes("tenant.billing.sell"),
    "members buy, they do not set prices");
  for (const c of ["platform.wallet.operate", "platform.wallet.points",
    "platform.payment.operate", "platform.billing.refund",
    // Wave 26: terms publishing is super-admin only, never delegatable.
    "platform.terms.manage",
    // Steps 101-105: plan catalog management is super-admin only.
    "platform.billing.plan.manage"]) {
    assert.ok(!byCode.tenant_owner.includes(c), `${c} must stay out of tenant scope`);
    assert.ok(byCode.platform_super_admin.includes(c), c);
    assert.ok(!byCode.platform_ops.includes(c), `${c} is super-admin only in the matrix`);
  }
  // Wave 12: education staff codes sit with manager (teacher /
  // accountant / reviewer), student codes with member, reads with
  // viewer; the *.manage powers stay owner/admin only.
  for (const c of ["tenant.exam.manage", "tenant.attendance.write",
    "tenant.fees.collect", "tenant.admission.review"]) {
    assert.ok(byCode.tenant_manager.includes(c), c);
    assert.ok(!byCode.tenant_member.includes(c), `${c} is staff-only`);
  }
  for (const c of ["tenant.exam.attempt", "tenant.attendance.self"]) {
    assert.ok(byCode.tenant_member.includes(c), c);
    assert.ok(!byCode.tenant_viewer.includes(c), `${c} is not read-only`);
  }
  for (const c of ["tenant.institution.manage", "tenant.attendance.manage",
    "tenant.fees.manage", "tenant.admission.manage"]) {
    assert.ok(!byCode.tenant_manager.includes(c), `${c} is owner/admin only`);
    assert.ok(byCode.tenant_admin.includes(c), c);
    assert.equal(PERMISSIONS.find((x) => x.code === c).delegatable, false, c);
  }
  // Sensitive powers are system-role only.
  for (const c of ["platform.rbac.assign", "platform.kill_switch.toggle",
    "tenant.rbac.assign", "tenant.billing.manage", "tenant.data.delete",
    "tenant.integration.manage",
    // Wave 11 money ops: platform-only, never custom-role delegatable.
    "platform.wallet.operate", "platform.wallet.points",
    "platform.payment.operate", "platform.billing.refund",
    "platform.terms.manage"]) {
    assert.equal(PERMISSIONS.find((x) => x.code === c).delegatable, false, c);
  }
});

test("migration seed equals the code matrix exactly (no drift)", () => {
  // 0001 seed + later grant migrations (0004 terms.manage, 0007
  // reserved_names.manage, 0008 billing.plan.manage); 0001 itself
  // is never edited after apply (checksum drift).
  const sql = ["0001_rbac.sql", "0004_rbac_terms_permission.sql", "0007_rbac_reserved_names_permission.sql", "0008_rbac_billing_plan_permission.sql"]
    .map((f) => readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), "utf8"))
    .join("\n");
  const seededPairs = [...sql.matchAll(/\('role_([a-z_]+)', '([a-z]+\.[a-z0-9_.]+)'\)/g)]
    .map((m) => `${m[1]}|${m[2]}`).sort();
  const codePairs = ROLE_DEFINITIONS
    .flatMap((r) => r.permissions.map((c) => `${r.code}|${c}`)).sort();
  assert.deepEqual(seededPairs, codePairs);
  assert.equal(seededPairs.length, 201);
});

test("deny-by-default: no assignment, unknown permission, missing tenant", () => {
  const { service } = seeded();
  assert.equal(service.can("nobody", "tenant.resource.read", { tenantId: T1 }), false);
  assert.equal(service.explain("nobody", "tenant.resource.read", { tenantId: T1 }).reason, "not_granted");
  assert.equal(service.explain("owner1", "tenant.resource.fly", { tenantId: T1 }).reason, "unknown_permission");
  assert.equal(service.can("owner1", "tenant.*", { tenantId: T1 }), false); // no wildcards
  assert.equal(service.explain("owner1", "tenant.resource.read").reason, "tenant_required");
  assert.equal(code(() => service.assertCan("nobody", "tenant.resource.read", { tenantId: T1 })),
    "PERMISSION_DENIED");
});

test("scope separation: platform never grants tenant access and vice versa", () => {
  const { service } = seeded();
  // platform_super_admin has every platform permission, zero tenant ones.
  assert.equal(service.can("root", "platform.tenant.suspend"), true);
  assert.equal(service.can("root", "tenant.resource.read", { tenantId: T1 }), false);
  assert.equal(service.explain("root", "tenant.resource.read", { tenantId: T1 }).reason, "not_granted");
  assert.deepEqual(service.effectivePermissions("root", { scope: "tenant", tenantId: T1 }), []);
  // tenant_owner has every tenant permission in T1, zero platform ones, none in T2.
  assert.equal(service.can("owner1", "tenant.data.delete", { tenantId: T1 }), true);
  assert.equal(service.can("owner1", "platform.tenant.read"), false);
  assert.equal(service.can("owner1", "tenant.resource.read", { tenantId: T2 }), false);
  assert.equal(service.explain("owner1", "tenant.resource.read", { tenantId: T2 }).reason, "scope_mismatch");
});

test("bootstrap: once per scope/tenant, reason required, second root refused", () => {
  const { service } = makeService();
  assert.equal(code(() => service.bootstrapPlatformSuperAdmin("root", {})), "REASON_REQUIRED");
  service.bootstrapPlatformSuperAdmin("root", { reason: "initial setup" });
  assert.equal(code(() => service.bootstrapPlatformSuperAdmin("root2", { reason: "second root" })),
    "BOOTSTRAP_NOT_AVAILABLE");
  service.bootstrapTenantOwner(T1, "owner1", { reason: "tenant created" });
  service.bootstrapTenantOwner(T2, "owner2", { reason: "other tenant created" }); // per-tenant
  assert.equal(code(() => service.bootstrapTenantOwner(T1, "x", { reason: "again" })),
    "BOOTSTRAP_NOT_AVAILABLE");
  assert.ok(service.auditLog().filter((e) => e.type === "bootstrap_granted").length === 3);
});

test("assign happy path + duplicate, self-assign, unknown role, scope mismatch", () => {
  const { service } = seeded();
  const a = service.assignRole("owner1", { userId: "u1", roleCode: "tenant_member", tenantId: T1 });
  assert.equal(a.active, true);
  assert.equal(service.can("u1", "tenant.resource.create", { tenantId: T1 }), true);
  assert.equal(service.can("u1", "tenant.resource.delete", { tenantId: T1 }), false);
  assert.equal(code(() => service.assignRole("owner1",
    { userId: "u1", roleCode: "tenant_member", tenantId: T1 })), "ASSIGNMENT_CONFLICT");
  assert.equal(code(() => service.assignRole("owner1",
    { userId: "owner1", roleCode: "tenant_member", tenantId: T1 })), "SELF_ASSIGNMENT_FORBIDDEN");
  assert.equal(code(() => service.assignRole("owner1",
    { userId: "u2", roleCode: "tenant_wizard", tenantId: T1 })), "ROLE_NOT_FOUND");
  assert.equal(code(() => service.assignRole("root",
    { userId: "u2", roleCode: "platform_ops", tenantId: T1 })), "SCOPE_MISMATCH");
  assert.equal(code(() => service.assignRole("owner1",
    { userId: "u2", roleCode: "tenant_member" })), "TENANT_REQUIRED");
  // A member has no rbac.assign and cannot grant anything.
  assert.equal(code(() => service.assignRole("u1",
    { userId: "u2", roleCode: "tenant_viewer", tenantId: T1 })), "PERMISSION_DENIED");
  // Tenant owner cannot assign platform roles; platform root cannot assign tenant roles.
  assert.equal(code(() => service.assignRole("owner1",
    { userId: "u2", roleCode: "platform_ops" })), "PERMISSION_DENIED");
  assert.equal(code(() => service.assignRole("root",
    { userId: "u2", roleCode: "tenant_member", tenantId: T1 })), "PERMISSION_DENIED");
});

test("delegation subset rule: admin cannot mint an owner, owner can", () => {
  const { service } = seeded();
  service.assignRole("owner1", { userId: "admin1", roleCode: "tenant_admin", tenantId: T1 });
  let err;
  try {
    service.assignRole("admin1", { userId: "u1", roleCode: "tenant_owner", tenantId: T1 });
  } catch (e) { err = e; }
  assert.equal(err.code, "DELEGATION_EXCEEDS_ACTOR");
  assert.deepEqual(err.details.exceeding.sort(), ["tenant.billing.manage", "tenant.data.delete"]);
  // Equal-or-lesser roles are fine for the admin.
  service.assignRole("admin1", { userId: "u1", roleCode: "tenant_admin", tenantId: T1 });
  service.assignRole("owner1", { userId: "owner2", roleCode: "tenant_owner", tenantId: T1 });
  assert.equal(service.can("owner2", "tenant.data.delete", { tenantId: T1 }), true);
});

test("delegation depth is bounded; delegatable grants need expiry and a delegatable source", () => {
  const { service, now } = seeded(); // owner depth 0, maxDelegationDepth 3
  service.assignRole("owner1", { userId: "a1", roleCode: "tenant_admin", tenantId: T1 }); // depth 1
  service.assignRole("a1", { userId: "a2", roleCode: "tenant_admin", tenantId: T1 }); // depth 2
  service.assignRole("a2", { userId: "a3", roleCode: "tenant_admin", tenantId: T1 }); // depth 3
  assert.equal(code(() => service.assignRole("a3",
    { userId: "a4", roleCode: "tenant_admin", tenantId: T1 })), "DELEGATION_LIMIT");
  // a1's grant is not delegatable, so a1 cannot pass delegation on.
  assert.equal(code(() => service.assignRole("a1", { userId: "u1", roleCode: "tenant_member",
    tenantId: T1, canDelegate: true, expiresAt: now() + 30 * DAY })), "DELEGATION_LIMIT");
  // Owner (delegatable, depth 0) can, but only with an expiry <= 90 days.
  assert.equal(code(() => service.assignRole("owner1", { userId: "u1", roleCode: "tenant_admin",
    tenantId: T1, canDelegate: true })), "DELEGATION_LIMIT");
  assert.equal(code(() => service.assignRole("owner1", { userId: "u1", roleCode: "tenant_admin",
    tenantId: T1, canDelegate: true, expiresAt: now() + 91 * DAY })), "INVALID_EXPIRY");
  const del = service.assignRole("owner1", { userId: "u1", roleCode: "tenant_admin",
    tenantId: T1, canDelegate: true, expiresAt: now() + 30 * DAY });
  assert.equal(del.canDelegate, true);
  // u1 cannot grant beyond its own expiry.
  assert.equal(code(() => service.assignRole("u1", { userId: "u2", roleCode: "tenant_member",
    tenantId: T1, expiresAt: now() + 31 * DAY })), "DELEGATION_LIMIT");
  const ok = service.assignRole("u1", { userId: "u2", roleCode: "tenant_member",
    tenantId: T1, expiresAt: now() + 10 * DAY });
  assert.equal(ok.delegationDepth, 2);
});

test("temp admin cannot mint permanent/longer admin; equal expiry ok (Wave9)", () => {
  const { service, now, advance } = seeded();
  // Temporary tenant_admin for 7 days (not delegatable-flagged).
  service.assignRole("owner1", { userId: "tempAdmin", roleCode: "tenant_admin",
    tenantId: T1, expiresAt: now() + 7 * DAY });
  // Permanent grant (no expiresAt) must NOT slip past the outlive check.
  assert.equal(code(() => service.assignRole("tempAdmin",
    { userId: "accomplice", roleCode: "tenant_admin", tenantId: T1 })), "DELEGATION_LIMIT");
  assert.equal(service.can("accomplice", "tenant.rbac.assign", { tenantId: T1 }), false);
  // Longer-than-self and permanent member grants are likewise blocked.
  assert.equal(code(() => service.assignRole("tempAdmin",
    { userId: "accomplice", roleCode: "tenant_admin", tenantId: T1,
      expiresAt: now() + 8 * DAY })), "DELEGATION_LIMIT");
  assert.equal(code(() => service.assignRole("tempAdmin",
    { userId: "accomplice", roleCode: "tenant_member", tenantId: T1 })), "DELEGATION_LIMIT");
  // A grant ending exactly when the temp admin ends is allowed, and the
  // chain cannot extend it further.
  const bounded = service.assignRole("tempAdmin",
    { userId: "helper", roleCode: "tenant_admin", tenantId: T1, expiresAt: now() + 7 * DAY });
  assert.equal(bounded.active, true);
  assert.equal(code(() => service.assignRole("helper",
    { userId: "accomplice", roleCode: "tenant_admin", tenantId: T1 })), "DELEGATION_LIMIT");
  advance(7 * DAY + 1);
  assert.equal(service.can("helper", "tenant.rbac.assign", { tenantId: T1 }), false);
  assert.equal(service.can("tempAdmin", "tenant.rbac.assign", { tenantId: T1 }), false);
  // Permanent admin (owner-granted) can still make permanent grants.
  service.assignRole("owner1", { userId: "permAdmin", roleCode: "tenant_admin", tenantId: T1 });
  const perm = service.assignRole("permAdmin",
    { userId: "accomplice", roleCode: "tenant_member", tenantId: T1 });
  assert.equal(perm.expiresAt, null);
  assert.equal(perm.active, true);
});

test("temp admin cannot expand a custom role into a permanent grant (Wave9)", () => {
  const { service, now } = seeded();
  service.createCustomRole("owner1", { tenantId: T1, code: "editor",
    name: "Editor", permissions: ["tenant.resource.read"] });
  service.assignRole("owner1", { userId: "ed1", roleCode: "editor", tenantId: T1 }); // permanent
  service.assignRole("owner1", { userId: "tempAdmin", roleCode: "tenant_admin",
    tenantId: T1, expiresAt: now() + 7 * DAY });
  assert.equal(code(() => service.updateCustomRole("tempAdmin", { tenantId: T1, code: "editor",
    permissions: ["tenant.resource.read", "tenant.resource.delete"] })), "DELEGATION_LIMIT");
  assert.equal(service.can("ed1", "tenant.resource.delete", { tenantId: T1 }), false);
  // Shrinking/renaming (de-escalation) by the temp admin still works.
  const renamed = service.updateCustomRole("tempAdmin", { tenantId: T1, code: "editor",
    name: "Editor Renamed" });
  assert.equal(renamed.name, "Editor Renamed");
});

test("expiry: expired assignment grants nothing, reason says expired", () => {
  const { service, advance, now } = seeded();
  service.assignRole("owner1", { userId: "temp", roleCode: "tenant_manager",
    tenantId: T1, expiresAt: now() + 7 * DAY });
  assert.equal(service.can("temp", "tenant.member.invite", { tenantId: T1 }), true);
  advance(7 * DAY + 1);
  assert.equal(service.can("temp", "tenant.member.invite", { tenantId: T1 }), false);
  assert.equal(service.explain("temp", "tenant.member.invite", { tenantId: T1 }).reason, "expired");
  assert.equal(code(() => service.assignRole("owner1", { userId: "x", roleCode: "tenant_viewer",
    tenantId: T1, expiresAt: now() - 1 })), "INVALID_EXPIRY");
});

test("revoke: authority, self-revoke, last-holder protection, idempotent", () => {
  const { service } = seeded();
  const member = service.assignRole("owner1", { userId: "u1", roleCode: "tenant_member", tenantId: T1 });
  assert.equal(code(() => service.revokeRole("u2", member.id, { reason: "cleanup" })), "PERMISSION_DENIED");
  assert.equal(code(() => service.revokeRole("owner1", member.id, {})), "REASON_REQUIRED");
  const revoked = service.revokeRole("owner1", member.id, { reason: "left the team" });
  assert.equal(revoked.active, false);
  assert.equal(service.can("u1", "tenant.resource.read", { tenantId: T1 }), false);
  assert.equal(service.revokeRole("owner1", member.id, { reason: "again" }).alreadyRevoked, true);
  // Last owner / last super admin cannot be revoked, even by themselves.
  const ownerAssignment = service.listAssignments({ userId: "owner1" })[0];
  assert.equal(code(() => service.revokeRole("owner1", ownerAssignment.id, { reason: "quit" })),
    "LAST_HOLDER_PROTECTED");
  const rootAssignment = service.listAssignments({ userId: "root" })[0];
  assert.equal(code(() => service.revokeRole("root", rootAssignment.id, { reason: "quit" })),
    "LAST_HOLDER_PROTECTED");
  // With a successor in place, self-revoke works.
  service.assignRole("owner1", { userId: "owner2", roleCode: "tenant_owner", tenantId: T1 });
  assert.equal(service.revokeRole("owner1", ownerAssignment.id, { reason: "handing over" }).active, false);
});

test("custom roles: subset, delegatable-only, tenant-isolated, versioned, in-use delete blocked", () => {
  const { service } = seeded();
  service.bootstrapTenantOwner(T2, "owner2", { reason: "second tenant" });
  const custom = service.createCustomRole("owner1", { tenantId: T1, code: "editor",
    name: "Editor", permissions: ["tenant.resource.read", "tenant.resource.update",
      "tenant.resource.publish"] });
  assert.equal(custom.version, 1);
  service.assignRole("owner1", { userId: "ed1", roleCode: "editor", tenantId: T1 });
  assert.equal(service.can("ed1", "tenant.resource.publish", { tenantId: T1 }), true);
  assert.equal(service.can("ed1", "tenant.resource.delete", { tenantId: T1 }), false);
  // Same code in another tenant is a different role; T1's editor means nothing in T2.
  assert.equal(service.can("ed1", "tenant.resource.publish", { tenantId: T2 }), false);
  assert.equal(code(() => service.assignRole("owner2",
    { userId: "x", roleCode: "editor", tenantId: T2 })), "ROLE_NOT_FOUND");
  // Sensitive / platform / unknown permissions are refused in custom roles.
  for (const [perm, expected] of [["tenant.rbac.assign", "PERMISSION_NOT_DELEGATABLE"],
    ["tenant.data.delete", "PERMISSION_NOT_DELEGATABLE"],
    ["platform.tenant.read", "SCOPE_MISMATCH"],
    ["tenant.nope.read", "UNKNOWN_PERMISSION"]]) {
    assert.equal(code(() => service.createCustomRole("owner1", { tenantId: T1,
      code: "bad_role", name: "Bad", permissions: [perm] })), expected, perm);
  }
  // Reserved codes and duplicates.
  assert.equal(code(() => service.createCustomRole("owner1", { tenantId: T1, code: "admin",
    name: "Admin", permissions: ["tenant.resource.read"] })), "CUSTOM_ROLE_INVALID");
  assert.equal(code(() => service.createCustomRole("owner1", { tenantId: T1, code: "editor",
    name: "Editor 2", permissions: ["tenant.resource.read"] })), "CUSTOM_ROLE_EXISTS");
  // A manager (no custom.create) cannot create; an admin cannot exceed own permissions.
  service.assignRole("owner1", { userId: "mgr", roleCode: "tenant_manager", tenantId: T1 });
  assert.equal(code(() => service.createCustomRole("mgr", { tenantId: T1, code: "helper",
    name: "Helper", permissions: ["tenant.resource.read"] })), "PERMISSION_DENIED");
  service.assignRole("owner1", { userId: "adm", roleCode: "tenant_admin", tenantId: T1 });
  assert.equal(code(() => service.createCustomRole("adm", { tenantId: T1, code: "helper",
    name: "Helper", permissions: ["tenant.data.export", "tenant.billing.manage"] })),
    "PERMISSION_NOT_DELEGATABLE"); // billing.manage is system-only before subset is even checked
  // Update expands assignees and bumps version; delete blocked while in use.
  const updated = service.updateCustomRole("owner1", { tenantId: T1, code: "editor",
    permissions: ["tenant.resource.read", "tenant.resource.update",
      "tenant.resource.publish", "tenant.resource.create"] });
  assert.equal(updated.version, 2);
  assert.equal(service.can("ed1", "tenant.resource.create", { tenantId: T1 }), true);
  assert.equal(code(() => service.deleteCustomRole("owner1", { tenantId: T1, code: "editor" })),
    "ROLE_IN_USE");
  const edAssignment = service.listAssignments({ userId: "ed1" })[0];
  service.revokeRole("owner1", edAssignment.id, { reason: "role retired" });
  assert.equal(service.deleteCustomRole("owner1", { tenantId: T1, code: "editor" }).deleted, true);
});

test("audit hooks: every mutation + denial recorded; throwing hook aborts the mutation", () => {
  const seen = [];
  const { service } = seeded({ onAudit: (e) => seen.push(e.type) });
  service.assignRole("owner1", { userId: "u1", roleCode: "tenant_member", tenantId: T1 });
  assert.equal(code(() => service.assertCan("u1", "tenant.data.delete", { tenantId: T1 })),
    "PERMISSION_DENIED");
  assert.deepEqual(seen, ["bootstrap_granted", "bootstrap_granted", "role_assigned", "permission_denied"]);
  assert.equal(service.auditLog().length, 4);

  const failing = seeded({ onAudit: (e) => { if (e.type === "role_assigned") throw new Error("sink down"); } });
  assert.equal(code(() => failing.service.assignRole("owner1",
    { userId: "u1", roleCode: "tenant_member", tenantId: T1 })), "AUDIT_HOOK_FAILED");
  assert.equal(failing.service.can("u1", "tenant.resource.read", { tenantId: T1 }), false); // not granted
  assert.equal(failing.service.listAssignments({ userId: "u1" }).length, 0);
});

test("kill-switch: module off denies everything, revoke + re-enable still work", () => {
  const { service } = seeded();
  const member = service.assignRole("owner1", { userId: "u1", roleCode: "tenant_member", tenantId: T1 });
  assert.equal(code(() => service.setKillSwitch("ops", "module", false, {})), "REASON_REQUIRED");
  service.setKillSwitch("ops", "module", false, { reason: "incident response" });
  assert.equal(service.can("owner1", "tenant.resource.read", { tenantId: T1 }), false);
  assert.equal(service.explain("owner1", "tenant.resource.read", { tenantId: T1 }).reason, "module_disabled");
  assert.deepEqual(service.effectivePermissions("owner1", { scope: "tenant", tenantId: T1 }), []);
  assert.equal(code(() => service.assignRole("owner1",
    { userId: "u2", roleCode: "tenant_viewer", tenantId: T1 })), "MODULE_DISABLED");
  // De-escalation is never gated.
  assert.equal(service.revokeRole("owner1", member.id, { reason: "incident cleanup" }).active, false);
  service.setKillSwitch("ops", "module", true, {});
  assert.equal(service.can("owner1", "tenant.resource.read", { tenantId: T1 }), true);
  assert.ok(service.auditLog().some((e) => e.type === "kill_switch_changed"));
  // Sub-flags gate only their own surface.
  service.setKillSwitch("ops", "customRoles", false, { reason: "freeze" });
  assert.equal(code(() => service.createCustomRole("owner1", { tenantId: T1, code: "editor",
    name: "Editor", permissions: ["tenant.resource.read"] })), "MODULE_DISABLED");
  assert.equal(service.can("owner1", "tenant.resource.read", { tenantId: T1 }), true);
});

test("routes: actor from session only, self-check, gated reads, host-only ops not routed", async () => {
  const { service } = seeded();
  const handle = createRbacRoutes(service);
  assert.equal((await handle({ method: "GET", path: "/rbac/matrix" })).status, 401);
  const matrix = await handle({ method: "GET", path: "/rbac/matrix", actorId: "anyone" });
  assert.equal(matrix.status, 200);
  assert.equal(matrix.body.roles.length, 9);
  // Body actorId spoofing is ignored: session actor "mallory" has no rights.
  const spoof = await handle({ method: "POST", path: "/rbac/assignments", actorId: "mallory",
    body: { actorId: "owner1", userId: "mallory", roleCode: "tenant_owner", tenantId: T1 } });
  assert.equal(spoof.status, 403);
  const granted = await handle({ method: "POST", path: "/rbac/assignments", actorId: "owner1",
    body: { userId: "u1", roleCode: "tenant_member", tenantId: T1 } });
  assert.equal(granted.status, 201);
  const check = await handle({ method: "POST", path: "/rbac/check", actorId: "u1",
    body: { permission: "tenant.resource.create", tenantId: T1, userId: "owner1" } });
  assert.equal(check.body.allowed, true);
  assert.equal(check.body.userId, "u1"); // own decision only, body userId ignored
  // Assignment listing needs rbac.read in that scope.
  assert.equal((await handle({ method: "GET", path: "/rbac/assignments",
    actorId: "u1", query: { scope: "tenant", tenantId: T1 } })).status, 403);
  assert.equal((await handle({ method: "GET", path: "/rbac/assignments",
    actorId: "owner1", query: { scope: "tenant", tenantId: T1 } })).status, 200);
  assert.equal((await handle({ method: "POST", path: "/rbac/bootstrap",
    actorId: "root", body: {} })).status, 403);
  assert.equal((await handle({ method: "POST", path: "/rbac/kill-switch",
    actorId: "root", body: {} })).status, 403);
});

test("syncTenantMembership mirrors membership: idempotent, custom kept, removal revokes all", () => {
  const { service } = seeded();
  const sync = (userId, roleCode, extra = {}) => service.syncTenantMembership({
    tenantId: T1, userId, roleCode, actorId: "owner1", reason: "membership changed", ...extra,
  });
  const first = sync("u1", "tenant_member");
  assert.equal(first.created, true);
  assert.equal(service.can("u1", "tenant.resource.create", { tenantId: T1 }), true);
  const again = sync("u1", "tenant_member");
  assert.equal(again.created, false);
  assert.equal(again.assignmentId, first.assignmentId);
  assert.deepEqual(again.revoked, []);

  // Custom grant survives a system-role change, dies with removal.
  service.createCustomRole("owner1", {
    tenantId: T1, code: "publisher", name: "Publisher",
    permissions: ["tenant.resource.publish"],
  });
  service.assignRole("owner1", { userId: "u1", roleCode: "publisher", tenantId: T1, reason: "duty" });
  sync("u1", "tenant_viewer");
  assert.equal(service.can("u1", "tenant.resource.create", { tenantId: T1 }), false);
  assert.equal(service.can("u1", "tenant.resource.publish", { tenantId: T1 }), true,
    "custom role untouched by system-role sync");
  const removed = sync("u1", null);
  assert.equal(removed.assignmentId, null);
  assert.equal(removed.revoked.length, 2, "system + custom both revoked on removal");
  assert.deepEqual(service.effectivePermissions("u1", { scope: "tenant", tenantId: T1 }), []);
  // Re-join does not resurrect the custom grant.
  sync("u1", "tenant_viewer");
  assert.equal(service.can("u1", "tenant.resource.publish", { tenantId: T1 }), false);
});

test("syncTenantMembership guards: last owner, platform role, kill-switch mirror", () => {
  const { service } = seeded();
  assert.equal(code(() => service.syncTenantMembership({
    tenantId: T1, userId: "owner1", roleCode: null, actorId: "host", reason: "remove owner",
  })), "LAST_HOLDER_PROTECTED");
  assert.equal(service.can("owner1", "tenant.rbac.assign", { tenantId: T1 }), true,
    "refused sync changed nothing");
  assert.equal(code(() => service.syncTenantMembership({
    tenantId: T1, userId: "u1", roleCode: "platform_ops", actorId: "host", reason: "wrong scope",
  })), "SCOPE_MISMATCH");
  assert.equal(code(() => service.syncTenantMembership({
    tenantId: T1, userId: "u1", roleCode: "tenant_member", actorId: "host",
  })), "REASON_REQUIRED");
  // While the module is off checks deny, but the mirror still updates
  // so re-enabling cannot revive a removed member.
  service.setKillSwitch("root", "module", false, { reason: "incident" });
  service.syncTenantMembership({
    tenantId: T1, userId: "u2", roleCode: "tenant_member", actorId: "host", reason: "joined",
  });
  assert.equal(service.can("u2", "tenant.resource.read", { tenantId: T1 }), false);
  service.syncTenantMembership({
    tenantId: T1, userId: "u2", roleCode: null, actorId: "host", reason: "removed",
  });
  service.setKillSwitch("root", "module", true, { reason: "incident over" });
  assert.equal(service.can("u2", "tenant.resource.read", { tenantId: T1 }), false);
  // force is the wiring path after the tenant module's own LAST_OWNER check.
  const forced = service.syncTenantMembership({
    tenantId: T1, userId: "owner1", roleCode: "tenant_admin",
    actorId: "host", reason: "tenant module approved", force: true,
  });
  assert.equal(forced.roleCode, "tenant_admin");
});

test("SEC-05 union: permanent admin + 1-day owner cannot mint permanent owner (Wave11)", () => {
  const { service, now, advance } = seeded();
  // The exact Wave10 probe: actor holds permanent tenant_admin (rbac.assign)
  // plus a 1-day tenant_owner. Union subset + permanent source used to pass.
  service.assignRole("owner1", { userId: "actor", roleCode: "tenant_admin", tenantId: T1 });
  service.assignRole("owner1", { userId: "actor", roleCode: "tenant_owner",
    tenantId: T1, expiresAt: now() + DAY });
  assert.equal(code(() => service.assignRole("actor",
    { userId: "accomplice", roleCode: "tenant_owner", tenantId: T1 })), "DELEGATION_LIMIT");
  assert.equal(service.can("accomplice", "tenant.billing.manage", { tenantId: T1 }), false);
  // Longer than the owner assignment is likewise blocked...
  assert.equal(code(() => service.assignRole("actor",
    { userId: "accomplice", roleCode: "tenant_owner", tenantId: T1,
      expiresAt: now() + 2 * DAY })), "DELEGATION_LIMIT");
  // ...but an owner grant bounded by the owner assignment itself works,
  // and dies with it.
  const bounded = service.assignRole("actor",
    { userId: "helper", roleCode: "tenant_owner", tenantId: T1, expiresAt: now() + DAY });
  assert.equal(bounded.active, true);
  advance(DAY + 1);
  assert.equal(service.can("helper", "tenant.billing.manage", { tenantId: T1 }), false);
  // Permanent admin alone still mints permanent admin/member (no regression).
  const perm = service.assignRole("actor",
    { userId: "accomplice", roleCode: "tenant_admin", tenantId: T1 });
  assert.equal(perm.expiresAt, null);
});

test("SEC-05 revoke: admin cannot revoke owner; temp owner cannot revoke permanent (Wave11)", () => {
  const { service, now } = seeded();
  service.assignRole("owner1", { userId: "owner2", roleCode: "tenant_owner", tenantId: T1 });
  service.assignRole("owner1", { userId: "admin1", roleCode: "tenant_admin", tenantId: T1 });
  const owner2Assignment = service.listAssignments({ userId: "owner2", activeOnly: true })[0];
  // Wave10 probe: rbac.revoke holder revoking the real owner.
  assert.equal(code(() => service.revokeRole("admin1", owner2Assignment.id,
    { reason: "takeover" })), "PERMISSION_DENIED");
  assert.equal(service.can("owner2", "tenant.billing.manage", { tenantId: T1 }), true);
  // Admin CAN revoke equal/lower rank (admin, member).
  service.assignRole("owner1", { userId: "admin2", roleCode: "tenant_admin", tenantId: T1 });
  const admin2Assignment = service.listAssignments({ userId: "admin2", activeOnly: true })[0];
  assert.equal(service.revokeRole("admin1", admin2Assignment.id,
    { reason: "cleanup" }).active, false);
  // Unauthorized actor cannot probe an already-revoked assignment either.
  assert.equal(code(() => service.revokeRole("nobody", admin2Assignment.id,
    { reason: "probe" })), "PERMISSION_DENIED");
  // A 1-day owner cannot permanently revoke a permanent owner...
  service.assignRole("owner1", { userId: "tempOwner", roleCode: "tenant_owner",
    tenantId: T1, expiresAt: now() + DAY });
  assert.equal(code(() => service.revokeRole("tempOwner", owner2Assignment.id,
    { reason: "takeover" })), "PERMISSION_DENIED");
  // ...but can revoke an assignment expiring within their own tenure,
  // and a permanent owner can revoke a permanent owner (successor exists).
  service.assignRole("owner1", { userId: "tempMember", roleCode: "tenant_member",
    tenantId: T1, expiresAt: now() + DAY });
  const tempMemberAssignment =
    service.listAssignments({ userId: "tempMember", activeOnly: true })[0];
  assert.equal(service.revokeRole("tempOwner", tempMemberAssignment.id,
    { reason: "cleanup" }).active, false);
  assert.equal(service.revokeRole("owner1", owner2Assignment.id,
    { reason: "handover" }).active, false);
});

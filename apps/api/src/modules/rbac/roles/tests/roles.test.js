import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RbacService } from "../../service.js";
import { RoleLifecycle } from "../lifecycle.js";
import { assertCustomRoleName, normalizeRoleName } from "../names.js";
import { resolveLanding, myRoles } from "../landing.js";

const DAY = 864e5;
function setup({ members = null, ...lifecycleOpts } = {}) {
  let now = Date.now();
  const service = new RbacService({ now: () => now });
  service.bootstrapTenantOwner("t1", "owner", { reason: "setup owner" });
  const memberSet = members ?? new Set(["owner", "admin1", "member1", "helper1"]);
  const life = new RoleLifecycle({
    service,
    isTenantMember: async (tenantId, userId) =>
      tenantId === "t1" && memberSet.has(userId),
    ...lifecycleOpts,
  });
  return { service, life, advance: (ms) => { now += ms; }, now: () => now };
}
const rejects = (promise, code) =>
  assert.rejects(promise, (e) => e.code === code, `expected ${code}`);

// ---------- names ----------
test("names: impersonation, bidi, duplicate-shape names refused; honest names pass", () => {
  for (const bad of ["Tenant Owner", "tenant owner (real)", "Admin — support",
    "owner", "মালিক", "প্রশাসক দল", "tenant_owner", "Ops\u202Erenwo",
    "Zero\u200bWidth", "Ｔｅｎａｎｔ Ｏｗｎｅｒ", "!!!", "x"]) {
    assert.throws(() => assertCustomRoleName(bad),
      (e) => ["ROLE_NAME_RESERVED", "CUSTOM_ROLE_INVALID"].includes(e.code), bad);
  }
  assert.equal(assertCustomRoleName("  Exam   Ops "), "Exam Ops");
  assert.equal(assertCustomRoleName("পরীক্ষা দল"), "পরীক্ষা দল");
  assert.equal(normalizeRoleName("  Exam   OPS "), "exam ops");
});

// ---------- create guards ----------
test("create: temporary admin cannot create a permanent custom role", async () => {
  const { service, life, now } = setup();
  service.assignRole("owner", { userId: "tempadmin", roleCode: "tenant_admin",
    tenantId: "t1", expiresAt: now() + DAY, reason: "temporary cover" });
  await rejects(life.createCustomRole("tempadmin", { tenantId: "t1",
    code: "exam_ops", name: "Exam Ops", permissions: ["tenant.exam.manage"] }),
    "DELEGATION_LIMIT");
  assert.equal(service.listCustomRoles("t1").length, 0);
});

test("create: union of two assignments cannot create; one permanent covering assignment can", async () => {
  const { service, life } = setup();
  service.createCustomRole("owner", { tenantId: "t1", code: "part_a",
    name: "Part A", permissions: ["tenant.rbac.custom.create", "tenant.resource.read"] });
  service.createCustomRole("owner", { tenantId: "t1", code: "part_b",
    name: "Part B", permissions: ["tenant.resource.publish"] });
  service.assignRole("owner", { userId: "split1", roleCode: "part_a",
    tenantId: "t1", reason: "split grant a" });
  service.assignRole("owner", { userId: "split1", roleCode: "part_b",
    tenantId: "t1", reason: "split grant b" });
  await rejects(life.createCustomRole("split1", { tenantId: "t1",
    code: "union_role", name: "Union Role",
    permissions: ["tenant.resource.read", "tenant.resource.publish"] }),
    "DELEGATION_LIMIT");
  const role = await life.createCustomRole("owner", { tenantId: "t1",
    code: "exam_ops", name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  assert.equal(role.version, 1);
});

test("create: duplicate display name in tenant refused, same name in another tenant fine", async () => {
  const { service, life } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  await rejects(life.createCustomRole("owner", { tenantId: "t1",
    code: "exam_team", name: "exam   ops", permissions: ["tenant.exam.read"] }),
    "ROLE_NAME_EXISTS");
  service.bootstrapTenantOwner("t2", "owner2", { reason: "setup owner two" });
  const other = await life.createCustomRole("owner2", { tenantId: "t2",
    code: "exam_ops", name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  assert.equal(other.tenantId, "t2");
});

test("create: unauthorized actor learns nothing about existing names", async () => {
  const { life } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  await rejects(life.createCustomRole("member1", { tenantId: "t1",
    code: "exam_team", name: "Exam Ops", permissions: ["tenant.exam.read"] }),
    "PERMISSION_DENIED");
});

// ---------- update / delete rank + version ----------
async function weakHelper() {
  const ctx = setup();
  const { service, life } = ctx;
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage", "tenant.fees.collect"] });
  service.createCustomRole("owner", { tenantId: "t1", code: "helper",
    name: "Helper", permissions: ["tenant.rbac.custom.update",
      "tenant.rbac.custom.delete", "tenant.profile.read"] });
  service.assignRole("owner", { userId: "helper1", roleCode: "helper",
    tenantId: "t1", reason: "helper grant" });
  return ctx;
}

test("update: weak editor cannot shrink or rename a powerful role", async () => {
  const { service, life } = await weakHelper();
  await rejects(life.updateCustomRole("helper1", { tenantId: "t1",
    code: "exam_ops", permissions: ["tenant.profile.read"], expectedVersion: 1 }),
    "DELEGATION_LIMIT");
  await rejects(life.renameCustomRole("helper1", { tenantId: "t1",
    code: "exam_ops", name: "Renamed Ops", expectedVersion: 1 }),
    "DELEGATION_LIMIT");
  assert.deepEqual(service.getCustomRole("t1", "exam_ops").permissions,
    ["tenant.exam.manage", "tenant.fees.collect"]);
});

test("delete: weak deleter cannot delete a powerful unused role; owner can", async () => {
  const { life } = await weakHelper();
  await rejects(life.deleteCustomRole("helper1", { tenantId: "t1", code: "exam_ops" }),
    "DELEGATION_LIMIT");
  const gone = await life.deleteCustomRole("owner", { tenantId: "t1", code: "exam_ops" });
  assert.equal(gone.deleted, true);
});

test("delete: in-use role refused with counted active assignments", async () => {
  const { service, life } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  service.assignRole("owner", { userId: "member1", roleCode: "exam_ops",
    tenantId: "t1", reason: "exam duty" });
  await assert.rejects(
    life.deleteCustomRole("owner", { tenantId: "t1", code: "exam_ops" }),
    (e) => e.code === "ROLE_IN_USE" && e.details.activeAssignments === 1);
});

test("update: expectedVersion required, stale editor refused, no-op changes nothing", async () => {
  const { service, life } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  await rejects(life.updateCustomRole("owner", { tenantId: "t1",
    code: "exam_ops", name: "Exam Team" }), "VERSION_REQUIRED");
  const renamed = await life.renameCustomRole("owner", { tenantId: "t1",
    code: "exam_ops", name: "Exam Team", expectedVersion: 1 });
  assert.equal(renamed.version, 2);
  await assert.rejects(life.renameCustomRole("owner", { tenantId: "t1",
    code: "exam_ops", name: "Stale Name", expectedVersion: 1 }),
    (e) => e.code === "VERSION_CONFLICT" && e.details.currentVersion === 2);
  const auditBefore = service.auditLog().length;
  const noop = await life.updateCustomRole("owner", { tenantId: "t1",
    code: "exam_ops", name: "Exam Team",
    permissions: ["tenant.exam.manage"], expectedVersion: 2 });
  assert.equal(noop.unchanged, true);
  assert.equal(noop.version, 2);
  assert.equal(service.auditLog().length, auditBefore);
});

test("update: rename to a reserved or duplicate name refused", async () => {
  const { life } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  await life.createCustomRole("owner", { tenantId: "t1", code: "fees_ops",
    name: "Fees Ops", permissions: ["tenant.fees.collect"] });
  await rejects(life.renameCustomRole("owner", { tenantId: "t1",
    code: "exam_ops", name: "Tenant Owner", expectedVersion: 1 }),
    "ROLE_NAME_RESERVED");
  await rejects(life.renameCustomRole("owner", { tenantId: "t1",
    code: "exam_ops", name: "Fees Ops", expectedVersion: 1 }),
    "ROLE_NAME_EXISTS");
});

// ---------- assignment membership oracle ----------
test("assign: non-member refused, member allowed, no oracle fail-closed", async () => {
  const { service, life } = setup();
  await rejects(life.assignRole("owner", { userId: "ghost1",
    roleCode: "tenant_member", tenantId: "t1", reason: "joining team" }),
    "TARGET_NOT_TENANT_MEMBER");
  const ok = await life.assignRole("owner", { userId: "member1",
    roleCode: "tenant_member", tenantId: "t1", reason: "joining team" });
  assert.equal(ok.active, true);
  const noOracle = new RoleLifecycle({ service });
  await rejects(noOracle.assignRole("owner", { userId: "admin1",
    roleCode: "tenant_admin", tenantId: "t1", reason: "promote admin" }),
    "MEMBERSHIP_ORACLE_REQUIRED");
});

test("assign: oracle failure assigns nothing; unauthorized actor cannot probe membership", async () => {
  const { service } = setup();
  let probed = 0;
  const life = new RoleLifecycle({ service,
    isTenantMember: async () => { probed += 1; throw new Error("db down"); } });
  await rejects(life.assignRole("member1", { userId: "ghost1",
    roleCode: "tenant_member", tenantId: "t1", reason: "probe attempt" }),
    "PERMISSION_DENIED");
  assert.equal(probed, 0);
  await rejects(life.assignRole("owner", { userId: "member1",
    roleCode: "tenant_member", tenantId: "t1", reason: "joining team" }),
    "MEMBERSHIP_CHECK_FAILED");
  assert.equal(service.listAssignments({ userId: "member1" }).length, 0);
});

test("assign: platform role checks account existence when oracle supplied", async () => {
  const { service } = setup();
  service.bootstrapPlatformSuperAdmin("root1", { reason: "setup root" });
  const life = new RoleLifecycle({ service,
    accountExists: async (id) => id === "ops1" });
  await rejects(life.assignRole("root1", { userId: "ghost9",
    roleCode: "platform_ops", reason: "ops duty" }), "ACCOUNT_NOT_FOUND");
  const ok = await life.assignRole("root1", { userId: "ops1",
    roleCode: "platform_ops", reason: "ops duty" });
  assert.equal(ok.scope, "platform");
});

// ---------- last admin ----------
test("revoke: last assign-capable admin protected after owner grant lapses", async () => {
  let now = Date.now();
  const service = new RbacService({ now: () => now });
  service.bootstrapTenantOwner("t1", "owner", { reason: "setup owner" });
  const life = new RoleLifecycle({ service,
    isTenantMember: async () => true });
  const admin = await life.assignRole("owner", { userId: "admin1",
    roleCode: "tenant_admin", tenantId: "t1", reason: "admin duty" });
  // Second owner with a short grant, then the first owner steps down
  // (allowed: another active owner exists), then the short grant lapses.
  await life.assignRole("owner", { userId: "owner2", roleCode: "tenant_owner",
    tenantId: "t1", expiresAt: now + DAY, reason: "handover cover" });
  const ownerAssignment = service.listAssignments({ userId: "owner" })[0];
  await life.revokeRole("owner", ownerAssignment.id, { reason: "handover done" });
  now += 2 * DAY; // owner2 grant expired; admin1 is sole assign holder
  await rejects(life.revokeRole("admin1", admin.id, { reason: "stepping down" }),
    "LAST_ADMIN_PROTECTED");
  assert.equal(service.can("admin1", "tenant.rbac.assign", { tenantId: "t1" }), true);
});

test("revoke: unauthorized caller gets denial, never the last-admin answer", async () => {
  let now = Date.now();
  const service = new RbacService({ now: () => now });
  service.bootstrapTenantOwner("t1", "owner", { reason: "setup owner" });
  const life = new RoleLifecycle({ service, isTenantMember: async () => true });
  const admin = await life.assignRole("owner", { userId: "admin1",
    roleCode: "tenant_admin", tenantId: "t1", reason: "admin duty" });
  await life.assignRole("owner", { userId: "owner2", roleCode: "tenant_owner",
    tenantId: "t1", expiresAt: now + DAY, reason: "handover cover" });
  const ownerAssignment = service.listAssignments({ userId: "owner" })[0];
  await life.revokeRole("owner", ownerAssignment.id, { reason: "handover done" });
  now += 2 * DAY; // admin1 is now the sole assign-holder
  await rejects(life.revokeRole("outsider1", admin.id, { reason: "probe attempt" }),
    "PERMISSION_DENIED");
  await rejects(life.revokeRole("admin1", admin.id, { reason: "stepping down" }),
    "LAST_ADMIN_PROTECTED");
});

test("revoke: admin can be revoked while owner remains; idempotent second revoke", async () => {
  const { life } = setup();
  const admin = await life.assignRole("owner", { userId: "admin1",
    roleCode: "tenant_admin", tenantId: "t1", reason: "admin duty" });
  const first = await life.revokeRole("owner", admin.id, { reason: "duty ended" });
  assert.equal(first.alreadyRevoked, false);
  const second = await life.revokeRole("owner", admin.id, { reason: "duty ended" });
  assert.equal(second.alreadyRevoked, true);
});

// ---------- hook + audit ----------
test("hook: onRoleChange fires after mutation; failure is honest, not a rollback", async () => {
  const events = [];
  const { service, life } = setup({ onRoleChange: async (e) => events.push(e.type) });
  await life.assignRole("owner", { userId: "member1", roleCode: "tenant_member",
    tenantId: "t1", reason: "joining team" });
  assert.deepEqual(events, ["role_assigned"]);

  const broken = new RoleLifecycle({ service,
    isTenantMember: async () => true,
    onRoleChange: async () => { throw new Error("session store down"); } });
  await assert.rejects(broken.assignRole("owner", { userId: "admin1",
    roleCode: "tenant_admin", tenantId: "t1", reason: "admin duty" }),
    (e) => e.code === "ROLE_CHANGE_HOOK_FAILED" &&
      e.details.mutationApplied === true);
  // The grant really applied — reported as such, never hidden.
  assert.equal(service.can("admin1", "tenant.rbac.assign", { tenantId: "t1" }), true);
});

// ---------- landing ----------
test("landing: every system role reaches its own screen; labels bilingual", () => {
  const service = new RbacService();
  service.bootstrapPlatformSuperAdmin("root1", { reason: "setup root" });
  const expect = {
    platform_super_admin: "platform-admin", platform_ops: "platform-ops",
    platform_support: "platform-support", platform_auditor: "platform-audit",
  };
  for (const [role, dest] of Object.entries(expect)) {
    const user = `u_${role}`;
    if (role !== "platform_super_admin") {
      service.assignRole("root1", { userId: user, roleCode: role, reason: "duty" });
    }
    const landing = resolveLanding(service, role === "platform_super_admin" ? "root1" : user);
    assert.equal(landing.destination, dest, role);
    assert.ok(landing.role.labels.bn.length > 0 && landing.role.labels.en.length > 0);
  }
  service.bootstrapTenantOwner("t1", "owner", { reason: "setup owner" });
  const tenantExpect = {
    tenant_owner: ["owner", "tenant-admin"], tenant_admin: ["a1", "tenant-admin"],
    tenant_manager: ["m1", "tenant-manage"], tenant_member: ["u1", "tenant-home"],
    tenant_viewer: ["v1", "tenant-view"],
  };
  for (const [role, [user, dest]] of Object.entries(tenantExpect)) {
    if (role !== "tenant_owner") {
      service.assignRole("owner", { userId: user, roleCode: role,
        tenantId: "t1", reason: "duty" });
    }
    assert.equal(resolveLanding(service, user, { tenantId: "t1" }).destination, dest, role);
  }
});

test("landing: multi-role picks highest rank, choices listed; custom between manager and member", async () => {
  const { service, life } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  service.assignRole("owner", { userId: "member1", roleCode: "tenant_member",
    tenantId: "t1", reason: "member duty" });
  service.assignRole("owner", { userId: "member1", roleCode: "exam_ops",
    tenantId: "t1", reason: "exam duty" });
  const landing = life.resolveLanding("member1", { tenantId: "t1" });
  assert.equal(landing.role.roleCode, "exam_ops");
  assert.equal(landing.destination, "tenant-home");
  assert.deepEqual(landing.choices.map((c) => c.roleCode), ["tenant_member"]);
  service.assignRole("owner", { userId: "member1", roleCode: "tenant_manager",
    tenantId: "t1", reason: "manager duty" });
  assert.equal(life.resolveLanding("member1", { tenantId: "t1" }).role.roleCode,
    "tenant_manager");
});

test("landing: multiple tenants -> picker; none -> honest onboarding; expired never counts", () => {
  let now = Date.now();
  const service = new RbacService({ now: () => now });
  service.bootstrapTenantOwner("t1", "owner", { reason: "setup owner" });
  service.bootstrapTenantOwner("t2", "owner2", { reason: "setup owner two" });
  service.assignRole("owner", { userId: "multi1", roleCode: "tenant_member",
    tenantId: "t1", reason: "member duty" });
  service.assignRole("owner2", { userId: "multi1", roleCode: "tenant_admin",
    tenantId: "t2", reason: "admin duty" });
  const picker = resolveLanding(service, "multi1");
  assert.equal(picker.destination, "choose-workspace");
  assert.deepEqual(picker.choices.map((c) => c.tenantId), ["t2", "t1"]);
  assert.equal(resolveLanding(service, "nobody1").destination, "onboarding");
  assert.equal(resolveLanding(service, "multi1", { tenantId: "t9" }).reason,
    "no_active_role_in_tenant");
  service.assignRole("owner", { userId: "temp1", roleCode: "tenant_member",
    tenantId: "t1", expiresAt: now + DAY, reason: "temp duty" });
  now += 2 * DAY;
  assert.equal(resolveLanding(service, "temp1").reason, "no_active_role");
  assert.equal(myRoles(service, "temp1").tenants.length, 0);
});

test("landing: revoked role loses its screen immediately", async () => {
  const { service, life } = setup();
  const a = await life.assignRole("owner", { userId: "admin1",
    roleCode: "tenant_admin", tenantId: "t1", reason: "admin duty" });
  assert.equal(life.resolveLanding("admin1").destination, "tenant-admin");
  await life.revokeRole("owner", a.id, { reason: "duty ended" });
  assert.equal(life.resolveLanding("admin1").destination, "onboarding");
  assert.equal(service.can("admin1", "tenant.rbac.assign", { tenantId: "t1" }), false);
});

// ---------- migration 0005 shape ----------
test("migration 0005: guards present, down drops them, reserved lists match catalog", () => {
  const up = readFileSync(new URL("../../migrations/0005_roles.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../../migrations/0005_roles.down.sql", import.meta.url), "utf8");
  for (const needle of ["rbac_guard_custom_role_identity",
    "rbac_guard_custom_role_permissions", "rbac_guard_custom_role_version",
    "rbac_guard_last_holder_revoke", "pg_advisory_xact_lock",
    "tenant.rbac.assign", "tenant.data.delete", "app.rbac_force_last_holder"]) {
    assert.ok(up.includes(needle), needle);
  }
  for (const fn of ["rbac_guard_custom_role_identity",
    "rbac_guard_custom_role_permissions", "rbac_guard_custom_role_version",
    "rbac_guard_last_holder_revoke"]) {
    assert.ok(down.includes(`DROP FUNCTION IF EXISTS ${fn}`), fn);
  }
  // Non-delegatable list in SQL == catalog's tenant non-delegatable set.
  return import("../../catalog.js").then(({ PERMISSIONS }) => {
    const expected = PERMISSIONS
      .filter((p) => p.scope === "tenant" && !p.delegatable)
      .map((p) => p.code);
    assert.equal(expected.length, 8);
    for (const code of expected) assert.ok(up.includes(`'${code}'`), code);
  });
});

test("names: suffix impersonation and confusable scripts refused", () => {
  for (const bad of ["Exam Owner", "Head Admin", "The Owner", "Co-Owner",
    "Chief Administrator", "Аdmin", "Ádmin", "Owner's Team"]) {
    assert.throws(() => assertCustomRoleName(bad),
      (e) => e.code === "ROLE_NAME_RESERVED", bad);
  }
  assert.equal(assertCustomRoleName("Exam Manager"), "Exam Manager");
});

test("create/update: malformed or unknown permissions get their own error, not delegation", async () => {
  const { life } = setup();
  await rejects(life.createCustomRole("owner", { tenantId: "t1", code: "bad_ops",
    name: "Bad Ops", permissions: "tenant.exam.manage" }), "CUSTOM_ROLE_INVALID");
  await rejects(life.createCustomRole("owner", { tenantId: "t1", code: "bad_ops",
    name: "Bad Ops", permissions: ["tenant.nope.nope"] }), "UNKNOWN_PERMISSION");
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  await rejects(life.updateCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    permissions: [42], expectedVersion: 1 }), "UNKNOWN_PERMISSION");
});

test("assign: unknown role code does not probe membership; platform needs account oracle", async () => {
  const { service } = setup();
  let probed = 0;
  const life = new RoleLifecycle({ service,
    isTenantMember: async () => { probed += 1; return true; } });
  await rejects(life.assignRole("owner", { userId: "member1",
    roleCode: "no_such_role", tenantId: "t1", reason: "probe attempt" }),
    "ROLE_NOT_FOUND");
  assert.equal(probed, 0);
  await rejects(life.assignRole("member1", { userId: "member1",
    roleCode: "no_such_role", tenantId: "t1", reason: "probe attempt" }),
    "PERMISSION_DENIED");
  service.bootstrapPlatformSuperAdmin("root1", { reason: "setup root" });
  await rejects(life.assignRole("root1", { userId: "ops1",
    roleCode: "platform_ops", reason: "ops duty" }), "ACCOUNT_ORACLE_REQUIRED");
});

test("update: outsider cannot probe custom role existence", async () => {
  const { life } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  await rejects(life.updateCustomRole("member1", { tenantId: "t1",
    code: "exam_ops", name: "New Name", expectedVersion: 1 }), "PERMISSION_DENIED");
  await rejects(life.updateCustomRole("member1", { tenantId: "t1",
    code: "ghost_ops", name: "New Name", expectedVersion: 1 }), "PERMISSION_DENIED");
});

test("names: invisible separators inside authority words and mixed scripts refused", () => {
  for (const bad of ["Ow\u00adner", "Own\u2060er", "Ow\u200bner",
    "Аdmin", "Βdmin", "Exam Аdmin"]) {
    assert.throws(() => assertCustomRoleName(bad),
      (e) => ["ROLE_NAME_RESERVED", "CUSTOM_ROLE_INVALID"].includes(e.code), bad);
  }
  assert.equal(assertCustomRoleName("পরীক্ষা Ops"), "পরীক্ষা Ops");
});

test("names: system labels, plurals, transliterations, compounds refused", () => {
  for (const bad of ["Manager", "Member", "Viewer", "Support.", "Official.",
    "Admins", "Owners Team", "অ্যাডমিন দল", "ওনার টিম", "মালিকগণ",
    "TenantOwner", "0wner", "Adm1n", "A d m i n", "Exam Official",
    "Ow\u{e006e}ner", "օwner"]) {
    assert.throws(() => assertCustomRoleName(bad),
      (e) => ["ROLE_NAME_RESERVED", "CUSTOM_ROLE_INVALID"].includes(e.code), bad);
  }
});

test("delete: temporary admin cannot delete a permanent custom role", async () => {
  const { service, life, now } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] });
  service.assignRole("owner", { userId: "tempadmin", roleCode: "tenant_admin",
    tenantId: "t1", expiresAt: now() + DAY, reason: "temporary cover" });
  await rejects(life.deleteCustomRole("tempadmin", { tenantId: "t1", code: "exam_ops" }),
    "DELEGATION_LIMIT");
});

test("update/delete: weak editor cannot probe existence, version or permission set", async () => {
  const { life } = await weakHelper();
  await rejects(life.updateCustomRole("helper1", { tenantId: "t1",
    code: "exam_ops", permissions: ["tenant.exam.manage", "tenant.fees.collect"],
    expectedVersion: 99 }), "DELEGATION_LIMIT");
  await rejects(life.updateCustomRole("helper1", { tenantId: "t1",
    code: "ghost_ops", name: "Ghost Ops", expectedVersion: 1 }), "PERMISSION_DENIED");
  await rejects(life.deleteCustomRole("helper1", { tenantId: "t1", code: "ghost_ops" }),
    "PERMISSION_DENIED");
});

test("revoke: permanent holder needs a permanent successor, temporary is not enough", async () => {
  const { service, life, now, advance } = setup({
    members: new Set(["owner", "admin1", "tempadmin", "owner2"]) });
  const admin = await life.assignRole("owner", { userId: "admin1",
    roleCode: "tenant_admin", tenantId: "t1", reason: "admin duty" });
  await life.assignRole("owner", { userId: "owner2", roleCode: "tenant_owner",
    tenantId: "t1", expiresAt: now() + DAY, reason: "handover cover" });
  const ownerAssignment = service.listAssignments({ userId: "owner" })[0];
  await life.revokeRole("owner", ownerAssignment.id, { reason: "handover done" });
  advance(2 * DAY); // temporary owner lapsed
  await life.assignRole("admin1", { userId: "tempadmin", roleCode: "tenant_admin",
    tenantId: "t1", expiresAt: now() + DAY, reason: "temporary cover" });
  // admin1 is the last permanent assign-holder; tempadmin lapses soon.
  await rejects(life.revokeRole("admin1", admin.id, { reason: "stepping down" }),
    "LAST_ADMIN_PROTECTED");
  assert.equal(service.can("admin1", "tenant.rbac.assign", { tenantId: "t1" }), true);
});

test("assign: membership removed during oracle call undoes the grant", async () => {
  const { service } = setup();
  let calls = 0;
  const life = new RoleLifecycle({ service,
    isTenantMember: async () => { calls += 1; return calls === 1; } });
  await rejects(life.assignRole("owner", { userId: "member1",
    roleCode: "tenant_member", tenantId: "t1", reason: "joining team" }),
    "TARGET_NOT_TENANT_MEMBER");
  assert.equal(service.can("member1", "tenant.profile.read", { tenantId: "t1" }), false);
});

test("landing: module kill-switch off gives honest unavailable state", () => {
  const { service, life } = setup();
  service.setKillSwitch("owner", "module", false, { reason: "maintenance" });
  const landing = life.resolveLanding("owner");
  assert.equal(landing.destination, "service-unavailable");
  assert.equal(landing.reason, "module_disabled");
});

// ---------- routes go through the lifecycle (steps 26-30 live path) ----------
test("routes: custom-role mutations are lifecycle-guarded, not service-direct", async () => {
  const { createRbacRoutes } = await import("../../routes.js");
  const { service, now } = setup();
  service.assignRole("owner", { userId: "tempadmin", roleCode: "tenant_admin",
    tenantId: "t1", expiresAt: now() + DAY, reason: "temporary cover" });
  const handle = createRbacRoutes(service);
  const post = (actorId, body) => handle({ method: "POST",
    path: "/rbac/custom-roles", actorId, body });
  // Temporary admin cannot mint a permanent role over HTTP.
  assert.equal((await post("tempadmin", { tenantId: "t1", code: "exam_ops",
    name: "Exam Ops", permissions: ["tenant.exam.manage"] })).status, 403);
  // Impersonation and duplicate display names refused over HTTP.
  assert.equal((await post("owner", { tenantId: "t1", code: "fake_owner",
    name: "Tenant Owner", permissions: ["tenant.exam.read"] })).status, 409);
  assert.equal((await post("owner", { tenantId: "t1", code: "publisher",
    name: "Publisher", permissions: ["tenant.resource.publish"] })).status, 201);
  assert.equal((await post("owner", { tenantId: "t1", code: "publisher_b",
    name: "publisher", permissions: ["tenant.resource.read"] })).status, 409);
  // Weak editor cannot shrink (PATCH without expectedVersion, then with)
  // or delete the powerful role over HTTP.
  service.createCustomRole("owner", { tenantId: "t1", code: "helper",
    name: "Helper", permissions: ["tenant.rbac.custom.update",
      "tenant.rbac.custom.delete", "tenant.profile.read"] });
  service.assignRole("owner", { userId: "helper1", roleCode: "helper",
    tenantId: "t1", reason: "helper grant" });
  assert.equal((await handle({ method: "PATCH", path: "/rbac/custom-roles/publisher",
    actorId: "helper1", query: { tenantId: "t1" },
    body: { permissions: ["tenant.profile.read"] } })).status, 400);
  assert.equal((await handle({ method: "PATCH", path: "/rbac/custom-roles/publisher",
    actorId: "helper1", query: { tenantId: "t1" },
    body: { permissions: ["tenant.profile.read"], expectedVersion: 1 } })).status, 403);
  assert.equal((await handle({ method: "DELETE", path: "/rbac/custom-roles/publisher",
    actorId: "helper1", query: { tenantId: "t1" }, body: {} })).status, 403);
  assert.deepEqual(service.getCustomRole("t1", "publisher").permissions,
    ["tenant.resource.publish"]);
});

test("routes: oracle-guarded assignment refuses non-members; me/roles+landing are self-only", async () => {
  const { createRbacRoutes } = await import("../../routes.js");
  const { service, life } = setup();
  await life.createCustomRole("owner", { tenantId: "t1", code: "publisher",
    name: "Publisher", permissions: ["tenant.resource.publish"] });
  const handle = createRbacRoutes(service, {
    isTenantMember: async (tenantId, userId) =>
      tenantId === "t1" && ["owner", "member1"].includes(userId),
    accountExists: async () => true,
  });
  const toOutsider = await handle({ method: "POST", path: "/rbac/assignments",
    actorId: "owner", body: { userId: "outsider9", roleCode: "publisher",
      tenantId: "t1", reason: "help out" } });
  assert.equal(toOutsider.status, 422);
  assert.equal(toOutsider.body.error, "TARGET_NOT_TENANT_MEMBER");
  const granted = await handle({ method: "POST", path: "/rbac/assignments",
    actorId: "owner", body: { userId: "member1", roleCode: "publisher",
      tenantId: "t1", reason: "publishing duty" } });
  assert.equal(granted.status, 201);
  // Own roles/landing only: a body/query userId cannot widen the answer.
  const mine = await handle({ method: "GET", path: "/rbac/me/roles",
    actorId: "member1", query: { userId: "owner" } });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.userId, "member1");
  assert.deepEqual(mine.body.roles.tenants[0].roles.map((r) => r.roleCode), ["publisher"]);
  const landing = await handle({ method: "GET", path: "/rbac/me/landing",
    actorId: "owner", query: { tenantId: "t1", userId: "member1" } });
  assert.equal(landing.body.userId, "owner");
  assert.equal(landing.body.landing.destination, "tenant-admin");
  // Revoke over HTTP ends the grant at once.
  const revoked = await handle({ method: "DELETE",
    path: `/rbac/assignments/${granted.body.id}`, actorId: "owner",
    body: { reason: "duty over" } });
  assert.equal(revoked.status, 200);
  assert.equal(service.can("member1", "tenant.resource.publish",
    { tenantId: "t1" }), false);
});

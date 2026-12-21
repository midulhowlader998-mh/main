import { test } from "node:test";
import assert from "node:assert/strict";
import { RbacService } from "../../service.js";
import { PERMISSIONS, ROLE_DEFINITIONS } from "../../catalog.js";
import { buildMatrix, cellState, diffMatrices } from "../matrix.js";
import { permissionLabelBn, SEGMENT_LABELS_BN } from "../labels.js";
import { PermissionMatrixService } from "../service.js";

const T1 = "tenant-1";
const T2 = "tenant-2";
const DAY = 24 * 60 * 60 * 1000;

function seeded(over = {}) {
  let nowMs = 1_800_000_000_000;
  const rbac = new RbacService({ now: () => nowMs, ...over });
  rbac.bootstrapPlatformSuperAdmin("root", { reason: "initial platform setup" });
  rbac.bootstrapTenantOwner(T1, "owner1", { reason: "tenant created" });
  rbac.bootstrapTenantOwner(T2, "owner2", { reason: "tenant created" });
  const audit = [];
  const matrix = new PermissionMatrixService({
    rbac, now: () => nowMs, onAudit: (e) => audit.push(e),
  });
  return { rbac, matrix, audit, advance: (ms) => { nowMs += ms; }, now: () => nowMs };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

function makeCustom(rbac, { tenantId = T1, code: roleCode = "editor",
  permissions = ["tenant.resource.read", "tenant.member.read"] } = {}) {
  const owner = tenantId === T1 ? "owner1" : "owner2";
  return rbac.createCustomRole(owner,
    { tenantId, code: roleCode, name: "Editor", permissions });
}

test("grid truth: counts, cells match catalog exactly, default-deny", () => {
  const { matrix } = seeded();
  const platform = matrix.view("root", { scope: "platform" });
  assert.equal(platform.counts.permissions, 27);
  assert.equal(platform.counts.roles, 4);
  assert.equal(platform.counts.grants, 27 + 14 + 5 + 8);
  const tenant = matrix.view("owner1", { scope: "tenant", tenantId: T1 });
  assert.equal(tenant.counts.permissions, 46);
  assert.equal(tenant.counts.roles, 5);
  assert.equal(tenant.counts.grants, 46 + 44 + 28 + 18 + 11);
  // Every cell equals the catalog set membership — no more, no less.
  for (const def of ROLE_DEFINITIONS) {
    const grid = def.scope === "platform" ? platform : tenant;
    for (const perm of PERMISSIONS.filter((p) => p.scope === def.scope)) {
      assert.equal(cellState(grid, def.code, perm.code),
        def.permissions.includes(perm.code), `${def.code} x ${perm.code}`);
    }
  }
  assert.equal(cellState(tenant, "tenant_viewer", "tenant.data.delete"), false);
  assert.equal(cellState(tenant, "tenant_owner", "tenant.data.delete"), true);
});

test("bangla labels: every permission labelled, unique, segment-complete", () => {
  const labels = PERMISSIONS.map((p) => permissionLabelBn(p.code));
  assert.equal(labels.length, 73);
  assert.equal(new Set(labels).size, 73);
  for (const label of labels) assert.match(label, /[\u0980-\u09FF]/);
  const segments = new Set(PERMISSIONS.flatMap((p) => p.code.split(".")));
  for (const s of segments) assert.ok(SEGMENT_LABELS_BN[s], s);
  assert.equal(Object.keys(SEGMENT_LABELS_BN).length, segments.size);
});

test("view guards: platform matrix needs platform.rbac.read (gap closed)", () => {
  const { rbac, matrix } = seeded();
  // A tenant owner / plain authenticated user cannot read platform grid.
  assert.equal(code(() => matrix.view("owner1", { scope: "platform" })),
    "PERMISSION_DENIED");
  assert.equal(code(() => matrix.view("nobody", { scope: "platform" })),
    "PERMISSION_DENIED");
  // Tenant grid needs read in that exact tenant.
  assert.equal(code(() => matrix.view("owner2", { scope: "tenant", tenantId: T1 })),
    "PERMISSION_DENIED");
  assert.equal(code(() => matrix.view("root", { scope: "tenant", tenantId: T1 })),
    "PERMISSION_DENIED"); // platform power never satisfies tenant check
  assert.equal(code(() => matrix.view("owner1", { scope: "tenant" })),
    "TENANT_REQUIRED");
  assert.equal(code(() => matrix.view("owner1", { scope: "platform", tenantId: T1 })),
    "SCOPE_MISMATCH");
  assert.equal(code(() => matrix.view("owner1", { scope: "galaxy", tenantId: T1 })),
    "INVALID_SCOPE");
  void rbac;
});

test("tenant grid shows only own customs; export has no secret fields", () => {
  const { rbac, matrix, audit } = seeded();
  makeCustom(rbac);
  makeCustom(rbac, { tenantId: T2, code: "other_editor" });
  const grid = matrix.view("owner1", { scope: "tenant", tenantId: T1 });
  assert.deepEqual(grid.roles.filter((r) => !r.system).map((r) => r.roleCode),
    ["editor"]);
  const exported = matrix.exportMatrix("owner1", { scope: "tenant", tenantId: T1 });
  const text = JSON.stringify(exported);
  for (const banned of ['"createdBy"', "owner1", '"assignmentId"', '"userId"', '"session"']) {
    assert.ok(!text.includes(banned), banned);
  }
  assert.equal(exported.exportFormat, "permission-matrix-export/v1");
  assert.equal(audit.at(-1).type, "matrix_exported");
  assert.equal(code(() => matrix.exportMatrix("owner2",
    { scope: "tenant", tenantId: T1 })), "PERMISSION_DENIED");
});

test("export audit hook failure fails the export (fail-closed)", () => {
  const { rbac } = seeded();
  const matrix = new PermissionMatrixService({
    rbac, onAudit: () => { throw new Error("sink down"); },
  });
  assert.equal(code(() => matrix.exportMatrix("owner1",
    { scope: "tenant", tenantId: T1 })), "AUDIT_HOOK_FAILED");
});

test("cell grant/revoke happy path: version, etag, audit, effect on assignee", () => {
  const { rbac, matrix, audit } = seeded();
  makeCustom(rbac);
  rbac.assignRole("owner1", { userId: "ed1", roleCode: "editor", tenantId: T1 });
  assert.equal(rbac.can("ed1", "tenant.resource.create", { tenantId: T1 }), false);
  const before = matrix.view("owner1", { scope: "tenant", tenantId: T1 });
  const granted = matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "editor may create",
    expectedVersion: before.version,
  });
  assert.equal(granted.changed, true);
  assert.equal(granted.version, before.version + 1);
  assert.notEqual(granted.etag, before.etag);
  assert.equal(rbac.can("ed1", "tenant.resource.create", { tenantId: T1 }), true);
  assert.equal(audit.at(-1).type, "matrix_permission_granted");
  assert.equal(audit.at(-1).detail.reason, "editor may create");

  const revoked = matrix.revokePermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "no longer needed",
  });
  assert.equal(revoked.changed, true);
  assert.equal(rbac.can("ed1", "tenant.resource.create", { tenantId: T1 }), false);
  assert.equal(audit.at(-1).type, "matrix_permission_revoked");
});

test("idempotent double submit: changed=false, no version bump, no audit", () => {
  const { rbac, matrix, audit } = seeded();
  makeCustom(rbac);
  const v = matrix.version("tenant", T1);
  const again = matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.read", reason: "already there",
  });
  assert.equal(again.changed, false);
  assert.equal(matrix.version("tenant", T1), v);
  const absent = matrix.revokePermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "not there",
  });
  assert.equal(absent.changed, false);
  assert.equal(matrix.version("tenant", T1), v);
  assert.equal(audit.length, 0);
});

test("unknown/wildcard permission, unknown and foreign role: honest errors", () => {
  const { rbac, matrix } = seeded();
  makeCustom(rbac);
  makeCustom(rbac, { tenantId: T2, code: "foreign_role" });
  for (const permission of ["tenant.nope.read", "*", "tenant.*", "tenant..read", ""]) {
    assert.equal(code(() => matrix.grantPermission("owner1", {
      tenantId: T1, roleCode: "editor", permission, reason: "probe attempt",
    })), "UNKNOWN_PERMISSION", permission);
  }
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "no_such_role",
    permission: "tenant.resource.create", reason: "probe attempt",
  })), "ROLE_NOT_FOUND");
  // Foreign tenant's custom role is indistinguishable from unknown.
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "foreign_role",
    permission: "tenant.resource.create", reason: "cross tenant probe",
  })), "ROLE_NOT_FOUND");
  assert.equal(code(() => cellState(
    buildMatrix({ scope: "tenant", tenantId: T1 }), "tenant_owner", "tenant.*")),
    "UNKNOWN_PERMISSION");
});

test("system roles immutable; scope and delegatable boundaries enforced", () => {
  const { rbac, matrix } = seeded();
  makeCustom(rbac);
  assert.equal(code(() => matrix.revokePermission("owner1", {
    tenantId: T1, roleCode: "tenant_viewer",
    permission: "tenant.resource.read", reason: "shrink system role",
  })), "SYSTEM_ROLE_IMMUTABLE");
  assert.equal(code(() => matrix.grantPermission("root", {
    tenantId: T1, roleCode: "platform_ops",
    permission: "platform.rbac.assign", reason: "escalate ops",
  })), "SYSTEM_ROLE_IMMUTABLE");
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "platform.tenant.read", reason: "cross scope",
  })), "SCOPE_MISMATCH");
  for (const permission of ["tenant.rbac.assign", "tenant.data.delete",
    "tenant.billing.manage", "tenant.integration.manage"]) {
    assert.equal(code(() => matrix.grantPermission("owner1", {
      tenantId: T1, roleCode: "editor", permission, reason: "sensitive grant",
    })), "PERMISSION_NOT_DELEGATABLE", permission);
  }
});

test("cannot grant what actor does not hold; low editor cannot shrink richer role", () => {
  const { rbac, matrix } = seeded();
  // Rich custom role + a low editor role holding only custom.update.
  makeCustom(rbac, { code: "rich", permissions:
    ["tenant.resource.read", "tenant.resource.create", "tenant.member.read"] });
  makeCustom(rbac, { code: "low_editor", permissions:
    ["tenant.rbac.custom.update", "tenant.resource.read"] });
  rbac.assignRole("owner1", { userId: "low1", roleCode: "low_editor", tenantId: T1 });
  // Shrink richer role: denied (the old updateCustomRole path allowed it).
  assert.equal(code(() => matrix.revokePermission("low1", {
    tenantId: T1, roleCode: "rich",
    permission: "tenant.resource.create", reason: "sabotage attempt",
  })), "DELEGATION_EXCEEDS_ACTOR");
  // Grant a permission the actor lacks.
  assert.equal(code(() => matrix.grantPermission("low1", {
    tenantId: T1, roleCode: "low_editor",
    permission: "tenant.member.invite", reason: "self escalation",
  })), "DELEGATION_EXCEEDS_ACTOR");
  // No custom.update at all: plain denial, even for idempotent no-op.
  rbac.assignRole("owner1", { userId: "mem1", roleCode: "tenant_member", tenantId: T1 });
  assert.equal(code(() => matrix.grantPermission("mem1", {
    tenantId: T1, roleCode: "rich",
    permission: "tenant.resource.read", reason: "probe no-op",
  })), "PERMISSION_DENIED");
});

test("temporary admin cannot grant a cell; permanent cover required, union rejected", () => {
  const { rbac, matrix, now } = seeded();
  makeCustom(rbac);
  // Temporary owner (1 day) + permanent admin: union holds everything,
  // but no single permanent assignment covers billing.manage-free set
  // plus custom.update... admin does cover editor set; use a cell only
  // owner holds permanently? editor grant needs set within admin too.
  // So: temp owner alone first.
  rbac.assignRole("owner1", { userId: "temp1", roleCode: "tenant_admin",
    tenantId: T1, expiresAt: now() + DAY });
  assert.equal(code(() => matrix.grantPermission("temp1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "temp grant attempt",
  })), "DELEGATION_LIMIT");
  // Temporary actor may still revoke (de-escalation), audited.
  const shrunk = matrix.revokePermission("temp1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.member.read", reason: "temp shrink allowed",
  });
  assert.equal(shrunk.changed, true);
});

test("union does not count: permanent low + temporary rich cannot grant", () => {
  const { rbac, matrix, now } = seeded();
  makeCustom(rbac, { code: "target", permissions: ["tenant.resource.read"] });
  // Permanent custom role: custom.update + resource.read (not create).
  makeCustom(rbac, { code: "perm_low", permissions:
    ["tenant.rbac.custom.update", "tenant.resource.read"] });
  // Temporary admin assignment brings resource.create into the union.
  rbac.assignRole("owner1", { userId: "mix1", roleCode: "perm_low", tenantId: T1 });
  rbac.assignRole("owner1", { userId: "mix1", roleCode: "tenant_admin",
    tenantId: T1, expiresAt: now() + DAY });
  assert.ok(rbac.effectivePermissions("mix1", { scope: "tenant", tenantId: T1 })
    .includes("tenant.resource.create"));
  assert.equal(code(() => matrix.grantPermission("mix1", {
    tenantId: T1, roleCode: "target",
    permission: "tenant.resource.create", reason: "union escalation",
  })), "DELEGATION_LIMIT");
});

test("last permission revoke refused; reason and version conflict enforced", () => {
  const { rbac, matrix } = seeded();
  makeCustom(rbac, { code: "solo", permissions: ["tenant.resource.read"] });
  assert.equal(code(() => matrix.revokePermission("owner1", {
    tenantId: T1, roleCode: "solo",
    permission: "tenant.resource.read", reason: "empty the role",
  })), "MATRIX_EMPTY_ROLE");
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "solo",
    permission: "tenant.member.read", reason: null,
  })), "REASON_REQUIRED");
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "solo",
    permission: "tenant.member.read", reason: "stale editor",
    expectedVersion: 999,
  })), "MATRIX_VERSION_CONFLICT");
  // Role untouched by all refused edits.
  assert.deepEqual(rbac.getCustomRole(T1, "solo").permissions,
    ["tenant.resource.read"]);
});

test("audit hook failure aborts the cell change; kill-switch blocks edits", () => {
  const { rbac } = seeded();
  makeCustom(rbac);
  const matrix = new PermissionMatrixService({
    rbac, onAudit: () => { throw new Error("sink down"); },
  });
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "audited or nothing",
  })), "AUDIT_HOOK_FAILED");
  assert.deepEqual(rbac.getCustomRole(T1, "editor").permissions,
    ["tenant.member.read", "tenant.resource.read"]);

  const { rbac: rbac2, matrix: matrix2 } = seeded();
  makeCustom(rbac2);
  rbac2.setKillSwitch("root", "customRoles", false, { reason: "freeze edits" });
  assert.equal(code(() => matrix2.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "during freeze",
  })), "MODULE_DISABLED");
  assert.deepEqual(rbac2.getCustomRole(T1, "editor").permissions,
    ["tenant.member.read", "tenant.resource.read"]);
});

test("cross-tenant edit denied; diff reports exact added/removed cells", () => {
  const { rbac, matrix } = seeded();
  makeCustom(rbac);
  assert.equal(code(() => matrix.grantPermission("owner2", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "foreign owner edit",
  })), "PERMISSION_DENIED");
  const before = matrix.view("owner1", { scope: "tenant", tenantId: T1 });
  matrix.grantPermission("owner1", { tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "diff setup" });
  matrix.revokePermission("owner1", { tenantId: T1, roleCode: "editor",
    permission: "tenant.member.read", reason: "diff setup" });
  const after = matrix.view("owner1", { scope: "tenant", tenantId: T1 });
  const diff = diffMatrices(before, after);
  assert.deepEqual(diff.added,
    [{ roleCode: "editor", permission: "tenant.resource.create" }]);
  assert.deepEqual(diff.removed,
    [{ roleCode: "editor", permission: "tenant.member.read" }]);
  assert.equal(diff.toVersion, diff.fromVersion + 2);
  assert.equal(code(() => diffMatrices(before,
    matrix.view("root", { scope: "platform" }))), "SCOPE_MISMATCH");
});

test("etag stable for same content, changes with content", () => {
  const a = buildMatrix({ scope: "tenant", tenantId: T1 });
  const b = buildMatrix({ scope: "tenant", tenantId: T1, version: 7 });
  assert.equal(a.etag, b.etag);
  const c = buildMatrix({ scope: "tenant", tenantId: T1, customRoles: [
    { code: "x_role", tenantId: T1, permissions: ["tenant.resource.read"] },
  ] });
  assert.notEqual(a.etag, c.etag);
  // Foreign custom roles never enter another tenant's grid.
  const d = buildMatrix({ scope: "tenant", tenantId: T1, customRoles: [
    { code: "x_role", tenantId: T2, permissions: ["tenant.resource.read"] },
  ] });
  assert.equal(a.etag, d.etag);
});

test("QA loop 1: idempotent answer does not leak richer set to low editor", () => {
  const { rbac, matrix } = seeded();
  makeCustom(rbac, { code: "rich", permissions:
    ["tenant.resource.read", "tenant.resource.create", "tenant.member.read"] });
  makeCustom(rbac, { code: "low_editor", permissions:
    ["tenant.rbac.custom.update", "tenant.resource.read"] });
  rbac.assignRole("owner1", { userId: "low1", roleCode: "low_editor", tenantId: T1 });
  // No-op grant (already present) and no-op revoke (absent) both refused.
  assert.equal(code(() => matrix.grantPermission("low1", {
    tenantId: T1, roleCode: "rich",
    permission: "tenant.resource.read", reason: "probe richer set",
  })), "DELEGATION_EXCEEDS_ACTOR");
  assert.equal(code(() => matrix.revokePermission("low1", {
    tenantId: T1, roleCode: "rich",
    permission: "tenant.profile.read", reason: "probe richer set",
  })), "DELEGATION_EXCEEDS_ACTOR");
});

test("QA loop 2: inner audit failure leaves no matrix audit record", () => {
  let failInner = false;
  const { rbac } = seeded({ onAudit: (e) => {
    if (failInner && e.type === "custom_role_updated") throw new Error("inner sink down");
  } });
  makeCustom(rbac);
  const audit = [];
  const matrix = new PermissionMatrixService({
    rbac, onAudit: (e) => audit.push(e),
  });
  failInner = true;
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "inner audit fails",
  })), "AUDIT_HOOK_FAILED");
  assert.equal(audit.length, 0);
  assert.equal(matrix.auditLog.length, 0);
  assert.deepEqual(rbac.getCustomRole(T1, "editor").permissions,
    ["tenant.member.read", "tenant.resource.read"]);
  assert.equal(matrix.version("tenant", T1), 1);
});

test("QA loop 2b: matrix audit failure rolls the change back", () => {
  const { rbac } = seeded();
  makeCustom(rbac);
  const matrix = new PermissionMatrixService({
    rbac, onAudit: () => { throw new Error("matrix sink down"); },
  });
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "matrix audit fails",
  })), "AUDIT_HOOK_FAILED");
  assert.deepEqual(rbac.getCustomRole(T1, "editor").permissions,
    ["tenant.member.read", "tenant.resource.read"]);
  assert.equal(matrix.version("tenant", T1), 1);
  assert.equal(matrix.auditLog.at(-1).type, "matrix_change_rolled_back");
});

test("QA loop 4: stale expectedVersion no-op stays idempotent", () => {
  const { rbac, matrix } = seeded();
  makeCustom(rbac);
  const res = matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.read", reason: "retry same submit",
    expectedVersion: 999,
  });
  assert.equal(res.changed, false);
});

test("QA loop 6: matrix audit log is bounded and drops are counted", () => {
  const { rbac } = seeded();
  const matrix = new PermissionMatrixService({ rbac, auditLogMaxEntries: 3 });
  for (let i = 0; i < 5; i++) {
    matrix.exportMatrix("owner1", { scope: "tenant", tenantId: T1 });
  }
  assert.deepEqual(matrix.auditLogStats(),
    { retained: 3, maxEntries: 3, dropped: 2 });
});

test("QA loop 5b: null args give honest errors, never raw TypeError", () => {
  const { rbac, matrix } = seeded();
  makeCustom(rbac);
  for (const fn of [
    () => matrix.grantPermission("owner1", null),
    () => matrix.revokePermission("owner1", null),
    () => matrix.view("owner1", null),
    () => matrix.exportMatrix("owner1", null),
    () => matrix.cell("owner1", null),
    () => matrix.cell(null, null),
  ]) {
    const c = code(fn);
    assert.ok(c && c !== "TypeError", String(c));
  }
});

test("QA loop 7: rollback correction reaches rbac sink and log", () => {
  const rbacEvents = [];
  const { rbac } = seeded({ onAudit: (e) => rbacEvents.push(e.type) });
  makeCustom(rbac);
  const matrix = new PermissionMatrixService({
    rbac, onAudit: () => { throw new Error("matrix sink down"); },
  });
  assert.equal(code(() => matrix.grantPermission("owner1", {
    tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "matrix audit fails",
  })), "AUDIT_HOOK_FAILED");
  assert.ok(rbacEvents.includes("custom_role_updated"));
  assert.equal(rbacEvents.at(-1), "matrix_change_rolled_back");
  assert.equal(rbac.auditLog().at(-1).type, "matrix_change_rolled_back");
});

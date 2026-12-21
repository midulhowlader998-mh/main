import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is scripted.
// No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresRbacStore, customRoleRowId } from "../postgres-store.js";
import { RbacService } from "../service.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresRbacStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW_MS = Date.parse("2026-12-20T00:00:00.000Z");
const assignment = {
  id: "asg_1", userId: "acc_1", roleCode: "tenant_admin", scope: "tenant",
  tenantId: "ten_1", grantedBy: "acc_owner", canDelegate: false,
  delegationDepth: 1, expiresAt: null, revokedAt: null, revokeReason: null,
  createdAt: NOW_MS,
};
const assignmentRow = {
  id: "asg_1", user_id: "acc_1", role_code: "tenant_admin", scope: "tenant",
  tenant_id: "ten_1", granted_by: "acc_owner", can_delegate: false,
  delegation_depth: 1, expires_at: null, revoked_at: null, revoke_reason: null,
  created_at: new Date(NOW_MS),
};
const customRole = {
  code: "teacher", name: "Teacher", scope: "tenant", tenantId: "ten_1",
  system: false, permissions: ["tenant.exam.manage", "tenant.member.read"],
  version: 2, createdBy: "acc_owner",
  createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T01:00:00.000Z",
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresRbacStore(null), TypeError);
  assert.throws(() => new PostgresRbacStore({}), TypeError);
});

test("insertAssignment resolves role, closes expired twin, inserts in one tx", async () => {
  const { store, calls } = fakeStore([
    { match: "FROM rbac_roles WHERE code",
      rows: [{ id: "role_tenant_admin", scope: "tenant", tenant_id: null, is_system: true }] },
    { match: "revoke_reason = 'expired'" },
    { match: "INSERT INTO rbac_role_assignments", rows: [assignmentRow] },
  ]);
  const saved = await store.insertAssignment(assignment);
  assert.deepEqual(saved, assignment);
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(calls.at(-1).sql, "COMMIT");
  const insert = calls.find((c) => c.sql.includes("INSERT INTO rbac_role_assignments"));
  assert.equal(insert.params[2], "role_tenant_admin");
});

test("insertAssignment refuses unknown role and scope mismatch before inserting", async () => {
  const { store, calls } = fakeStore([
    { match: "FROM rbac_roles WHERE code", rows: [] },
    { match: "FROM rbac_roles WHERE code",
      rows: [{ id: "role_platform_ops", scope: "platform", tenant_id: null, is_system: true }] },
  ]);
  await assert.rejects(store.insertAssignment(assignment),
    (err) => err.code === "ROLE_NOT_FOUND");
  await assert.rejects(
    store.insertAssignment({ ...assignment, roleCode: "platform_ops" }),
    (err) => err.code === "SCOPE_MISMATCH");
  assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO rbac_role_assignments")));
});

test("duplicate active assignment maps to ASSIGNMENT_CONFLICT", async () => {
  const { store } = fakeStore([
    { match: "FROM rbac_roles WHERE code",
      rows: [{ id: "role_tenant_admin", scope: "tenant", tenant_id: null, is_system: true }] },
    { match: "revoke_reason = 'expired'" },
    { match: "INSERT INTO rbac_role_assignments",
      error: pgError("23505", "rbac_assignments_active_unique_idx") },
  ]);
  await assert.rejects(store.insertAssignment(assignment),
    (err) => err.code === "ASSIGNMENT_CONFLICT" && err.status === 409);
});

test("revokeAssignment is conditional; listAssignments filters in SQL", async () => {
  const { store, calls } = fakeStore([
    { match: "UPDATE rbac_role_assignments SET revoked_at", rows: [{ id: "asg_1" }] },
    { match: "UPDATE rbac_role_assignments SET revoked_at", rows: [] },
    { match: "FROM rbac_role_assignments WHERE", rows: [assignmentRow] },
  ]);
  assert.equal(await store.revokeAssignment("asg_1", NOW_MS, "left"), true);
  assert.equal(await store.revokeAssignment("asg_1", NOW_MS, "left"), false);
  const listed = await store.listAssignments(
    { userId: "acc_1", scope: "tenant", tenantId: "ten_1", activeOnly: true, nowMs: NOW_MS });
  assert.deepEqual(listed, [assignment]);
  const listSql = calls.at(-1).sql;
  assert.match(listSql, /user_id = \$1 AND scope = \$2 AND tenant_id = \$3/);
  assert.match(listSql, /revoked_at IS NULL/);
});

test("upsertCustomRole replaces permission rows atomically; delete is tenant-scoped", async () => {
  const rowId = customRoleRowId("ten_1", "teacher");
  const { store, calls } = fakeStore([
    { match: "INSERT INTO rbac_roles",
      rows: [{ id: rowId, code: "teacher", tenant_id: "ten_1", name: "Teacher",
        version: 2, created_by: "acc_owner",
        created_at: customRole.createdAt, updated_at: customRole.updatedAt }] },
    { match: "DELETE FROM rbac_role_permissions" },
    { match: "INSERT INTO rbac_role_permissions" },
    { match: "DELETE FROM rbac_roles WHERE tenant_id", rows: [{ id: rowId }] },
    { match: "DELETE FROM rbac_roles WHERE tenant_id", rows: [] },
  ]);
  const saved = await store.upsertCustomRole(customRole);
  assert.deepEqual(saved.permissions, ["tenant.exam.manage", "tenant.member.read"]);
  assert.equal(calls[0].sql, "BEGIN");
  const permInsert = calls.find((c) => c.sql.includes("INSERT INTO rbac_role_permissions"));
  assert.deepEqual(permInsert.params[1],
    ["tenant.exam.manage", "tenant.member.read"]);
  assert.equal(await store.deleteCustomRole("ten_1", "teacher"), true);
  assert.equal(await store.deleteCustomRole("ten_2", "teacher"), false);
  // Same code in another tenant is a different row id.
  assert.notEqual(customRoleRowId("ten_2", "teacher"), rowId);
});

test("audit append/list round-trips the _emit shape", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO rbac_audit_log" },
    { match: "FROM rbac_audit_log WHERE tenant_id",
      rows: [{ type: "role_assigned", actor_id: "acc_owner", user_id: "acc_1",
        tenant_id: "ten_1", role_code: "tenant_admin", assignment_id: "asg_1",
        detail: { reason: "promoted" }, created_at: new Date(NOW_MS) }] },
  ]);
  await store.appendAudit({ type: "role_assigned", at: "2026-12-20T00:00:00.000Z",
    actorId: "acc_owner", userId: "acc_1", tenantId: "ten_1",
    roleCode: "tenant_admin", assignmentId: "asg_1", detail: { reason: "promoted" } });
  const insert = calls.find((c) => c.sql.includes("INSERT INTO rbac_audit_log"));
  assert.equal(insert.params[6], JSON.stringify({ reason: "promoted" }));
  const events = await store.listAudit({ tenantId: "ten_1" });
  assert.deepEqual(events, [{ type: "role_assigned",
    at: "2026-12-20T00:00:00.000Z", actorId: "acc_owner", userId: "acc_1",
    tenantId: "ten_1", roleCode: "tenant_admin", assignmentId: "asg_1",
    detail: { reason: "promoted" } }]);
});

test("hydrate loads a store the real RbacService can decide with", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM rbac_role_assignments ORDER BY", rows: [assignmentRow] },
    { match: "FROM rbac_roles r",
      rows: [{ code: "teacher", tenant_id: "ten_1", name: "Teacher", version: 1,
        created_by: "acc_owner", created_at: customRole.createdAt,
        updated_at: customRole.updatedAt,
        permissions: ["tenant.exam.manage"] }] },
    { match: "FROM rbac_audit_log ORDER BY id DESC", rows: [] },
    { match: "count(*)::int", rows: [{ n: 0 }] },
    { match: "DISTINCT ON", rows: [] },
  ]);
  const hydrated = await store.hydrate();
  assert.equal(queue.length, 0);
  const service = new RbacService({ store: hydrated, now: () => NOW_MS });
  assert.equal(service.can("acc_1", "tenant.member.read", { tenantId: "ten_1" }), true);
  // Scope separation survives hydration: no platform power, no other tenant.
  assert.equal(service.can("acc_1", "platform.tenant.read"), false);
  assert.equal(service.can("acc_1", "tenant.member.read", { tenantId: "ten_2" }), false);
  assert.deepEqual(service.listCustomRoles("ten_1").map((r) => r.code), ["teacher"]);
});

test("listCustomRoles is tenant-filtered and maps permissions", async () => {
  const { store, calls } = fakeStore([
    { match: "FROM rbac_roles r",
      rows: [{ code: "teacher", tenant_id: "ten_1", name: "Teacher", version: 2,
        created_by: "acc_owner", created_at: customRole.createdAt,
        updated_at: customRole.updatedAt,
        permissions: ["tenant.member.read", "tenant.exam.manage"] }] },
  ]);
  const roles = await store.listCustomRoles("ten_1");
  assert.deepEqual(roles[0].permissions,
    ["tenant.exam.manage", "tenant.member.read"]);
  assert.match(calls[0].sql, /r\.tenant_id = \$1 AND NOT r\.is_system/);
});

test("migration 0002 lets deleted custom roles leave assignment history", () => {
  const up = readFileSync(new URL(
    "../migrations/0002_rbac_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0002_rbac_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /ALTER COLUMN role_id DROP NOT NULL/);
  assert.match(up, /ON DELETE SET NULL/);
  assert.match(down, /ALTER COLUMN role_id SET NOT NULL/);
});

test("Wave 29 split: tenant writes carry tenant context, platform writes do not", async () => {
  const rowId = customRoleRowId("ten_1", "teacher");
  const { store, calls } = fakeStore([
    { match: "FROM rbac_roles WHERE code",
      rows: [{ id: "role_tenant_admin", scope: "tenant",
        tenant_id: null, is_system: true }] },
    { match: "revoke_reason = 'expired'" },
    { match: "INSERT INTO rbac_role_assignments", rows: [assignmentRow] },
    { match: "UPDATE rbac_role_assignments SET revoked_at",
      rows: [{ id: "asg_1" }] },
    { match: "INSERT INTO rbac_roles",
      rows: [{ id: rowId, code: "teacher", tenant_id: "ten_1",
        name: "Teacher", version: 2, created_by: "acc_owner",
        created_at: customRole.createdAt,
        updated_at: customRole.updatedAt }] },
    { match: "DELETE FROM rbac_role_permissions" },
    { match: "INSERT INTO rbac_role_permissions" },
    { match: "DELETE FROM rbac_roles WHERE tenant_id", rows: [{ id: rowId }] },
    { match: "INSERT INTO rbac_audit_log" },
    { match: "FROM rbac_roles WHERE code",
      rows: [{ id: "role_platform_ops", scope: "platform",
        tenant_id: null, is_system: true }] },
    { match: "revoke_reason = 'expired'" },
    { match: "INSERT INTO rbac_role_assignments",
      rows: [{ ...assignmentRow, id: "asg_platform",
        role_code: "platform_ops", scope: "platform",
        tenant_id: null }] },
    { match: "INSERT INTO rbac_audit_log" },
  ]);
  await store.insertAssignment(assignment);
  assert.equal(await store.revokeAssignment("asg_1", NOW_MS, "left",
    { tenantId: "ten_1" }), true);
  const revoke = calls.find((c) =>
    c.sql.includes("UPDATE rbac_role_assignments SET revoked_at"));
  assert.match(revoke.sql, /tenant_id IS NOT DISTINCT FROM \$4/);
  assert.equal(revoke.params[3], "ten_1");
  await store.upsertCustomRole(customRole);
  assert.equal(await store.deleteCustomRole("ten_1", "teacher"), true);
  await store.appendAudit({ type: "role_assigned",
    at: "2026-12-20T00:00:00.000Z", actorId: "acc_owner",
    userId: "acc_1", tenantId: "ten_1", roleCode: "tenant_admin",
    assignmentId: "asg_1", detail: {} });
  const contexts = () => calls
    .filter((c) => c.sql.includes("set_config('app.tenant_id'"))
    .map((c) => c.params[0]);
  assert.deepEqual(contexts(),
    ["ten_1", "ten_1", "ten_1", "ten_1", "ten_1"],
    "assignment/revoke/custom-role/delete/audit each withTenant(ten_1)");
  // Platform assignment + platform audit: plain connection, no
  // tenant context invented.
  await store.insertAssignment({ ...assignment, id: "asg_platform",
    roleCode: "platform_ops", scope: "platform", tenantId: null });
  await store.appendAudit({ type: "kill_switch_changed",
    at: "2026-12-20T00:00:00.000Z", actorId: "root",
    tenantId: null, detail: { flag: "roleAssignment", value: false } });
  assert.equal(contexts().length, 5,
    "platform writes stayed on the plain connection");
});

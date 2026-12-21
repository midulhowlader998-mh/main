import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RbacService } from "../../service.js";
import { PermissionMatrixService } from "../service.js";
import { EffectivePermissionCache } from "../cache.js";
import { createPermissionMatrixRoutes } from "../routes.js";
import { PostgresPermissionMatrixStore } from "../postgres-store.js";

const T1 = "tenant-1";
const T2 = "tenant-2";
const DAY = 24 * 60 * 60 * 1000;

function seeded() {
  let nowMs = 1_800_000_000_000;
  const rbac = new RbacService({ now: () => nowMs });
  rbac.bootstrapPlatformSuperAdmin("root", { reason: "initial platform setup" });
  rbac.bootstrapTenantOwner(T1, "owner1", { reason: "tenant created" });
  rbac.bootstrapTenantOwner(T2, "owner2", { reason: "tenant created" });
  const matrix = new PermissionMatrixService({ rbac, now: () => nowMs });
  const cache = new EffectivePermissionCache({
    rbac, matrixService: matrix, now: () => nowMs, ttlMs: 60_000,
  });
  return { rbac, matrix, cache, advance: (ms) => { nowMs += ms; }, now: () => nowMs };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("cache: hit serves same set; revoke via old path still invalidates", () => {
  const { rbac, cache } = seeded();
  rbac.assignRole("owner1", { userId: "mem1", roleCode: "tenant_member", tenantId: T1 });
  const first = cache.get("mem1", { scope: "tenant", tenantId: T1 });
  assert.equal(first.cached, false);
  assert.ok(first.permissions.includes("tenant.resource.create"));
  const second = cache.get("mem1", { scope: "tenant", tenantId: T1 });
  assert.equal(second.cached, true);
  assert.deepEqual(second.permissions, first.permissions);
  // Revoke WITHOUT telling the cache: fingerprint must catch it.
  const assignment = rbac.listAssignments({ userId: "mem1", tenantId: T1 })[0];
  rbac.revokeRole("owner1", assignment.id, { reason: "member removed" });
  const third = cache.get("mem1", { scope: "tenant", tenantId: T1 });
  assert.equal(third.cached, false);
  assert.deepEqual(third.permissions, []);
  assert.ok(cache.snapshotStats().invalidations >= 1);
});

test("cache: cell revoke and custom-role shrink invalidate assignees", () => {
  const { rbac, matrix, cache } = seeded();
  rbac.createCustomRole("owner1", { tenantId: T1, code: "editor",
    name: "Editor", permissions: ["tenant.resource.read", "tenant.resource.create"] });
  rbac.assignRole("owner1", { userId: "ed1", roleCode: "editor", tenantId: T1 });
  assert.ok(cache.get("ed1", { scope: "tenant", tenantId: T1 })
    .permissions.includes("tenant.resource.create"));
  matrix.revokePermission("owner1", { tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", reason: "shrink editor" });
  const after = cache.get("ed1", { scope: "tenant", tenantId: T1 });
  assert.equal(after.cached, false);
  assert.ok(!after.permissions.includes("tenant.resource.create"));
  // Shrink through the OLD updateCustomRole path also invalidates.
  assert.ok(cache.get("ed1", { scope: "tenant", tenantId: T1 }).cached);
  rbac.updateCustomRole("owner1", { tenantId: T1, code: "editor",
    permissions: ["tenant.member.read"] });
  const after2 = cache.get("ed1", { scope: "tenant", tenantId: T1 });
  assert.deepEqual(after2.permissions, ["tenant.member.read"]);
});

test("cache: kill-switch off serves empty, never cached grants; expiry caps validity", () => {
  const { rbac, cache, advance, now } = seeded();
  rbac.assignRole("owner1", { userId: "temp1", roleCode: "tenant_member",
    tenantId: T1, expiresAt: now() + DAY });
  const entry = cache.get("temp1", { scope: "tenant", tenantId: T1 });
  assert.ok(entry.validUntil <= now() + DAY);
  assert.ok(entry.validUntil <= now() + 60_000);
  rbac.setKillSwitch("root", "module", false, { reason: "incident freeze" });
  assert.deepEqual(cache.get("temp1", { scope: "tenant", tenantId: T1 }).permissions, []);
  rbac.setKillSwitch("root", "module", true, { reason: "incident over" });
  advance(DAY + 1); // assignment expired
  assert.deepEqual(cache.get("temp1", { scope: "tenant", tenantId: T1 }).permissions, []);
});

test("cache: tenant isolation, audit-hook invalidation, bounded entries", () => {
  const { rbac, cache } = seeded();
  rbac.assignRole("owner1", { userId: "both1", roleCode: "tenant_admin", tenantId: T1 });
  const inT1 = cache.get("both1", { scope: "tenant", tenantId: T1 });
  const inT2 = cache.get("both1", { scope: "tenant", tenantId: T2 });
  assert.ok(inT1.permissions.length > 0);
  assert.deepEqual(inT2.permissions, []);
  cache.handleAuditEvent({ type: "role_revoked", userId: "both1", tenantId: T1 });
  assert.equal(cache.get("both1", { scope: "tenant", tenantId: T1 }).cached, false);
  assert.equal(code(() => cache.get("both1", { scope: "tenant" })), "TENANT_REQUIRED");
  assert.equal(code(() => cache.get("both1", { scope: "galaxy" })), "INVALID_SCOPE");

  const small = new EffectivePermissionCache({ rbac, maxEntries: 2 });
  for (const u of ["a1", "b1", "c1"]) small.get(u, { scope: "platform" });
  assert.equal(small.snapshotStats().entries, 2);
  assert.equal(small.snapshotStats().evictions, 1);
});

test("routes: guarded grid/export/cell, body actorId ignored, auth required", async () => {
  const { rbac, matrix } = seeded();
  rbac.createCustomRole("owner1", { tenantId: T1, code: "editor",
    name: "Editor", permissions: ["tenant.resource.read"] });
  const handle = createPermissionMatrixRoutes(matrix);

  assert.equal((await handle({ method: "GET",
    path: "/rbac/permission-matrix", query: { scope: "platform" } })).status, 401);
  // Tenant owner cannot read platform grid over HTTP either.
  const deniedRes = await handle({ method: "GET", actorId: "owner1",
    path: "/rbac/permission-matrix", query: { scope: "platform" } });
  assert.equal(deniedRes.status, 403);
  const grid = await handle({ method: "GET", actorId: "owner1",
    path: "/rbac/permission-matrix", query: { scope: "tenant", tenantId: T1 } });
  assert.equal(grid.status, 200);
  assert.equal(grid.body.counts.customRoles, 1);
  const cell = await handle({ method: "GET", actorId: "owner1",
    path: "/rbac/permission-matrix/cell",
    query: { scope: "tenant", tenantId: T1, roleCode: "editor",
      permission: "tenant.resource.create" } });
  assert.deepEqual([cell.status, cell.body.granted], [200, false]);

  // Body actorId claiming to be the owner does not help a member.
  rbac.assignRole("owner1", { userId: "mem1", roleCode: "tenant_member", tenantId: T1 });
  const forged = await handle({ method: "POST", actorId: "mem1",
    path: "/rbac/permission-matrix/cells",
    body: { actorId: "owner1", tenantId: T1, roleCode: "editor",
      permission: "tenant.resource.create", action: "grant",
      reason: "forged actor attempt" } });
  assert.equal(forged.status, 403);
  const okRes = await handle({ method: "POST", actorId: "owner1",
    path: "/rbac/permission-matrix/cells",
    body: { tenantId: T1, roleCode: "editor",
      permission: "tenant.resource.create", action: "grant",
      reason: "editor may create" } });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.changed, true);
  const badAction = await handle({ method: "POST", actorId: "owner1",
    path: "/rbac/permission-matrix/cells",
    body: { tenantId: T1, roleCode: "editor",
      permission: "tenant.resource.read", action: "toggle", reason: "bad action" } });
  assert.equal(badAction.status, 400);
  assert.equal((await handle({ method: "GET", actorId: "owner1",
    path: "/rbac/permission-matrix/nope", query: {} })).status, 404);
});

/** Recording fake pool: statement shapes + tenant routing, not live PG. */
function fakeDb({ versionRow = null } = {}) {
  const calls = [];
  const query = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes("SELECT version")) {
      return { rows: versionRow == null ? [] : [{ version: versionRow }] };
    }
    if (sql.includes("FROM rbac_permission_matrix_changes")) {
      return { rows: [{ scope: "tenant", tenant_id: T1, role_code: "editor",
        permission_code: "tenant.resource.create", action: "grant",
        actor_id: "owner1", reason: "editor may create", matrix_version: 2,
        created_at: new Date(1_800_000_000_000) }] };
    }
    return { rows: [] };
  };
  const db = {
    calls, query,
    transaction: async (fn) => fn({ query }),
    withTenant: async (tenantId, fn) => {
      calls.push({ sql: `WITH_TENANT ${tenantId}`, params: [] });
      return fn({ query });
    },
  };
  return db;
}

test("postgres store: version default, atomic bump+ledger, tenant routing", async () => {
  const db = fakeDb();
  const store = new PostgresPermissionMatrixStore(db);
  assert.equal(await store.getVersion("tenant", T1), 1);
  const next = await store.bumpAndRecord({
    scope: "tenant", tenantId: T1, roleCode: "editor",
    permission: "tenant.resource.create", action: "grant",
    actorId: "owner1", reason: "editor may create", expectedVersion: 1,
  });
  assert.equal(next, 2);
  const sqls = db.calls.map((c) => c.sql);
  assert.ok(sqls.some((s) => s.startsWith(`WITH_TENANT ${T1}`)));
  assert.ok(sqls.some((s) => s.includes("INSERT INTO rbac_permission_matrix_versions")));
  assert.ok(sqls.some((s) => s.includes("INSERT INTO rbac_permission_matrix_changes")));
  const changes = await store.listChanges({ scope: "tenant", tenantId: T1 });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].matrixVersion, 2);
  assert.equal(changes[0].permission, "tenant.resource.create");
});

test("postgres store: version conflict and scope errors are honest", async () => {
  const store = new PostgresPermissionMatrixStore(fakeDb({ versionRow: 5 }));
  await assert.rejects(
    () => store.bumpAndRecord({ scope: "tenant", tenantId: T1,
      roleCode: "editor", permission: "tenant.resource.create",
      action: "grant", actorId: "owner1", reason: "stale writer",
      expectedVersion: 1 }),
    (e) => e.code === "MATRIX_VERSION_CONFLICT");
  await assert.rejects(() => store.getVersion("tenant"),
    (e) => e.code === "TENANT_REQUIRED");
  await assert.rejects(() => store.getVersion("platform", T1),
    (e) => e.code === "SCOPE_MISMATCH");
  await assert.rejects(() => store.bumpAndRecord({ scope: "tenant",
    tenantId: T1, roleCode: "editor", permission: "tenant.resource.create",
    action: "toggle", actorId: "owner1", reason: "bad action" }),
    (e) => e.code === "INVALID_ACTION");
});

test("migration 0006: tables, RLS, append-only, audit types, honest down", () => {
  const up = readFileSync(new URL(
    "../../migrations/0006_permission_matrix.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../../migrations/0006_permission_matrix.down.sql", import.meta.url), "utf8");
  for (const needle of [
    "rbac_permission_matrix_versions", "rbac_permission_matrix_changes",
    "FORCE ROW LEVEL SECURITY", "append-only",
    "matrix_permission_granted", "matrix_permission_revoked", "matrix_exported",
    "split_part(permission_code, '.', 1) = scope",
  ]) assert.ok(up.includes(needle), needle);
  assert.ok(down.includes("DROP TABLE IF EXISTS rbac_permission_matrix_changes"));
  assert.ok(down.includes("never")); // honest limit documented, not hidden
});

test("QA loop 5: null body/query and cache input hygiene", async () => {
  const { matrix, cache } = seeded();
  const handle = createPermissionMatrixRoutes(matrix);
  const res = await handle({ method: "POST", actorId: "owner1",
    path: "/rbac/permission-matrix/cells", body: null, query: null });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "INVALID_ACTION");
  const res2 = await handle({ method: "GET", actorId: "owner1",
    path: "/rbac/permission-matrix", query: null });
  assert.ok([200, 400, 403].includes(res2.status));
  assert.equal(code(() => cache.get("", { scope: "platform" })), "INVALID_ID");
  assert.equal(code(() => cache.get("owner1", { scope: "platform", tenantId: T1 })),
    "SCOPE_MISMATCH");
});

test("QA loop 3: bump seeds version row before locking read", async () => {
  const db = fakeDb();
  const store = new PostgresPermissionMatrixStore(db);
  await store.bumpAndRecord({ scope: "tenant", tenantId: T1,
    roleCode: "editor", permission: "tenant.resource.create",
    action: "grant", actorId: "owner1", reason: "first edit race" });
  const sqls = db.calls.map((c) => c.sql);
  const seedIdx = sqls.findIndex((s) => s.includes("DO NOTHING"));
  const lockIdx = sqls.findIndex((s) => s.includes("FOR UPDATE"));
  assert.ok(seedIdx !== -1 && lockIdx !== -1 && seedIdx < lockIdx);
});

test("hardening: pg store validates in JS, duplicate matrix role refused", async () => {
  const store = new PostgresPermissionMatrixStore(fakeDb());
  await assert.rejects(() => store.bumpAndRecord({ scope: "tenant",
    tenantId: T1, roleCode: "editor", permission: "tenant.nope.read",
    action: "grant", actorId: "owner1", reason: "garbage permission" }),
    (e) => e.code === "UNKNOWN_PERMISSION");
  await assert.rejects(() => store.bumpAndRecord({ scope: "tenant",
    tenantId: T1, roleCode: "editor", permission: "platform.tenant.read",
    action: "grant", actorId: "owner1", reason: "cross scope cell" }),
    (e) => e.code === "SCOPE_MISMATCH");
  await assert.rejects(() => store.bumpAndRecord({ scope: "tenant",
    tenantId: T1, roleCode: "editor", permission: "tenant.resource.read",
    action: "grant", actorId: "", reason: "no actor" }),
    (e) => e.code === "INVALID_ID");
  const { buildMatrix } = await import("../matrix.js");
  assert.equal(code(() => buildMatrix({ scope: "tenant", tenantId: T1,
    customRoles: [
      { code: "dup_role", tenantId: T1, permissions: ["tenant.resource.read"] },
      { code: "dup_role", tenantId: T1, permissions: ["tenant.member.read"] },
    ] })), "MATRIX_DUPLICATE_ROLE");
});

test("QA loop 5b: cache get with null args is an honest error", () => {
  const { cache } = seeded();
  assert.equal(code(() => cache.get("owner1", null)), "INVALID_SCOPE");
});

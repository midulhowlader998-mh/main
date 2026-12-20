/**
 * Wave 23 Dev2: RBAC audit-log cap/rotation (SEC-15 tail). The log
 * was unbounded; now memory is bounded, append-only order is
 * preserved, rotation is counted (archived vs dropped), an archive
 * sink failure aborts the mutation fail-closed, hydrate loads a
 * bounded window, and kill-switch flag state survives rotation.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { RbacService, DEFAULT_AUDIT_LOG_MAX_ENTRIES } from "../service.js";
import { RbacStore } from "../store.js";
import { KillSwitch } from "../kill-switch.js";
import { PostgresRbacStore } from "../postgres-store.js";
import { createPostgresAdapter } from
  "../../../../../../packages/db/src/index.js";
import { attachRbacWriteThrough } from
  "../../../server/remaining-snapshot-write-through.js";

const code = (fn) => {
  try { fn(); } catch (err) { return err.code; }
  return null;
};
const seeded = (opts = {}) => {
  const service = new RbacService(opts);
  service.bootstrapTenantOwner("ten_1", "owner1", { reason: "setup" });
  return service;
};
const deny = (service, n) => {
  for (let i = 0; i < n; i++) {
    code(() => service.assertCan("nobody", "tenant.data.delete",
      { tenantId: "ten_1" }));
  }
};

test("default cap is finite; invalid caps refused", () => {
  assert.equal(DEFAULT_AUDIT_LOG_MAX_ENTRIES, 10_000);
  assert.equal(new RbacService().auditLogStats().maxEntries, 10_000);
  for (const bad of [0, -1, 1.5, Number.POSITIVE_INFINITY, "5"]) {
    assert.equal(code(() => new RbacService({ auditLogMaxEntries: bad })),
      "AUDIT_CAP_INVALID", String(bad));
  }
  assert.equal(code(() => new RbacService({ onAuditArchive: "x" })),
    "AUDIT_CAP_INVALID");
});

test("denial flood stays bounded; oldest dropped and counted", () => {
  const service = seeded({ auditLogMaxEntries: 5 });
  deny(service, 20);
  const stats = service.auditLogStats();
  assert.equal(stats.retained, 5);
  assert.equal(stats.totalEmitted, 21); // bootstrap + 20 denials
  assert.equal(stats.dropped, 16);
  assert.equal(stats.archived, 0);
  assert.match(stats.policy, /truncate-oldest/);
  assert.ok(stats.lastArchivedAt);
  assert.ok(service.auditLog().every((e) => e.type === "permission_denied"),
    "bootstrap rotated out; retained window is the newest events");
});

test("append-only order preserved across rotation", () => {
  let tick = 0;
  const service = new RbacService({
    auditLogMaxEntries: 3, now: () => 1_700_000_000_000 + (tick++) * 1000,
  });
  service.bootstrapPlatformSuperAdmin("root", { reason: "setup" });
  service.setKillSwitch("ops", "customRoles", false, { reason: "freeze" });
  service.setKillSwitch("ops", "customRoles", true, {});
  service.setKillSwitch("ops", "roleAssignment", false, { reason: "freeze" });
  const log = service.auditLog();
  assert.deepEqual(log.map((e) => e.type),
    ["kill_switch_changed", "kill_switch_changed", "kill_switch_changed"]);
  const ats = log.map((e) => e.at);
  assert.deepEqual(ats, [...ats].sort(), "emission order kept");
  assert.equal(service.auditLogStats().dropped, 1);
});

test("archive sink receives oldest prefix in order; counted archived", () => {
  const archived = [];
  const service = seeded({
    auditLogMaxEntries: 2,
    onAuditArchive: (entries) => archived.push(...entries),
  });
  deny(service, 3);
  const stats = service.auditLogStats();
  assert.equal(stats.retained, 2);
  assert.equal(stats.archived, 2);
  assert.equal(stats.dropped, 0);
  assert.match(stats.policy, /archive-callback/);
  assert.deepEqual(archived.map((e) => e.type),
    ["bootstrap_granted", "permission_denied"]);
});

test("archive sink failure aborts mutation, log untouched (fail-closed)", () => {
  const service = seeded({
    auditLogMaxEntries: 1,
    onAuditArchive: () => { throw new Error("archive down"); },
  });
  const before = service.auditLog();
  assert.equal(code(() => service.assignRole("owner1",
    { userId: "u1", roleCode: "tenant_member", tenantId: "ten_1" })),
    "AUDIT_ARCHIVE_FAILED");
  assert.deepEqual(service.auditLog(), before, "no partial rotation");
  assert.equal(service.can("u1", "tenant.resource.read",
    { tenantId: "ten_1" }), false, "grant did not commit");
  assert.equal(service.auditLogStats().archived, 0);
});

test("pre-filled store over cap rotates at construction", () => {
  const store = new RbacStore();
  for (let i = 0; i < 7; i++) {
    store.auditLog.push({ type: "permission_denied",
      at: `2026-12-20T00:00:0${i}.000Z` });
  }
  const service = new RbacService({ store, auditLogMaxEntries: 3 });
  const stats = service.auditLogStats();
  assert.equal(stats.retained, 3);
  assert.equal(stats.dropped, 4);
  assert.equal(stats.totalEmitted, 7);
  assert.equal(service.auditLog()[0].at, "2026-12-20T00:00:04.000Z");
});

test("kill-switch history is bounded and counted too", () => {
  const ks = new KillSwitch({ maxHistory: 3 });
  for (let i = 0; i < 5; i++) {
    ks.set("customRoles", i % 2 === 0, { by: "ops", reason: "toggle" });
  }
  assert.equal(ks.history.length, 3);
  assert.equal(ks.historyDropped, 2);
  assert.equal(ks.snapshot().historyDropped, 2);
});

test("postgres hydrate: bounded window, durable total, kill-switch events", async () => {
  const auditRow = (type, detail = {}) => ({
    type, actor_id: "ops", user_id: null, tenant_id: null,
    role_code: null, assignment_id: null, detail,
    created_at: new Date("2026-12-20T00:00:00.000Z"),
  });
  const script = [
    { match: "FROM rbac_role_assignments ORDER BY", rows: [] },
    { match: "FROM rbac_roles r", rows: [] },
    // latest window query: DESC limit, reversed back to emission order
    { match: "ORDER BY id DESC LIMIT",
      rows: [auditRow("permission_denied"), auditRow("role_assigned")] },
    { match: "count(*)::int", rows: [{ n: 12345 }] },
    { match: "DISTINCT ON",
      rows: [auditRow("kill_switch_changed",
        { flag: "module", value: false, reason: "incident" })] },
  ];
  const calls = [];
  const query = async (text, params = []) => {
    calls.push({ sql: text, params });
    const entry = script.shift();
    assert.ok(entry && text.includes(entry.match),
      `expected ${entry?.match}, got ${text}`);
    return { rows: entry.rows, rowCount: entry.rows.length };
  };
  const pool = { query, async connect() { return { query, release() {} }; },
    async end() {} };
  const pg = new PostgresRbacStore(createPostgresAdapter({ pool }));
  const store = await pg.hydrate(undefined, { auditLimit: 2 });
  assert.equal(calls[2].params[0], 2, "hydrate limit is the cap, not 100000");
  assert.deepEqual(store.auditLog.map((e) => e.type),
    ["role_assigned", "permission_denied"]);
  assert.equal(store.auditTotalEmitted, 12345);
  assert.equal(store.auditArchivedCount, 12343);
  assert.equal(store.killSwitchAuditEvents.length, 1);

  // Flag replay uses the separately loaded events even though the
  // retained window contains no kill_switch_changed entry.
  const service = new RbacService({ store, auditLogMaxEntries: 2 });
  const wrapped = attachRbacWriteThrough(service,
    { appendAudit: async () => {} });
  assert.equal(wrapped.killSwitch.flags.module, false,
    "module-off survives audit rotation across restart");
});

test("write-through: rotation deletes are accounted, loss is refused", async () => {
  const appended = [];
  const service = seeded({ auditLogMaxEntries: 2 });
  const wrapped = attachRbacWriteThrough(service, {
    appendAudit: async (e) => appended.push(e.type),
  });
  await wrapped.setKillSwitch("ops", "customRoles", false,
    { reason: "freeze" });
  await wrapped.setKillSwitch("ops", "customRoles", true, {});
  // Third event rotated the bootstrap out of memory; DB appends
  // still happened for every new event, no persistence error.
  assert.deepEqual(appended, ["kill_switch_changed", "kill_switch_changed"]);
  assert.equal(service.auditLogStats().retained, 2);
  assert.equal(service.auditLogStats().dropped, 1);

  // Unaccounted disappearance DURING a mutation (bug/tamper via
  // the audit hook) must fail persistence and roll back, never
  // pass as rotation.
  service.onAudit = () => { service.store.auditLog.splice(0, 1); };
  await assert.rejects(
    wrapped.setKillSwitch("ops", "roleAssignment", false,
      { reason: "freeze" }),
    /unaccounted audit loss|persistence write-through failed/);
});

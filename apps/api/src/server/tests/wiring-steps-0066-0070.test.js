/**
 * Steps 66-70 audit ledger wiring: complete route set from the
 * audit-owned table (createAuditRoutes) with viewer/tenant/role
 * bound from the session, can() bound to a real permission source,
 * coverage + kill-switch included, default deny. Real AuditService
 * behind the handlers (no fake success); permission source is an
 * explicit grant map. Live mounting in infra-wiring (replacing the
 * old audit block) is the coordinator's step and is NOT claimed
 * here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AuditService } from "../../modules/audit/index.js";
import {
  createAuditLedgerWiring, AUDIT_ROUTE_PERMISSIONS,
} from "../wiring-steps-0066-0070.js";

// admin-a: tenant audit read/export + data.delete in tenant-a only.
// reader-a: tenant audit read in tenant-a only.
// paud: platform audit read/export. ops: kill-switch toggle.
// member: no grants.
const GRANTS = {
  "admin-a": { "tenant-a": ["tenant.audit.read", "tenant.audit.export",
    "tenant.data.delete"] },
  "reader-a": { "tenant-a": ["tenant.audit.read"] },
  paud: { platform: ["platform.audit.read", "platform.audit.export"] },
  ops: { platform: ["platform.audit.read",
    "platform.kill_switch.toggle"] },
};
const MEMBERS = {
  "tenant-a": { "admin-a": "admin", "reader-a": "member",
    member: "member" },
  "tenant-b": {},
};

function setup(deps = {}) {
  const service = new AuditService({});
  const calls = [];
  for (const method of ["query", "mandatoryCoverage", "export",
    "setLegalHold", "releaseLegalHold", "applyRetention"]) {
    const original = service[method].bind(service);
    service[method] = (...args) => {
      calls.push({ method, args });
      return original(...args);
    };
  }
  const ksSet = service.killSwitch.set.bind(service.killSwitch);
  service.killSwitch.set = (...args) => {
    calls.push({ method: "killSwitch.set", args });
    return ksSet(...args);
  };
  const seed = (tenantId, action) => service.append({
    tenantId, actorId: "user-1", action,
    resourceType: "user", resourceId: "user-2",
  }).entry;
  seed("tenant-a", "identity.login");
  seed("tenant-a", "identity.login");
  seed("tenant-a", "rbac.role_changed");
  seed("tenant-b", "identity.login");

  const canCalls = [];
  const can = (accountId, code, { tenantId }) => {
    canCalls.push({ accountId, code, tenantId });
    const scope = code.startsWith("tenant.") ? tenantId : "platform";
    return (GRANTS[accountId]?.[scope] ?? []).includes(code);
  };
  const tenant = {
    membershipRole: async (tenantId, accountId) =>
      MEMBERS[tenantId]?.[accountId] ?? null,
  };
  const wiring = createAuditLedgerWiring(
    { audit: service, can, tenant, ...deps });
  const route = (method, path) => {
    const found = wiring.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  const call = (method, path, ctx = {}) => route(method, path).handler(
    { params: {}, query: {}, body: {}, ...ctx });
  const as = (accountId, tenantId = "tenant-a") =>
    ({ accountId, tenantId });
  return { service, wiring, calls, canCalls, route, call, as };
}
const lastCall = (calls, method) =>
  [...calls].reverse().find((c) => c.method === method);
const rejectsWith = (promise, status, code) =>
  assert.rejects(promise, (err) =>
    err.status === status && (code === undefined || err.code === code));

test("route table: 11 unique routes, exact gates, no append route", () => {
  const { wiring } = setup();
  assert.equal(wiring.routes.length, 11);
  const seen = new Set(wiring.routes.map((r) => `${r.method} ${r.path}`));
  assert.equal(seen.size, 11);
  assert.deepEqual(
    Object.fromEntries(wiring.routes.map(
      (r) => [`${r.method} ${r.path}`, r.permission])),
    { ...AUDIT_ROUTE_PERMISSIONS });
  assert.ok(wiring.routes.every((r) => typeof r.handler === "function"));
  // Audit evidence cannot be forged over HTTP.
  assert.ok(!seen.has("POST /api/v1/audit/entries"));
  assert.ok(!seen.has("POST /api/v1/audit/append"));
});

test("factory refuses a missing audit service; a partial one fails honestly per request", async () => {
  assert.throws(() => createAuditLedgerWiring({}), TypeError);
  // Coordinator merge (steps 66-90): an injected auditDeps.service is
  // shared with the login-audit binding, and a broken/partial store
  // must not crash boot (login answers never depend on audit). So a
  // partial service constructs, but its routes must fail loudly —
  // never fake a success the store did not produce.
  const wiring = createAuditLedgerWiring({
    audit: { query() { throw new Error("audit store down"); } },
    can: () => true,
  });
  const entries = wiring.routes.find(
    (r) => r.method === "GET" && r.path === "/api/v1/audit/entries");
  await assert.rejects(
    entries.handler({ accountId: "admin-a", tenantId: "tenant-a",
      params: {}, query: {}, body: {} }),
    /audit store down/);
});

test("401: unauthenticated or tenant-less calls on read/coverage/kill-switch", async () => {
  const { call } = setup();
  await rejectsWith(call("GET", "/api/v1/audit/entries", {}), 401);
  await rejectsWith(call("GET", "/api/v1/audit/coverage",
    { accountId: "admin-a" }), 401);
  await rejectsWith(call("GET", "/api/v1/audit/kill-switch", {}), 401);
  await rejectsWith(call("POST", "/api/v1/audit/kill-switch",
    { body: { flag: "append", value: false, reason: "incident hold" } }),
    401);
});

test("403: member without grants cannot read, export, hold or toggle", async () => {
  const { call, as, service } = setup();
  await rejectsWith(call("GET", "/api/v1/audit/entries", as("member")),
    403, "FORBIDDEN");
  await rejectsWith(call("GET", "/api/v1/audit/coverage", as("member")),
    403, "FORBIDDEN");
  await rejectsWith(call("POST", "/api/v1/audit/export", as("member")),
    403, "FORBIDDEN");
  await rejectsWith(call("POST", "/api/v1/audit/legal-hold",
    { ...as("member"), body: { reason: "court order pending" } }),
    403, "FORBIDDEN");
  await rejectsWith(call("POST", "/api/v1/audit/kill-switch",
    { ...as("member"),
      body: { flag: "append", value: false, reason: "incident hold" } }),
    403, "FORBIDDEN");
  assert.equal(service.killSwitch.isEnabled("append"), true);
});

test("default deny: no permission source, and a throwing source, both deny", async () => {
  const noSource = setup({ can: undefined, tenant: undefined });
  await rejectsWith(
    noSource.call("GET", "/api/v1/audit/entries", noSource.as("admin-a")),
    403, "FORBIDDEN");
  await rejectsWith(noSource.call("POST", "/api/v1/audit/kill-switch",
    { ...noSource.as("ops"),
      body: { flag: "append", value: false, reason: "incident hold" } }),
    403, "FORBIDDEN");
  const throwing = setup({
    can: () => { throw new Error("rbac down"); }, tenant: undefined,
  });
  await rejectsWith(
    throwing.call("GET", "/api/v1/audit/entries", throwing.as("admin-a")),
    403, "FORBIDDEN");
});

test("can() scoping: tenant codes in session tenant, platform codes unscoped", async () => {
  const { call, as, canCalls } = setup();
  await call("GET", "/api/v1/audit/entries", as("admin-a"));
  await call("GET", "/api/v1/audit/kill-switch", as("paud"));
  const tenantCheck = canCalls.find((c) => c.code === "tenant.audit.read");
  assert.equal(tenantCheck.tenantId, "tenant-a");
  const platformCheck = canCalls.find(
    (c) => c.code === "platform.audit.read");
  assert.equal(platformCheck.tenantId, null);
  // rbac-shaped dep (infra-wiring scope) binds the same way.
  const viaRbac = setup({
    can: undefined,
    rbac: { can: (id, code, { tenantId }) =>
      (GRANTS[id]?.[code.startsWith("tenant.") ? tenantId : "platform"]
        ?? []).includes(code) },
  });
  const res = await viaRbac.call(
    "GET", "/api/v1/audit/head", viaRbac.as("admin-a"));
  assert.equal(res.status, 200);
  assert.equal(res.body.seq, 3);
});

test("read path: viewer bound from session, presentation, head/verify/entry", async () => {
  const { call, as, calls } = setup();
  const page = await call("GET", "/api/v1/audit/entries", as("reader-a"));
  assert.equal(page.status, 200);
  assert.equal(page.body.entries.length, 3);
  assert.ok(page.body.entries.every((e) => e.tenantId === "tenant-a"));
  assert.ok(page.body.presentation);
  const viewer = lastCall(calls, "query").args[1].viewer;
  assert.deepEqual(viewer,
    { accountId: "reader-a", role: "tenant_admin", tenantId: "tenant-a" });
  const head = await call("GET", "/api/v1/audit/head", as("reader-a"));
  assert.equal(head.body.seq, 3);
  const verify = await call("GET", "/api/v1/audit/verify", as("reader-a"));
  assert.equal(verify.body.valid, true);
  assert.equal(verify.body.checked, 3);
  const one = await call("GET", "/api/v1/audit/entries/:seq",
    { ...as("reader-a"), params: { seq: "1" } });
  assert.equal(one.body.entry.action, "identity.login");
  await rejectsWith(call("GET", "/api/v1/audit/entries/:seq",
    { ...as("reader-a"), params: { seq: "999" } }), 404, "NOT_FOUND");
});

test("cross-tenant: membership re-check and tenant-scoped can both block", async () => {
  const { call, as } = setup();
  // admin-a is not a member of tenant-b: infra membership rule.
  await rejectsWith(
    call("GET", "/api/v1/audit/entries", as("admin-a", "tenant-b")),
    403, "PERMISSION_DENIED");
  // Without the membership dep, tenant-scoped can() still denies:
  // no tenant.audit.read grant in tenant-b -> viewer member -> 403.
  const noMembership = setup({ tenant: undefined });
  await rejectsWith(noMembership.call(
    "GET", "/api/v1/audit/entries", noMembership.as("admin-a", "tenant-b")),
    403, "FORBIDDEN");
  // Spoofed query tenant/viewer/role are never read.
  const page = await call("GET", "/api/v1/audit/entries", {
    ...as("reader-a"),
    query: { tenantId: "tenant-b", viewer: "paud", role: "super_admin" },
  });
  assert.equal(page.body.entries.length, 3);
  assert.ok(page.body.entries.every((e) => e.tenantId === "tenant-a"));
});

test("coverage: counted presence of the 26 mandatory events", async () => {
  const { call, as, calls } = setup();
  const res = await call("GET", "/api/v1/audit/coverage", as("admin-a"));
  assert.equal(res.status, 200);
  const { coverage } = res.body;
  assert.equal(coverage.tenantId, "tenant-a");
  assert.equal(coverage.totalMandatory, 26);
  assert.equal(coverage.presentCount, 2);
  assert.equal(coverage.missing.length, 24);
  assert.equal(coverage.retainedEntries, 3);
  assert.equal(
    coverage.rows.find((r) => r.action === "identity.login").count, 2);
  assert.ok(res.body.presentation);
  assert.equal(
    lastCall(calls, "mandatoryCoverage").args[1].viewer.role,
    "tenant_admin");
});

test("export: tenant export grant or platform auditor, reader denied", async () => {
  const { call, as, calls } = setup();
  const res = await call("POST", "/api/v1/audit/export",
    { ...as("admin-a"), body: { format: "json" } });
  assert.equal(res.status, 200);
  assert.equal(lastCall(calls, "export").args[1].viewer.role,
    "tenant_admin");
  await rejectsWith(call("POST", "/api/v1/audit/export",
    { ...as("reader-a"), body: { format: "json" } }), 403, "FORBIDDEN");
  // Tenant.* gate + membership rule (unchanged from old wiring):
  // a platform auditor who is not a tenant member is blocked here;
  // loosening that is a coordinator gate decision (see wiring doc).
  await rejectsWith(call("POST", "/api/v1/audit/export",
    { ...as("paud"), body: { format: "json" } }),
    403, "PERMISSION_DENIED");
  // The platform_auditor viewer derivation itself works when the
  // membership dep is absent (gate decision left to coordinator).
  const noMembership = setup({ tenant: undefined });
  const platform = await noMembership.call("POST", "/api/v1/audit/export",
    { ...noMembership.as("paud"), body: { format: "json" } });
  assert.equal(platform.status, 200);
  assert.equal(lastCall(noMembership.calls, "export").args[1].viewer.role,
    "platform_auditor");
});

test("legal hold + retention: actorRole forwarded, honest release", async () => {
  const { call, as, calls } = setup();
  await rejectsWith(call("POST", "/api/v1/audit/legal-hold",
    { ...as("reader-a"), body: { reason: "court order pending" } }),
    403, "FORBIDDEN");
  const held = await call("POST", "/api/v1/audit/legal-hold",
    { ...as("admin-a"), body: { reason: "court order pending" } });
  assert.equal(held.status, 200);
  assert.equal(lastCall(calls, "setLegalHold").args[1].actorRole,
    "tenant_admin");
  assert.equal(lastCall(calls, "setLegalHold").args[1].by, "admin-a");
  // Retention is fully blocked while the hold stands, even dry-run.
  await rejectsWith(call("POST", "/api/v1/audit/retention",
    { ...as("admin-a"),
      body: { reason: "scheduled retention review", dryRun: true } }),
    409, "LEGAL_HOLD");
  const released = await call("POST", "/api/v1/audit/legal-hold/release",
    { ...as("admin-a"), body: { reason: "court order lifted" } });
  assert.equal(released.status, 200);
  const dry = await call("POST", "/api/v1/audit/retention",
    { ...as("admin-a"),
      body: { reason: "scheduled retention review", dryRun: true } });
  assert.equal(dry.status, 200);
  assert.equal(lastCall(calls, "applyRetention").args[1].actorRole,
    "tenant_admin");
  // Second release is honestly 404, never a fake success.
  await rejectsWith(call("POST", "/api/v1/audit/legal-hold/release",
    { ...as("admin-a"), body: { reason: "court order lifted" } }),
    404, "NO_LEGAL_HOLD");
});

test("kill-switch: ops toggles with actorRole, reads continue while append off", async () => {
  const { call, as, calls, service } = setup();
  const snap = await call("GET", "/api/v1/audit/kill-switch", as("paud"));
  assert.equal(snap.status, 200);
  assert.equal(snap.body.flags.append, true);
  await rejectsWith(
    call("GET", "/api/v1/audit/kill-switch", as("reader-a")),
    403, "FORBIDDEN");
  const off = await call("POST", "/api/v1/audit/kill-switch",
    { ...as("ops"),
      body: { flag: "append", value: false, reason: "incident hold" } });
  assert.equal(off.status, 200);
  assert.equal(lastCall(calls, "killSwitch.set").args[2].actorRole,
    "platform_ops");
  assert.equal(service.killSwitch.isEnabled("append"), false);
  // Ledger stays readable while append is off.
  const page = await call("GET", "/api/v1/audit/entries", as("admin-a"));
  assert.equal(page.body.entries.length, 3);
  const on = await call("POST", "/api/v1/audit/kill-switch",
    { ...as("ops"), body: { flag: "append", value: true } });
  assert.equal(on.status, 200);
  assert.equal(service.killSwitch.isEnabled("append"), true);
});

/**
 * Steps 166-190 coordinator merge regression: accessibility report
 * (platform/tenant admin scopes, host-only registration), API
 * contract registry (admin writer, ops QA, published-only document
 * beside the live ops OpenAPI), data-model registry with live
 * migration status, and the unified migrations/rollback status
 * with honest unbound runner/drill/executor/approval/audit ports.
 * Real HTTP over createWiredApp, in-memory; injected fake ports
 * prove wiring only — live PostgreSQL migration/RLS, a real drill
 * environment, an approval system and assistive-technology checks
 * are NOT proven here. Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";

const PW = "correct-horse-9";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size)
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(sc)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data,
      error: json?.error, headers: res.headers };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, b = {}, o) { return this.req("POST", p, { body: b, ...o }); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function staff(app, base, prefix) {
  const admin = await makeUser(base, `${prefix}admin`);
  app.services.rbac.bootstrapPlatformSuperAdmin(admin.id,
    { reason: "steps 166-190 merge test" });
  const member = await makeUser(base, `${prefix}member`);
  const ops = await makeUser(base, `${prefix}ops`);
  app.services.rbac.assignRole(admin.id,
    { userId: ops.id, roleCode: "platform_ops", reason: "merge test" });
  const auditor = await makeUser(base, `${prefix}auditor`);
  app.services.rbac.assignRole(admin.id,
    { userId: auditor.id, roleCode: "platform_auditor",
      reason: "merge test" });
  return { admin, member, ops, auditor };
}

const ROUTES = [
  ["GET", "/api/v1/admin/accessibility/report", "authenticated"],
  ["GET", "/api/v1/developer/api-contract/versions",
    "platform.audit.read"],
  ["POST", "/api/v1/developer/api-contract/versions",
    "platform.system.configure"],
  ["POST", "/api/v1/developer/api-contract/versions/:version/publish",
    "platform.system.configure"],
  ["GET", "/api/v1/developer/api-contract/test-results",
    "platform.audit.read"],
  ["POST", "/api/v1/developer/api-contract/test-results",
    "platform.audit.read"],
  ["GET", "/api/v1/developer/api-contract/openapi.json",
    "platform.audit.read"],
  ["GET", "/api/v1/admin/data-model", "platform.system.configure"],
  ["GET", "/api/v1/admin/data-model/tables/:table",
    "platform.system.configure"],
  ["GET", "/api/v1/admin/migrations/status", "platform.audit.read"],
  ["POST", "/api/v1/admin/migrations/rollback/gate",
    "platform.system.configure"],
  ["POST", "/api/v1/admin/migrations/rollback/plans",
    "platform.system.configure"],
  ["GET", "/api/v1/admin/migrations/rollback/plans/:id",
    "platform.audit.read"],
  ["POST", "/api/v1/admin/migrations/rollback/plans/:id/drill",
    "platform.audit.read"],
  ["POST", "/api/v1/admin/migrations/rollback/plans/:id/execute",
    "platform.system.configure"],
];

const contractV1 = () => ({
  version: "1.0.0",
  reason: "প্রথম প্রকাশিত চুক্তি, মূল পথগুলোসহ",
  endpoints: [{
    method: "GET", path: "/api/widgets", permission: "authenticated",
    summary: { bn: "উইজেটের তালিকা", en: "List widgets" },
    requestFields: [],
    responseFields: [
      { name: "id", type: "string", required: true },
      { name: "title", type: "string", required: true, maxLength: 120 },
    ],
    errorCodes: ["VALIDATION_FAILED", "NOT_FOUND"],
    paginated: true,
  }],
});

const HASH = "a".repeat(64);
const mig = (seq, over = {}) => ({
  version: `${String(seq).padStart(4, "0")}_change_${seq}`,
  sequence: seq, checksum: HASH, dataLossDeclared: true,
  changes: [{ kind: "add_index", target: "orders", dataLoss: "none" }],
  down: { ref: `down-${seq}`, checksum: "b".repeat(64),
    targets: ["orders"] },
  ...over,
});

test("166-190 routes mounted once with exact gates; anonymous refused", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ROUTES) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
    }
    const summary = app.registry.summary();
    for (const name of ["design", "platform"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["accessibility", "api-contract",
      "data-model", "migrations", "rollback"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // +certificate, +safety (266-290) // +academic (211-215)
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, +49 steps 366-390, +22 steps 341-365, +34 steps 316-340 // +87 steps 291-315 // +84 steps 266-290 // +38 net steps 191-215, +88 steps 216-240 routes
    // No write/apply shortcut exists for anyone.
    assert.ok(!list.some((r) =>
      (r.path.includes("/admin/accessibility") && r.method !== "GET") ||
      (r.path.includes("/admin/data-model") && r.method !== "GET") ||
      r.path.includes("/admin/migrations/apply")));

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ROUTES) {
      const res = await anon.req(method,
        path.replace(":id", "x").replace(":version", "1.0.0")
          .replace(":table", "tenants"),
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    // Honest port flags.
    assert.deepEqual(app.services.migrationWiring.portsBound,
      { backup: true, runner: false });
    assert.deepEqual(app.services.rollbackWiring.portsBound,
      { backup: true, drill: false, executor: false,
        approval: false, audit: false });
  } finally { await app.close(); }
});

test("166-180 accessibility scopes + data model with live migration status", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { admin, member, ops } = await staff(app, base, "zeta166");

    // Honest empty report before any host registration.
    let res = await admin.client.get("/api/v1/admin/accessibility/report");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "no_data");
    assert.equal((await member.client.get(
      "/api/v1/admin/accessibility/report?role=platform_admin")).status,
      403);
    assert.equal((await ops.client.get(
      "/api/v1/admin/accessibility/report")).status, 403);

    // Tenant owner reads own tenant only, after context switch.
    const created = await member.client.post("/api/v1/tenants", {
      slug: "zeta166school", kind: "school",
      displayName: "zeta166school",
      idempotencyKey: "tenant-create-zeta166school",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const tenantId = created.data.id;
    app.services.accessibility166.registerScreen({
      tenantId, actorId: "host",
      screen: { id: "home", skipLink: true,
        landmarks: ["banner", "navigation", "main"], lang: "bn",
        headings: [1, 2],
        components: [{ id: "save", kind: "button", native: true,
          name: { bn: "সংরক্ষণ করুন", en: "Save" },
          visibleText: { bn: "সংরক্ষণ করুন", en: "Save" },
          keyboard: { reachable: true, operable: true, tabindex: 0 },
          focusVisible: { outlineWidthPx: 3, color: "#0a5c36",
            background: "#ffffff" },
          touchTarget: { widthPx: 48, heightPx: 48, spacingPx: 12 },
          labelWrap: true }] },
    });
    assert.equal(app.services.accessibility166.runChecks(
      { tenantId, actorId: "host" }).status, "passing");
    // Tenant creation binds the session context; explicit switch
    // to the same tenant also succeeds.
    assert.equal((await member.client.post("/api/v1/tenants/context",
      { tenantId })).status, 200);
    res = await member.client.get("/api/v1/admin/accessibility/report");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "passing");
    assert.equal(res.data.data.tenantId, tenantId);
    // Naming another tenant is refused, never honoured.
    assert.equal((await member.client.get(
      "/api/v1/admin/accessibility/report?tenantId=other-tenant"))
      .status, 403);
    // Admin sees it across tenants and filtered.
    res = await admin.client.get(
      `/api/v1/admin/accessibility/report?tenantId=${tenantId}`);
    assert.equal(res.data.data.status, "passing");

    // Data model: admin only, core 10, live migration status bound.
    res = await admin.client.get("/api/v1/admin/data-model");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.counts.tables, 10);
    assert.equal(res.data.data.valid, true);
    assert.equal(res.data.data.migrationStatus.source,
      "platform/migrations");
    assert.equal(res.data.data.migrationStatus.state, "empty");
    assert.equal(res.data.migrationScreen.state, "empty");
    res = await admin.client.get(
      "/api/v1/admin/data-model/tables/tenants");
    assert.equal(res.status, 200);
    assert.equal(res.data.data.table, "tenants");
    assert.equal((await admin.client.get(
      "/api/v1/admin/data-model/tables/nope_table")).status, 404);
    assert.equal((await member.client.get(
      "/api/v1/admin/data-model")).status, 403);
    assert.equal((await ops.client.get(
      "/api/v1/admin/data-model")).status, 403);
  } finally { await app.close(); }
});

test("171-175 contract flow: admin writes, ops tests, publish gate, draft hidden", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { admin, member, ops, auditor } =
      await staff(app, base, "zeta171");

    let res = await ops.client.get(
      "/api/v1/developer/api-contract/versions");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.versions, []);
    assert.equal((await auditor.client.get(
      "/api/v1/developer/api-contract/versions")).status, 403);
    assert.equal((await member.client.get(
      "/api/v1/developer/api-contract/versions")).status, 403);
    // Nothing published: contract document honestly 404, while the
    // live ops route-table document stays its own route.
    assert.equal((await admin.client.get(
      "/api/v1/developer/api-contract/openapi.json")).status, 404);
    assert.equal((await ops.client.get("/api/v1/openapi.json")).status,
      200);

    // Self-registered developer gains no contract write access.
    assert.equal((await member.client.post("/api/v1/developer/register",
      { name: "zeta171member" })).status, 201);
    assert.equal((await member.client.post(
      "/api/v1/developer/api-contract/versions",
      { contract: contractV1() })).status, 403);
    assert.equal((await ops.client.post(
      "/api/v1/developer/api-contract/versions",
      { contract: contractV1() })).status, 403);

    res = await admin.client.post(
      "/api/v1/developer/api-contract/versions",
      { contract: contractV1(), role: "developer" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.version, "1.0.0");
    assert.match(res.data.hash, /^[0-9a-f]{64}$/);
    // Draft still hidden; publish blocked without a QA run.
    assert.equal((await admin.client.get(
      "/api/v1/developer/api-contract/openapi.json")).status, 404);
    res = await admin.client.post(
      "/api/v1/developer/api-contract/versions/1.0.0/publish");
    assert.equal(res.status, 409);
    assert.equal(res.error.code, "PUBLISH_BLOCKED");
    // Auditor cannot write the pass; ops QA can.
    assert.equal((await auditor.client.post(
      "/api/v1/developer/api-contract/test-results",
      { version: "1.0.0", passed: 12, failed: 0 })).status, 403);
    res = await ops.client.post(
      "/api/v1/developer/api-contract/test-results",
      { version: "1.0.0", passed: 12, failed: 0,
        role: "platform_admin", tenantId: "other-tenant" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await ops.client.post(
      "/api/v1/developer/api-contract/test-results",
      { version: "1.0.0", passed: 12, failed: 0 });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.tenantId, null);
    res = await admin.client.post(
      "/api/v1/developer/api-contract/versions/1.0.0/publish");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.published, true);
    res = await ops.client.get(
      "/api/v1/developer/api-contract/openapi.json");
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.data.paths), ["/api/widgets"]);
  } finally { await app.close(); }
});

test("181-190 unified status scopes, gate/plan live, drill/execute honest 503", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { admin, member, ops, auditor } =
      await staff(app, base, "zeta181");

    let res = await admin.client.get("/api/v1/admin/migrations/status");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.migrations.state, "empty");
    assert.equal(res.data.migrations.backup.state, "not_verified");
    assert.equal(res.data.rollback.planTotal, 0);
    assert.deepEqual(res.data.portsBound,
      { backup: true, runner: false, rollback: true });
    // QA/auditor: rollback section only, migration section absent.
    for (const who of [ops, auditor]) {
      res = await who.client.get("/api/v1/admin/migrations/status");
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.equal(res.data.migrations, undefined);
      assert.equal(res.data.rollback.planTotal, 0);
    }
    assert.equal((await member.client.get(
      "/api/v1/admin/migrations/status")).status, 403);

    // Gate + reversible plan are live logic.
    res = await admin.client.post(
      "/api/v1/admin/migrations/rollback/gate",
      { migration: mig(1), role: "developer" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.gate.classification, "reversible");
    assert.equal((await ops.client.post(
      "/api/v1/admin/migrations/rollback/gate",
      { migration: mig(1) })).status, 403);
    res = await admin.client.post(
      "/api/v1/admin/migrations/rollback/plans",
      { applied: [mig(1), mig(2), mig(3)],
        targetVersion: "0001_change_1", status: "executed" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.plan.status, "planned");
    assert.deepEqual(res.data.plan.steps.map((s) => s.version),
      ["0003_change_3", "0002_change_2"]);
    const planId = res.data.plan.id;

    // Read scopes: auditor reads, member does not.
    assert.equal((await auditor.client.get(
      `/api/v1/admin/migrations/rollback/plans/${planId}`)).status, 200);
    assert.equal((await member.client.get(
      `/api/v1/admin/migrations/rollback/plans/${planId}`)).status, 403);

    // Drill port unbound: honest 503, plan unchanged. Auditor is
    // refused by the module even though the gate admits readers.
    res = await ops.client.post(
      `/api/v1/admin/migrations/rollback/plans/${planId}/drill`,
      { environmentId: "drill-merge" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "DRILL_NOT_CONFIGURED");
    assert.equal((await auditor.client.post(
      `/api/v1/admin/migrations/rollback/plans/${planId}/drill`,
      { environmentId: "drill-merge" })).status, 403);
    res = await admin.client.get(
      `/api/v1/admin/migrations/rollback/plans/${planId}`);
    assert.equal(res.data.plan.status, "planned");
    assert.equal(res.data.plan.drill, null);

    // Execute cannot pass the drill gate; nothing runs.
    res = await admin.client.post(
      `/api/v1/admin/migrations/rollback/plans/${planId}/execute`,
      { approvalId: "appr-1", idempotencyKey: "merge-key-1" });
    assert.equal(res.status, 409);
    assert.equal(res.error.code, "DRILL_REQUIRED");
    assert.equal((await ops.client.post(
      `/api/v1/admin/migrations/rollback/plans/${planId}/execute`,
      {})).status, 403);

    // Host apply without a runner stops honestly, never applied.
    await assert.rejects(
      app.services.migrations181.apply(
        { accountId: admin.id, role: "platform_admin" },
        { scope: "merge-test", environment: "copy",
          migrations: [{ id: "0001_merge_probe", phase: "standalone",
            sql: "CREATE TABLE merge_probe (id int);" }] }),
      (e) => e.code === "MIGRATION_RUNNER_NOT_CONFIGURED");
  } finally { await app.close(); }
});

test("181-190 injected fake ports prove drill/execute wiring only", async () => {
  const calls = { down: [], audit: [] };
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    rollbackDeps: {
      drillPort: { async run({ plan }) {
        return { appliedSteps: plan.steps.map((s) => s.version),
          countsBefore: { orders: 10 }, countsAfter: { orders: 10 },
          coreFlowOk: true };
      } },
      executorPort: {
        async applyDown(step) { calls.down.push(step.version); },
        async restoreFromBackup() {},
        async verify({ plan }) {
          return { countsOk: true, coreFlowOk: true,
            currentVersion: plan.targetVersion };
        },
      },
      approvalPort: { async verify({ planHash }) {
        return { approved: true, approverId: "arch-1",
          approverRole: "architect", planHash };
      } },
      auditPort: { async record(event) { calls.audit.push(event.type); } },
    },
  });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const { admin, ops } = await staff(app, base, "zeta190");
    assert.deepEqual(app.services.rollbackWiring.portsBound,
      { backup: true, drill: true, executor: true,
        approval: true, audit: true });

    let res = await admin.client.post(
      "/api/v1/admin/migrations/rollback/plans",
      { applied: [mig(1), mig(2)], targetVersion: "0001_change_1" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const planId = res.data.plan.id;
    res = await ops.client.post(
      `/api/v1/admin/migrations/rollback/plans/${planId}/drill`,
      { environmentId: "drill-merge" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.plan.drill.status, "passed");
    res = await admin.client.post(
      `/api/v1/admin/migrations/rollback/plans/${planId}/execute`,
      { approvalId: "appr-1", idempotencyKey: "merge-key-190" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.run.status, "succeeded");
    assert.deepEqual(calls.down, ["0002_change_2"]);
    assert.ok(calls.audit.includes("rollback.execute_started"));
    assert.ok(calls.audit.includes("rollback.execute_finished"));
    // Idempotent replay does not run the down step twice.
    res = await admin.client.post(
      `/api/v1/admin/migrations/rollback/plans/${planId}/execute`,
      { approvalId: "appr-1", idempotencyKey: "merge-key-190" });
    assert.equal(res.status, 200);
    assert.deepEqual(calls.down, ["0002_change_2"]);
  } finally { await app.close(); }
});

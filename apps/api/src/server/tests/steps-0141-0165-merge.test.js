/**
 * Steps 141-165 coordinator merge regression: category rate limit
 * reconciled with the server limiter (no dimension counted under
 * two rule sets), observability with real probes and unbound
 * notify/audit, backup/restore honest blocked ports, error catalog
 * enriching the envelope. Real HTTP over createWiredApp, in-memory;
 * injected fake ports prove wiring only — live PostgreSQL, real
 * backup storage/key, an isolated restore environment and an alert
 * destination are NOT proven here. Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { adaptSharedRateLimitStore } from "../wiring-steps-0141-0145.js";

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
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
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

const ROUTES = [
  ["GET", "/api/v1/admin/rate-limits", "platform.system.configure"],
  ["PATCH", "/api/v1/admin/rate-limits/:id", "platform.system.configure"],
  ["GET", "/api/v1/admin/observability/health", "platform.audit.read"],
  ["GET", "/api/v1/admin/observability/errors", "platform.audit.read"],
  ["POST", "/api/v1/admin/observability/alerts", "platform.system.configure"],
  ["POST", "/api/v1/admin/backup/run", "platform.system.configure"],
  ["GET", "/api/v1/admin/backup/runs", "platform.system.configure"],
  ["POST", "/api/v1/admin/backup/:id/verify", "platform.system.configure"],
  ["POST", "/api/v1/admin/restore-drills", "platform.system.configure"],
  ["GET", "/api/v1/admin/restore-drills", "platform.audit.read"],
  ["GET", "/api/v1/admin/restore-drills/:id", "platform.audit.read"],
  ["GET", "/api/v1/admin/errors/catalog", "platform.system.configure"],
];

test("141-165 routes mounted once with exact gates; anonymous refused", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ROUTES) {
      const rows = list.filter((r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
    }
    const summary = app.registry.summary();
    for (const name of ["platform", "observability", "backup"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["rate-limit", "restore-drill", "errors"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, +49 steps 366-390, +22 steps 341-365, +34 steps 316-340 // +87 steps 291-315 // +84 steps 266-290 // +15 steps 166-190, +38 net steps 191-215, +88 steps 216-240 routes

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ROUTES) {
      const res = await anon.req(method, path.replace(":id", "x"),
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    // No backup download/delete route exists for anyone.
    assert.ok(!list.some((r) => r.path.includes("/admin/backup") &&
      (r.method === "DELETE" || r.path.includes("download"))));
    // Honest port flags.
    assert.deepEqual(app.services.backupWiring.portsConfigured,
      { source: false, storage: false, key: false });
    assert.deepEqual(app.services.restoreDrillWiring.portsBound,
      { backup: true, restore: false, smoke: false });
    assert.equal(app.services.observabilityWiring.notifyBound, false);
    assert.equal(app.services.observabilityWiring.auditBound, false);
    assert.equal(app.services.rateLimitWiring.enabled, false);
  } finally { await app.close(); }
});

test("141-165 admin flows: rules, health, honest backup/restore, catalog", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const admin = await makeUser(base, "zeta141one");
    app.services.rbac.bootstrapPlatformSuperAdmin(admin.id,
      { reason: "steps 141-165 merge test" });
    const member = await makeUser(base, "zeta141two");
    const ops = await makeUser(base, "zeta141three");
    app.services.rbac.assignRole(admin.id,
      { userId: ops.id, roleCode: "platform_ops", reason: "merge test" });
    const auditor = await makeUser(base, "zeta141four");
    app.services.rbac.assignRole(admin.id,
      { userId: auditor.id, roleCode: "platform_auditor", reason: "merge test" });

    // 141-145 rules.
    const rules = await admin.client.get("/api/v1/admin/rate-limits");
    assert.equal(rules.status, 200, JSON.stringify(rules.json));
    assert.equal(rules.data.rules.length, 5);
    assert.equal(rules.data.middlewareEnabled, false); // rateLimit: false
    assert.equal((await member.client.get("/api/v1/admin/rate-limits")).status, 403);
    const search = rules.data.rules.find((r) => r.category === "search");
    const patched = await admin.client.patch(
      `/api/v1/admin/rate-limits/${search.id}`,
      { limit: 61, expectedVersion: search.version });
    assert.equal(patched.status, 200, JSON.stringify(patched.json));
    assert.equal(patched.data.rule.limit, 61);
    const conflict = await admin.client.patch(
      `/api/v1/admin/rate-limits/${search.id}`,
      { limit: 62, expectedVersion: search.version });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.error.code, "VERSION_CONFLICT");
    const loginRule = rules.data.rules.find((r) => r.category === "login");
    const disable = await admin.client.patch(
      `/api/v1/admin/rate-limits/${loginRule.id}`, { enabled: false });
    assert.equal(disable.status, 400); // sensitive: cannot disable

    // 146-150 health: real probes, never fake green by default.
    const health = await admin.client.get("/api/v1/admin/observability/health");
    assert.equal(health.status, 200, JSON.stringify(health.json));
    assert.notEqual(health.data.overall, "healthy");
    const probeNames = health.data.modules.map((m) => m.module ?? m.name);
    for (const name of ["api", "database", "mail", "backup", "rate-limit"])
      assert.ok(probeNames.includes(name), name);
    assert.equal(health.data.notifyBound, false);
    assert.equal((await ops.client.get("/api/v1/admin/observability/health")).status, 200);
    assert.equal((await auditor.client.get("/api/v1/admin/observability/health")).status, 403);
    assert.equal((await member.client.get("/api/v1/admin/observability/health")).status, 403);
    const alert = await admin.client.post("/api/v1/admin/observability/alerts",
      { metric: "error_count", comparator: "gt", threshold: 5 });
    assert.equal(alert.status, 201, JSON.stringify(alert.json));
    assert.equal(alert.data.auditStatus, "not_configured");
    const revenue = await admin.client.post("/api/v1/admin/observability/alerts",
      { metric: "revenue", comparator: "gt", threshold: 5 });
    assert.equal(revenue.status, 400);

    // 151-155 backup honest blocked + failure reaches observability.
    const run = await admin.client.post("/api/v1/admin/backup/run", {});
    assert.equal(run.status, 503, JSON.stringify(run.json));
    assert.equal(run.error.code, "BACKUP_SOURCE_NOT_CONFIGURED");
    const runs = await admin.client.get("/api/v1/admin/backup/runs");
    assert.equal(runs.status, 200);
    assert.equal(runs.data.summary.failed, 1);
    assert.equal(runs.data.summary.verified, 0);
    assert.deepEqual(runs.data.portsConfigured,
      { source: false, storage: false, key: false });
    const errors = await admin.client.get(
      "/api/v1/admin/observability/errors?module=backup");
    assert.equal(errors.status, 200);
    assert.ok(errors.data.total >= 1, "backup failure alert recorded");
    const verifyMissing = await admin.client.post(
      "/api/v1/admin/backup/nope/verify", {});
    assert.equal(verifyMissing.status, 404);

    // 156-160 restore honest blocked; reads by role.
    const drill = await admin.client.post("/api/v1/admin/restore-drills",
      { backupArtifactId: "anything-1", environmentId: "drill-merge-a" });
    assert.equal(drill.status, 503, JSON.stringify(drill.json));
    assert.equal(drill.error.code, "RESTORE_NOT_CONFIGURED");
    const drills = await ops.client.get("/api/v1/admin/restore-drills");
    assert.equal(drills.status, 200, JSON.stringify(drills.json));
    assert.equal((await auditor.client.get("/api/v1/admin/restore-drills")).status, 200);
    assert.equal((await member.client.get("/api/v1/admin/restore-drills")).status, 403);

    // 161-165 catalog + enriched envelope.
    const catalog = await admin.client.get("/api/v1/admin/errors/catalog");
    assert.equal(catalog.status, 200, JSON.stringify(catalog.json));
    assert.equal(catalog.data.count, 26);
    assert.equal(catalog.data.complete, true);
    assert.equal((await member.client.get("/api/v1/admin/errors/catalog")).status, 403);
    const missing = await admin.client.get("/api/v1/no-such-route-141");
    assert.equal(missing.status, 404);
    assert.equal(missing.error.code, "NOT_FOUND");
    assert.ok(missing.error.title.bn && missing.error.title.en);
    assert.ok(missing.error.guidance.bn && missing.error.guidance.en);
    assert.equal(missing.error.retryable, false);
    assert.ok(missing.json.requestId);
    assert.ok(!("success" in missing.json));
  } finally { await app.close(); }
});

test("141-145 live: login counted once per dimension, 11th subject attempt 429", async () => {
  const hits = [];
  const counts = new Map();
  const store = {
    supportsCost: true,
    hit: async (key, { max, windowMs, now, cost = 1 }) => {
      hits.push(key);
      const count = (counts.get(key) ?? 0) + cost;
      counts.set(key, count);
      return { allowed: count <= max || count === cost,
        remaining: Math.max(0, max - count), resetAt: now + windowMs };
    },
  };
  const app = await createWiredApp({
    loadModuleCode: false,
    rateLimit: { global: { max: 100000, windowMs: 60000 },
      account: { max: 100000, windowMs: 60000 }, store },
  });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const user = await makeUser(base, "zeta141five");
    assert.ok(user.id);
    const anon = new Client(base);
    // One wrong login: global aggregate + category subject + category
    // IP exactly; no auth-strict key, no declared login key.
    const before = hits.length;
    const wrong = await anon.post("/api/v1/auth/login",
      { email: "zeta141five@example.com", password: "wrong-password-1" });
    assert.notEqual(wrong.status, 429, JSON.stringify(wrong.json));
    const loginHits = hits.slice(before);
    assert.equal(loginHits.length, 3, JSON.stringify(loginHits));
    assert.equal(loginHits.filter((k) => k.startsWith("steps141:")).length, 2);
    assert.ok(!loginHits.some((k) => k.includes("auth") ||
      k.includes("declared") || k.includes("identity")));

    // Subject limit is 10 per window: the successful login and the
    // wrong one above counted; 8 more reach the handler, next is 429.
    let status = 0;
    for (let i = 0; i < 8; i++) {
      const res = await anon.post("/api/v1/auth/login",
        { email: "zeta141five@example.com", password: "wrong-password-1" });
      status = res.status;
      assert.notEqual(status, 429, `attempt ${i + 3}`);
    }
    const denied = await anon.post("/api/v1/auth/login",
      { email: "zeta141five@example.com", password: "wrong-password-1" });
    assert.equal(denied.status, 429, JSON.stringify(denied.json));
    assert.equal(denied.error.code, "RATE_LIMITED");
    assert.deepEqual(Object.keys(denied.error.details ?? {}),
      ["retryAfterSeconds"]);
    assert.ok(denied.error.retryAfterSeconds >= 1);
    assert.ok(denied.error.guidance.en.includes(
      String(denied.error.retryAfterSeconds)));
    assert.ok(!JSON.stringify(denied.json).includes("login:subject"));
    // A different subject from the same IP still reaches the handler
    // (IP bucket is 30, not exhausted).
    const other = await anon.post("/api/v1/auth/login",
      { email: "someone-else@example.com", password: "wrong-password-1" });
    assert.notEqual(other.status, 429);
  } finally { await app.close(); }
});

test("141-145 store adapter: unit stores are hit once per cost unit", async () => {
  let calls = 0;
  const unit = { hit: async () => { calls += 1;
    return { allowed: true, remaining: 9, resetAt: 1000 }; } };
  const adapted = adaptSharedRateLimitStore(unit);
  const res = await adapted.hit("k", { max: 10, windowMs: 1000, now: 0, cost: 3 });
  assert.equal(calls, 3);
  assert.equal(res.allowed, true);
  let costCalls = 0;
  const costAware = { supportsCost: true,
    hit: async (k, o) => { costCalls += 1; assert.equal(o.cost, 3);
      return { allowed: true, remaining: 7, resetAt: 1000 }; } };
  await adaptSharedRateLimitStore(costAware)
    .hit("k", { max: 10, windowMs: 1000, now: 0, cost: 3 });
  assert.equal(costCalls, 1);
});

test("151-160 injected ports: backup verifies; drill stops honestly, then passes", async () => {
  const store = new Map();
  const KEY = Buffer.alloc(32, 7);
  const backupDeps = {
    sourcePort: { snapshot: async () => ({
      database: { content: "dump" },
      files: [{ path: "a.txt", content: "hello" }],
      expectedFileCount: 1 }) },
    storagePort: {
      put: async (k, v) => { store.set(k, Buffer.from(v)); },
      get: async (k) => store.get(k) ?? null,
      delete: async (k) => { store.delete(k); } },
    keyPort: { getKey: async () => ({ keyId: "key-1", key: KEY }) },
  };
  const restorePort = {
    provision: async () => ({ isolated: true, productionSecretsPresent: false }),
    restore: async () => ({ opened: true, migrationVersion: "0042",
      tableCounts: { accounts: 2 }, fileCount: 1 }),
    smoke: async () => ({ loginOk: true, coreScreensOk: true }),
    teardown: async () => ({ deleted: true }),
  };
  // Default backupPort bound to the real backup service.
  const app = await createWiredApp({ loadModuleCode: false,
    rateLimit: false, backupDeps, restoreDrillDeps: { restorePort } });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const admin = await makeUser(base, "zeta141six");
    app.services.rbac.bootstrapPlatformSuperAdmin(admin.id,
      { reason: "steps 141-165 merge test" });
    const run = await admin.client.post("/api/v1/admin/backup/run", {});
    assert.equal(run.status, 201, JSON.stringify(run.json));
    assert.equal(run.data.run.status, "awaiting_verification");
    const verify = await admin.client.post(
      `/api/v1/admin/backup/${run.data.run.id}/verify`, {});
    assert.equal(verify.status, 200, JSON.stringify(verify.json));
    assert.equal(verify.data.verified, true);
    // Verified backup + restore environment, but the backup manifest
    // has no table counts/migration version: honest 409, no drill.
    const drill = await admin.client.post("/api/v1/admin/restore-drills",
      { backupArtifactId: run.data.run.id, environmentId: "drill-merge-b" });
    assert.equal(drill.status, 409, JSON.stringify(drill.json));
    assert.equal(drill.error.code, "BACKUP_MANIFEST_INCOMPLETE");
  } finally { await app.close(); }

  // Fully injected manifest: drill passes end to end (fake ports).
  const app2 = await createWiredApp({ loadModuleCode: false,
    rateLimit: false,
    restoreDrillDeps: {
      restorePort,
      backupPort: { getArtifact: async (id) => id === "backup-merge-1"
        ? { id, verificationStatus: "passed", encrypted: true,
            checksum: "abc123", migrationVersion: "0042",
            tableCounts: { accounts: 2 }, fileCount: 1,
            includesSecretKeys: false }
        : null },
    } });
  try {
    const { port: port2 } = await app2.start(0);
    const base = `http://127.0.0.1:${port2}`;
    const admin = await makeUser(base, "zeta141seven");
    app2.services.rbac.bootstrapPlatformSuperAdmin(admin.id,
      { reason: "steps 141-165 merge test" });
    const drill = await admin.client.post("/api/v1/admin/restore-drills",
      { backupArtifactId: "backup-merge-1", environmentId: "drill-merge-c" });
    assert.equal(drill.status, 201, JSON.stringify(drill.json));
    assert.equal(drill.data.drill.status, "passed");
    const detail = await admin.client.get(
      `/api/v1/admin/restore-drills/${drill.data.drill.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.drill.status, "passed");
  } finally { await app2.close(); }
});

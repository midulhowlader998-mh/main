// Steps 146-150: health, errors, metrics, alerts; screens/API; edge
// cases (no response, flood, source down, repeated alert, stale);
// security (secret leak, fake health, internal detail, member access,
// cross-tenant, rate limit).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createObservabilityService } from "../service.js";
import { createObservabilityRoutes } from "../routes.js";

const admin = { accountId: "admin1", role: "platform_admin", tenantId: null };
const ops = { accountId: "ops1", role: "operations", tenantId: null };
const member = { accountId: "m1", role: "member", tenantId: "tenant-a" };
const opsA = { accountId: "opsA", role: "operations", tenantId: "tenant-a" };
const adminA = { accountId: "adminA", role: "platform_admin", tenantId: "tenant-a" };

function harness(opts = {}) {
  let t = 1_000_000;
  const sent = [];
  const svc = createObservabilityService({
    now: () => t,
    notifyPort: async (a) => { sent.push(a); },
    ...opts,
  });
  return { svc, sent, advance: (ms) => { t += ms; } };
}

// 147 main flow
test("147: probes answer -> health dashboard shows real status", async () => {
  const { svc } = harness();
  svc.registerProbe("search", async () => ({ status: "healthy", latencyMs: 12 }));
  svc.registerProbe("payments", async () => ({ status: "degraded", latencyMs: 900 }));
  await svc.runHealthChecks();
  const h = svc.getHealth(ops);
  assert.equal(h.overall, "degraded");
  assert.equal(h.modules.length, 2);
  assert.equal(h.modules.find((m) => m.module === "search").effectiveStatus, "healthy");
});

test("147: error recorded with type+place, repeats aggregate", () => {
  const { svc } = harness();
  svc.recordError({ module: "search", code: "INDEX_TIMEOUT", location: "search/query" });
  const again = svc.recordError({ module: "search", code: "INDEX_TIMEOUT", location: "search/query" });
  assert.equal(again.count, 2);
  const list = svc.listErrors(admin);
  assert.equal(list.total, 1);
  assert.equal(list.errors[0].count, 2);
});

test("147: metric snapshot appears on dashboard with value", async () => {
  const { svc } = harness();
  await svc.recordMetric({ name: "queue_length", value: 7, module: "search" });
  const h = svc.getHealth(admin);
  assert.equal(h.metrics.length, 1);
  assert.equal(h.metrics[0].value, 7);
  assert.equal(h.metrics[0].stale, false);
});

test("147: alert fires only when a real metric crosses the rule", async () => {
  const { svc, sent } = harness();
  svc.createAlertRule(admin, { metric: "error_count", comparator: "gt", threshold: 10 });
  const below = await svc.recordMetric({ name: "error_count", value: 10 });
  assert.equal(below.alerts.length, 0); assert.equal(sent.length, 0);
  const above = await svc.recordMetric({ name: "error_count", value: 11 });
  assert.equal(above.alerts.length, 1);
  assert.equal(above.alerts[0].deliveryStatus, "sent");
  assert.equal(sent.length, 1); assert.equal(sent[0].value, 11);
});

test("147: no measurement at all -> overall unknown, never healthy", () => {
  const { svc } = harness();
  const h = svc.getHealth(admin);
  assert.equal(h.overall, "unknown"); assert.equal(h.modules.length, 0);
});

test("147: registered but unchecked module is unknown", () => {
  const { svc } = harness();
  svc.registerProbe("search", async () => ({ status: "healthy" }));
  const h = svc.getHealth(admin);
  assert.equal(h.overall, "unknown");
  assert.equal(h.modules[0].effectiveStatus, "unknown");
});

// 148 screens / API
test("148: health route returns screen bn, en locale switches labels", async () => {
  const { svc } = harness();
  svc.registerProbe("search", async () => ({ status: "healthy", latencyMs: 5 }));
  await svc.runHealthChecks();
  const handle = createObservabilityRoutes(svc);
  const bn = await handle({ method: "GET", path: "/api/admin/observability/health", actor: ops });
  assert.equal(bn.status, 200);
  assert.equal(bn.body.screen.label, "সেবার স্বাস্থ্য");
  assert.equal(bn.body.screen.modules[0].statusLabel.label, "চলছে");
  assert.equal(bn.body.screen.minTouchTargetPx, 44);
  const en = await handle({ method: "GET", path: "/api/admin/observability/health",
    actor: ops, query: { locale: "en" } });
  assert.equal(en.body.screen.label, "Service health");
  assert.equal(en.body.screen.modules[0].statusLabel.label, "Healthy");
});

test("148: errors route + honest empty state", async () => {
  const { svc } = harness();
  const handle = createObservabilityRoutes(svc);
  const empty = await handle({ method: "GET", path: "/api/admin/observability/errors", actor: admin });
  assert.equal(empty.body.screen.state, "empty");
  assert.ok(empty.body.screen.emptyNotice.label.length > 0);
  svc.recordError({ module: "wallet", code: "LEDGER_FAIL", location: "wallet/post" });
  const list = await handle({ method: "GET", path: "/api/admin/observability/errors", actor: admin });
  assert.equal(list.body.screen.rows.length, 1);
  assert.equal(list.body.screen.rows[0].code, "LEDGER_FAIL");
});

test("148: POST alerts creates rule 201 with alert screen", async () => {
  const { svc } = harness();
  const handle = createObservabilityRoutes(svc);
  const res = await handle({ method: "POST", path: "/api/admin/observability/alerts",
    actor: admin, body: { metric: "queue_length", comparator: "gte", threshold: 100 } });
  assert.equal(res.status, 201);
  assert.equal(res.body.rule.metric, "queue_length");
  assert.equal(res.body.screen.rows.length, 1);
  assert.equal(res.body.auditStatus, "not_configured"); // honest: no audit port
});

test("148: unknown path 404, wrong method 405, no actor 401", async () => {
  const { svc } = harness();
  const handle = createObservabilityRoutes(svc);
  assert.equal((await handle({ method: "GET", path: "/api/admin/observability/nope", actor: admin })).status, 404);
  assert.equal((await handle({ method: "DELETE", path: "/api/admin/observability/health", actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/admin/observability/health" })).status, 401);
});

// 149 edge cases
test("149: module does not respond -> unknown/no_response, not healthy", async () => {
  const { svc } = harness({ probeTimeoutMs: 20 });
  svc.registerProbe("slow", () => new Promise(() => {}));
  svc.registerProbe("ok", async () => ({ status: "healthy" }));
  await svc.runHealthChecks();
  const h = svc.getHealth(admin);
  const slow = h.modules.find((m) => m.module === "slow");
  assert.equal(slow.effectiveStatus, "unknown"); assert.equal(slow.reason, "no_response");
  assert.equal(h.overall, "unknown");
});

test("149: probe throws or answers nonsense -> unknown", async () => {
  const { svc } = harness();
  svc.registerProbe("boom", async () => { throw new Error("db password=hunter2"); });
  svc.registerProbe("liar", async () => ({ status: "super-healthy" }));
  await svc.runHealthChecks();
  const h = svc.getHealth(admin);
  assert.equal(h.modules.find((m) => m.module === "boom").reason, "probe_failed");
  assert.equal(h.modules.find((m) => m.module === "liar").effectiveStatus, "unknown");
  assert.ok(!JSON.stringify(h).includes("hunter2"));
});

test("149: error flood caps distinct records and counts dropped honestly", () => {
  const { svc } = harness({ maxErrorFingerprints: 3 });
  for (let i = 0; i < 5; i++)
    svc.recordError({ module: "search", code: `E_${i}`, location: "x" });
  const list = svc.listErrors(admin);
  assert.equal(list.total, 3); assert.equal(list.droppedErrors, 2);
  // Existing fingerprint still aggregates during the flood.
  assert.equal(svc.recordError({ module: "search", code: "E_0", location: "x" }).count, 2);
});

test("149: metric source down -> stale metric flagged, health stale=unknown", async () => {
  const { svc, advance } = harness({ staleAfterMs: 60_000 });
  svc.registerProbe("search", async () => ({ status: "healthy" }));
  await svc.runHealthChecks();
  await svc.recordMetric({ name: "queue_length", value: 3 });
  advance(61_000);
  const h = svc.getHealth(admin);
  assert.equal(h.modules[0].stale, true);
  assert.equal(h.modules[0].effectiveStatus, "unknown");
  assert.equal(h.modules[0].lastKnownStatus, "healthy");
  assert.equal(h.overall, "unknown");
  assert.equal(h.metrics[0].stale, true);
});

test("149: repeated alert same cause suppressed until resolved + cooldown", async () => {
  const { svc, sent, advance } = harness();
  svc.createAlertRule(admin, { metric: "error_count", comparator: "gt",
    threshold: 5, cooldownMs: 60_000 });
  await svc.recordMetric({ name: "error_count", value: 9 });
  await svc.recordMetric({ name: "error_count", value: 12 });
  await svc.recordMetric({ name: "error_count", value: 20 });
  assert.equal(sent.length, 1);
  await svc.recordMetric({ name: "error_count", value: 1 }); // resolved
  await svc.recordMetric({ name: "error_count", value: 9 }); // inside cooldown
  assert.equal(sent.length, 1);
  await svc.recordMetric({ name: "error_count", value: 1 });
  advance(61_000);
  await svc.recordMetric({ name: "error_count", value: 9 });
  assert.equal(sent.length, 2);
  const rule = svc.listAlertRules(admin).rules[0];
  assert.equal(rule.fireCount, 2); assert.ok(rule.suppressedCount >= 3);
});

test("149: alert without notify port is not_configured, never claimed sent", async () => {
  const svc = createObservabilityService({ now: () => 1 });
  svc.createAlertRule(admin, { metric: "queue_length", comparator: "gt", threshold: 1 });
  const r = await svc.recordMetric({ name: "queue_length", value: 5 });
  assert.equal(r.alerts[0].deliveryStatus, "not_configured");
});

test("149: notify port failure recorded as failed delivery", async () => {
  const svc = createObservabilityService({ now: () => 1,
    notifyPort: async () => { throw new Error("down"); } });
  svc.createAlertRule(admin, { metric: "queue_length", comparator: "gt", threshold: 1 });
  const r = await svc.recordMetric({ name: "queue_length", value: 5 });
  assert.equal(r.alerts[0].deliveryStatus, "failed");
});

test("149: invalid metric/rule/error inputs rejected, revenue metric refused", async () => {
  const { svc } = harness();
  await assert.rejects(() => svc.recordMetric({ name: "revenue", value: 100 }),
    (e) => e.code === "METRIC_NOT_ALLOWED");
  await assert.rejects(() => svc.recordMetric({ name: "queue_length", value: -1 }),
    (e) => e.code === "VALIDATION_FAILED");
  assert.throws(() => svc.createAlertRule(admin,
    { metric: "customers", comparator: "gt", threshold: 1 }),
    (e) => e.code === "METRIC_NOT_ALLOWED");
  assert.throws(() => svc.recordError({ module: "Bad Module!", code: "X" }),
    (e) => e.code === "VALIDATION_FAILED");
  assert.throws(() => svc.listErrors(admin, { pageSize: 51 }),
    (e) => e.code === "VALIDATION_FAILED");
});

// 150 security
test("150: secrets and personal data never stored in error record", () => {
  const { svc } = harness();
  svc.recordError({ module: "identity", code: "LOGIN_FAIL",
    location: "identity/login?token=abc123",
    message: "user a@b.com password=hunter2 Bearer abc.def.ghi phone +8801712345678",
    context: { password: "hunter2", apiKey: "xyz", statusCode: 500,
      route: "/login?secret=shh" } });
  const out = JSON.stringify(svc.listErrors(admin));
  for (const leak of ["hunter2", "a@b.com", "abc123", "shh", "8801712345678", "xyz"])
    assert.ok(!out.includes(leak), `leaked ${leak}`);
  assert.ok(out.includes("[redacted]"));
});

test("150: fake health cannot be posted; write routes do not exist", async () => {
  const { svc } = harness();
  const handle = createObservabilityRoutes(svc);
  for (const [method, path] of [
    ["POST", "/api/admin/observability/health"],
    ["POST", "/api/admin/observability/errors"],
    ["PUT", "/api/admin/observability/alerts"],
  ]) {
    const res = await handle({ method, path, actor: admin,
      body: { module: "search", status: "healthy" } });
    assert.equal(res.status, 405);
  }
  assert.equal(svc.getHealth(admin).overall, "unknown"); // nothing faked in
});

test("150: member and unknown roles cannot view or create", async () => {
  const { svc } = harness();
  const handle = createObservabilityRoutes(svc);
  for (const actor of [member, { accountId: "x", role: "tenant_owner", tenantId: "tenant-a" }]) {
    assert.equal((await handle({ method: "GET", path: "/api/admin/observability/health", actor })).status, 403);
    assert.equal((await handle({ method: "GET", path: "/api/admin/observability/errors", actor })).status, 403);
    assert.equal((await handle({ method: "POST", path: "/api/admin/observability/alerts",
      actor, body: { metric: "queue_length", comparator: "gt", threshold: 1 } })).status, 403);
  }
});

test("150: operations may view but not create alert rules", () => {
  const { svc } = harness();
  assert.throws(() => svc.createAlertRule(ops,
    { metric: "queue_length", comparator: "gt", threshold: 1 }),
    (e) => e.code === "FORBIDDEN");
  assert.equal(svc.getHealth(ops).overall, "unknown");
});

test("150: cross-tenant errors, metrics and rules are invisible", async () => {
  const { svc } = harness();
  svc.recordError({ module: "search", code: "A_FAIL", tenantId: "tenant-a" });
  svc.recordError({ module: "search", code: "B_FAIL", tenantId: "tenant-b" });
  await svc.recordMetric({ name: "queue_length", value: 1, tenantId: "tenant-b" });
  svc.createAlertRule(adminA, { metric: "queue_length", comparator: "gt", threshold: 5 });
  const listA = svc.listErrors(opsA);
  assert.equal(listA.total, 1); assert.equal(listA.errors[0].code, "A_FAIL");
  assert.equal(svc.getHealth(opsA).metrics.length, 0);
  // Body/query tenant spoofing is ignored: rule scope is the session's.
  const spoof = svc.createAlertRule(adminA,
    { metric: "error_count", comparator: "gt", threshold: 1, tenantId: "tenant-b" });
  assert.equal(spoof.rule.tenantId, "tenant-a");
  const handle = createObservabilityRoutes(svc);
  const viaQuery = await handle({ method: "GET",
    path: "/api/admin/observability/errors", actor: opsA,
    query: { tenantId: "tenant-b" } });
  assert.equal(viaQuery.body.total, 1);
  assert.ok(!JSON.stringify(viaQuery.body).includes("B_FAIL"));
});

test("150: error output carries no stack or internal detail fields", () => {
  const { svc } = harness();
  svc.recordError({ module: "search", code: "QUERY_FAIL", location: "search/query",
    message: "failed", context: { stack: "at /srv/app/db.js:42", statusCode: 500 } });
  const e = svc.listErrors(admin).errors[0];
  assert.deepEqual(Object.keys(e.context), ["statusCode"]);
  assert.ok(!JSON.stringify(e).includes("/srv/"));
});

test("150: read and write rate limits enforced per actor", async () => {
  const { svc } = harness({ readLimitPerMinute: 2, writeLimitPerMinute: 1 });
  svc.getHealth(admin); svc.getHealth(admin);
  assert.throws(() => svc.getHealth(admin), (e) => e.code === "RATE_LIMITED" && e.statusCode === 429);
  svc.createAlertRule(admin, { metric: "queue_length", comparator: "gt", threshold: 1 });
  assert.throws(() => svc.createAlertRule(admin,
    { metric: "queue_length", comparator: "gt", threshold: 2 }),
    (e) => e.code === "RATE_LIMITED");
  assert.equal(svc.getHealth(ops).overall, "unknown"); // other actor unaffected
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LoadTestService } from "../service.js";
import { ERROR_TEXT } from "../errors.js";

const admin = { tenantId: "t1", actorId: "admin1", role: "tenant_admin" };
const member = { tenantId: "t1", actorId: "mem1", role: "member" };
const qa = { tenantId: "t1", actorId: "qa1", role: "qa", staffGrant: true };
const qaNoGrant = { tenantId: "t1", actorId: "qa2", role: "qa" };
const verifier = { tenantId: "t1", actorId: "ver1", role: "verifier", staffGrant: true };
const verifierNoGrant = { tenantId: "t1", actorId: "ver2", role: "verifier" };
const superAdmin = { tenantId: "t1", actorId: "root1", role: "super_admin", staffGrant: true };
const otherTenant = { tenantId: "t2", actorId: "ver9", role: "verifier", staffGrant: true };

const planBody = (over = {}) => ({
  planKey: "checkout-load",
  titleBn: "চেকআউট বোঝা পরীক্ষা", titleEn: "Checkout load test",
  objectiveBn: "চেকআউট সেবা কত বোঝা নিতে পারে তা মাপা",
  objectiveEn: "Measure how much load checkout can carry",
  scenarioBn: "কৃত্রিম ক্রেতা একসঙ্গে চেকআউট করেন",
  scenarioEn: "Synthetic buyers check out concurrently",
  successCriteriaBn: "ভুলের হার ও p95 সীমার মধ্যে থাকে",
  successCriteriaEn: "Error rate and p95 stay within thresholds",
  subjectVersion: "v1", environment: "staging",
  workloadModel: "ramp", targetService: "checkout-api",
  plannedConcurrency: 200, plannedRps: 400,
  plannedDurationSeconds: 600,
  thresholds: { maxErrorRatePct: 1, maxP95Ms: 800, minThroughputRps: 300 },
  ownTenantOnly: true, syntheticDataOnly: true,
  authorizationRef: "auth-ref-1", abortErrorRatePct: 5,
  ...over,
});
const goodRunner = async () => ({
  executed: true, runRef: "run-ref-1", subjectVersion: "v1",
  environment: "staging",
  metrics: { observedConcurrency: 200, observedRps: 380, p95Ms: 500,
    errorRatePct: 0.5, requestsTotal: 10000, errorsTotal: 50 },
});

test("staff grant বাঁধা না থাকলে কর্মী ভূমিকা denied", async () => {
  const s = new LoadTestService({ runnerPort: goodRunner });
  assert.throws(() => s.createPlan(qaNoGrant, planBody()),
    (e) => e.code === "FORBIDDEN");
  s.createPlan(admin, planBody());
  await s.requestRun(admin, "checkout-load", { idempotencyKey: "k1" });
  assert.throws(() => s.checkPlan(qaNoGrant, "checkout-load"),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.approveCapacity(verifierNoGrant, "checkout-load"),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.blockPlan(qaNoGrant, "checkout-load",
    { reason: "কারণ আছে" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(
    { ...superAdmin, staffGrant: false }), (e) => e.code === "FORBIDDEN");
  // সদস্যের গায়ে grant থাকলেও কর্মী ক্ষমতা আসে না
  assert.throws(() => s.approveCapacity(
    { ...member, staffGrant: true }, "checkout-load"),
    (e) => e.code === "FORBIDDEN");
});

test("অন্য ভাড়াটের রেকর্ড সব পথে NOT_FOUND", async () => {
  const s = new LoadTestService({ runnerPort: goodRunner });
  s.createPlan(admin, planBody());
  for (const fn of [
    () => s.getPlan(otherTenant, "checkout-load"),
    () => s.listRuns(otherTenant, "checkout-load"),
    () => s.capacityCheck(otherTenant, "checkout-load"),
    () => s.unprovenReport(otherTenant, "checkout-load"),
    () => s.checkPlan(otherTenant, "checkout-load"),
    () => s.approveCapacity(otherTenant, "checkout-load"),
    () => s.blockPlan(otherTenant, "checkout-load", { reason: "x কারণ" }),
    () => s.withdrawPlan(otherTenant, "checkout-load", { reason: "x কারণ" }),
  ]) assert.throws(fn, (e) => e.code === "NOT_FOUND");
  await assert.rejects(
    s.requestRun({ ...otherTenant, role: "qa" }, "checkout-load",
      { idempotencyKey: "k9" }),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listPlans(otherTenant).total, 0);
});

test("নিজের পরিকল্পনা/চালানো নিজে অনুমোদন নয় (four-eyes)", async () => {
  const s = new LoadTestService({ runnerPort: goodRunner });
  const qaCreator = { ...qa, actorId: "qa1" };
  s.createPlan(qaCreator, planBody());
  await s.requestRun(admin, "checkout-load", { idempotencyKey: "k1" });
  // নির্মাতা qa হলেও verifier ভূমিকায় একই ব্যক্তি অনুমোদন পারে না
  assert.throws(() => s.approveCapacity(
    { tenantId: "t1", actorId: "qa1", role: "verifier",
      staffGrant: true }, "checkout-load"),
    (e) => e.code === "SELF_APPROVAL");
  // চালানো যে চেয়েছে সেও পারে না
  assert.throws(() => s.approveCapacity(
    { tenantId: "t1", actorId: "admin1", role: "verifier",
      staffGrant: true }, "checkout-load"),
    (e) => e.code === "SELF_APPROVAL");
  assert.equal(s.approveCapacity(verifier, "checkout-load").status,
    "capacity_proven");
});

test("দেহে ফলাফল/ধারণক্ষমতা/ঠিকানা ঢোকানো যায় না", () => {
  const s = new LoadTestService();
  for (const extra of [
    { metrics: { observedRps: 9999 } }, { capacityProven: true },
    { capacity: 10000 }, { executed: true }, { status: "capacity_proven" },
    { targetUrl: "https://victim.example" }, { host: "victim.example" },
    { ipAddress: "203.0.113.1" }, { runnerRef: "fake" },
    { tenantId: "t2" }, { role: "super_admin" }, { staffGrant: true },
    { auditChain: true }, { waiver: true },
  ]) assert.throws(() => s.createPlan(admin, planBody(extra)),
    (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(extra));
});

test("মার্কআপ, গোপন তথ্য ও নমুনা লেখা ঢোকে না", () => {
  const s = new LoadTestService();
  assert.throws(() => s.createPlan(admin,
    planBody({ scenarioEn: "<script>alert(1)</script> load scenario" })),
    (e) => e.code === "PLAIN_TEXT_ONLY");
  assert.throws(() => s.createPlan(admin,
    planBody({ objectiveEn: "Measure capacity api_key=abc123 now" })),
    (e) => e.code === "SECRET_IN_PLAN");
  assert.throws(() => s.createPlan(admin,
    planBody({ scenarioBn: "পরে লেখা হবে এমন দৃশ্য বিবরণ এখানে" })),
    (e) => e.code === "PLAN_INSUFFICIENT");
});

test("kill-switch: নতুন কাজ বন্ধ, আটকানো/প্রত্যাহার/কড়া চলবে", async () => {
  const s = new LoadTestService({ runnerPort: goodRunner,
    killSwitch: { isEnabled: (flag) => flag !== "load_test" } });
  assert.equal(s.isFrozen(), true);
  assert.throws(() => s.createPlan(admin, planBody()),
    (e) => e.code === "MODULE_DISABLED");
  const open = new LoadTestService({ runnerPort: goodRunner });
  open.createPlan(admin, planBody());
  await open.requestRun(qa, "checkout-load", { idempotencyKey: "k1" });
  open.approveCapacity(verifier, "checkout-load");
  open.writesEnabled = false;
  await assert.rejects(
    open.requestRun(admin, "checkout-load", { idempotencyKey: "k2" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(open.tightenPlan(qa, "checkout-load",
    { thresholds: { maxP95Ms: 400 } }).status, "blocked");
  assert.equal(open.blockPlan(qa, "checkout-load",
    { reason: "নিরাপত্তা কারণ" }).status, "blocked");
  assert.equal(open.withdrawPlan(admin, "checkout-load",
    { reason: "পরিকল্পনা বাতিল" }).status, "withdrawn");
  // kill-switch নিজে ব্যর্থ হলেও বন্ধই ধরা হয়
  const broken = new LoadTestService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.equal(broken.isFrozen(), true);
});

test("প্রত্যাহার: অনুমোদন তুলে নিলে দাবি থাকে না", async () => {
  const s = new LoadTestService({ runnerPort: goodRunner });
  s.createPlan(admin, planBody());
  await s.requestRun(qa, "checkout-load", { idempotencyKey: "k1" });
  s.approveCapacity(verifier, "checkout-load");
  const revoked = s.revokeApproval(verifier, "checkout-load",
    { reason: "পরিবেশ বদলেছে" });
  assert.equal(revoked.status, "blocked");
  assert.equal(revoked.capacityProven, false);
  assert.equal(revoked.capacityClaim, null);
  assert.throws(() => s.revokeApproval(verifier, "checkout-load",
    { reason: "আবার" }), (e) => e.code === "INVALID_STATE");
});

test("অডিটে মাপ/সূত্র থাকে না; পরিসংখ্যানে গ্রাহক/আয়/পাইলট ০", async () => {
  const s = new LoadTestService({ runnerPort: goodRunner });
  s.createPlan(admin, planBody());
  await s.requestRun(qa, "checkout-load", { idempotencyKey: "k1" });
  const audit = s.auditTrail(superAdmin);
  assert.equal(audit.auditChain, false);
  const text = JSON.stringify(audit);
  assert.ok(!text.includes("run-ref-1"));
  assert.ok(!text.includes("observedRps"));
  const stats = s.stats(superAdmin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.executedRuns, 1);
  assert.equal(stats.capacityUnknown, 1);
});

test("সব ত্রুটি-বার্তা বাংলা ও ইংরেজিতে আছে", () => {
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, code);
    assert.ok(text.en.length > 0, code);
  }
});

test("মাইগ্রেশন: RLS ENABLE+FORCE, তারিখ/সময় কলাম নেই, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_load_test.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_load_test.down.sql", import.meta.url), "utf8");
  for (const table of ["load_test_plans", "load_test_runs",
    "load_test_checks", "load_test_audit"]) {
    assert.ok(sql.includes(
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`), table);
    assert.ok(sql.includes(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
  }
  assert.ok(!/timestamptz|timestamp|_at\s|date\s/i.test(sql));
  assert.ok(sql.includes("capacity_still_unknown"));
  assert.ok(sql.includes("own_tenant_only"));
});

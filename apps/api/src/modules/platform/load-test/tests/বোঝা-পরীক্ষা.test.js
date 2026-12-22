import { test } from "node:test";
import assert from "node:assert/strict";
import { LoadTestService } from "../service.js";
import { createLoadTestRoutes, LOAD_TEST_ROUTES } from "../routes.js";
import { loadTestScreen } from "../screen.js";

const admin = { tenantId: "t1", actorId: "admin1", role: "tenant_admin" };
const member = { tenantId: "t1", actorId: "mem1", role: "member" };
const qa = { tenantId: "t1", actorId: "qa1", role: "qa", staffGrant: true };
const verifier = { tenantId: "t1", actorId: "ver1", role: "verifier", staffGrant: true };
const superAdmin = { tenantId: "t1", actorId: "root1", role: "super_admin", staffGrant: true };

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

test("পরিকল্পনা তৈরি: ধারণক্ষমতা অজানা, চালানো হয়নি", () => {
  const s = new LoadTestService();
  const p = s.createPlan(admin, planBody());
  assert.equal(p.status, "planned");
  assert.equal(p.capacity, "unknown");
  assert.equal(p.capacityProven, false);
  assert.equal(p.capacityClaim, null);
  assert.deepEqual(p.unproven, [{ kind: "never_run" }]);
  assert.equal(p.auditChain, false);
  const again = s.createPlan(admin, planBody());
  assert.equal(again.alreadyExists, true);
  assert.throws(() => s.createPlan(admin,
    planBody({ plannedRps: 500 })), (e) => e.code === "PLAN_EXISTS");
});

test("runner অসংযুক্ত: not_executed, মাপ null, দাবি আটকায়", async () => {
  const s = new LoadTestService();
  s.createPlan(admin, planBody());
  const { run, plan } = await s.requestRun(admin, "checkout-load",
    { idempotencyKey: "k1" });
  assert.equal(run.status, "not_executed");
  assert.equal(run.reason, "runner_unbound");
  assert.equal(run.metrics, null);
  assert.equal(plan.capacity, "unknown");
  assert.equal(plan.unproven[0].kind, "not_executed");
  const check = s.capacityCheck(member, "checkout-load");
  assert.equal(check.capacityProven, false);
  assert.equal(check.capacityClaim, null);
  assert.equal(check.runnerBound, false);
  assert.throws(() => s.approveCapacity(verifier, "checkout-load"),
    (e) => e.code === "CAPACITY_UNPROVEN");
  assert.equal(s.getPlan(member, "checkout-load").status, "blocked");
});

test("একই idempotency চাবিতে দ্বিতীয়বার চালানো হয় না", async () => {
  let calls = 0;
  const s = new LoadTestService({
    runnerPort: async () => { calls++; return goodRunner(); } });
  s.createPlan(admin, planBody());
  const first = await s.requestRun(admin, "checkout-load",
    { idempotencyKey: "k1" });
  const second = await s.requestRun(admin, "checkout-load",
    { idempotencyKey: "k1" });
  assert.equal(calls, 1);
  assert.equal(second.alreadyRun, true);
  assert.equal(second.run.runId, first.run.runId);
});

test("মাপা ফল সীমা পূরণ + স্বতন্ত্র অনুমোদন = মাপা পরিসরে প্রমাণিত", async () => {
  const s = new LoadTestService({ runnerPort: goodRunner });
  s.createPlan(admin, planBody());
  const { run } = await s.requestRun(qa, "checkout-load",
    { idempotencyKey: "k1" });
  assert.equal(run.status, "executed");
  assert.equal(run.verdict, "thresholds_met");
  // অনুমোদনের আগে দাবি নয়
  assert.equal(s.capacityCheck(member, "checkout-load").capacityProven,
    false);
  const checked = s.checkPlan(qa, "checkout-load");
  assert.equal(checked.check.eligible, true);
  const approved = s.approveCapacity(verifier, "checkout-load");
  assert.equal(approved.status, "capacity_proven");
  assert.equal(approved.capacityClaim.measuredRps, 380);
  assert.equal(approved.capacityClaim.scope,
    "measured_only_no_extrapolation");
  assert.equal(approved.capacityStillUnknown, false);
});

test("সীমা পূরণ না হলে blocked, অনুমোদন হয় না", async () => {
  const s = new LoadTestService({ runnerPort: async () => ({
    executed: true, runRef: "run-ref-2", subjectVersion: "v1",
    environment: "staging",
    metrics: { observedConcurrency: 200, observedRps: 380, p95Ms: 2000,
      errorRatePct: 0.5, requestsTotal: 10000, errorsTotal: 50 } }) });
  s.createPlan(admin, planBody());
  const { run, plan } = await s.requestRun(admin, "checkout-load",
    { idempotencyKey: "k1" });
  assert.equal(run.verdict, "thresholds_missed");
  assert.deepEqual(run.misses, ["p95"]);
  assert.equal(plan.status, "blocked");
  assert.equal(plan.unproven[0].kind, "thresholds_missed");
  assert.throws(() => s.approveCapacity(verifier, "checkout-load"),
    (e) => e.code === "CAPACITY_UNPROVEN");
});

test("runner ব্যর্থ/অমিল/অস্বীকার: unknown বা not_executed, সংখ্যা নয়", async () => {
  for (const [port, status, reason] of [
    [async () => { throw new Error("down"); }, "unknown", "runner_failed"],
    [async () => ({ executed: true, runRef: "r1",
      subjectVersion: "v9", environment: "staging",
      metrics: { observedConcurrency: 1, observedRps: 1, p95Ms: 1,
        errorRatePct: 0, requestsTotal: 10, errorsTotal: 0 } }),
      "unknown", "runner_mismatch"],
    [async () => ({ executed: false }), "not_executed", "runner_declined"],
    [async () => ({ aborted: true, runRef: "r2" }), "aborted",
      "runner_aborted"],
  ]) {
    const s = new LoadTestService({ runnerPort: port });
    s.createPlan(admin, planBody());
    const { run, plan } = await s.requestRun(admin, "checkout-load",
      { idempotencyKey: "k1" });
    assert.equal(run.status, status);
    assert.equal(run.reason, reason);
    assert.equal(run.metrics, null);
    assert.equal(plan.capacity, "unknown");
  }
});

test("নিরাপত্তা: বাইরের লক্ষ্য, অতিরিক্ত বোঝা, শর্ত ছাড়া পরিকল্পনা নয়", () => {
  const s = new LoadTestService();
  for (const over of [
    { targetService: "https://example.com" },
    { plannedConcurrency: 99999 },
    { ownTenantOnly: false },
    { syntheticDataOnly: false },
    { authorizationRef: "" },
    { abortErrorRatePct: 0.5 },
    { environment: "production", plannedConcurrency: 501 },
    { environment: "production", plannedRps: 1001 },
  ]) assert.throws(() => s.createPlan(admin, planBody(over)),
    (e) => e.code === "UNSAFE_PLAN", JSON.stringify(over));
  assert.throws(() => s.createPlan(admin,
    planBody({ objectiveBn: "ছোট" })),
    (e) => e.code === "PLAN_INSUFFICIENT");
  assert.throws(() => s.createPlan(admin,
    planBody({ thresholds: { maxErrorRatePct: 1, maxP95Ms: 800,
      minThroughputRps: 999 } })),
    (e) => e.code === "PLAN_INSUFFICIENT");
});

test("শর্তসাপেক্ষ গ্রহণ: সৎ নথি, ধারণক্ষমতা তবু অজানা", async () => {
  const s = new LoadTestService();
  s.createPlan(admin, planBody());
  await s.requestRun(admin, "checkout-load", { idempotencyKey: "k1" });
  const p = s.conditionalAccept(superAdmin, "checkout-load",
    { reason: "জরুরি প্রকাশ, ঝুঁকি লিখিত" });
  assert.equal(p.status, "conditionally_accepted");
  assert.equal(p.capacityProven, false);
  assert.equal(p.capacityStillUnknown, true);
  assert.equal(p.conditional.capacityProven, false);
  assert.equal(s.capacityCheck(member, "checkout-load").capacityProven,
    false);
});

test("কড়া করলে প্রমাণিত পরিকল্পনা আবার আটকায়; শিথিল হয় না", async () => {
  const s = new LoadTestService({ runnerPort: goodRunner });
  s.createPlan(admin, planBody());
  await s.requestRun(qa, "checkout-load", { idempotencyKey: "k1" });
  s.approveCapacity(verifier, "checkout-load");
  assert.throws(() => s.tightenPlan(qa, "checkout-load",
    { thresholds: { maxP95Ms: 900 } }), (e) => e.code === "VALIDATION");
  const tightened = s.tightenPlan(qa, "checkout-load",
    { thresholds: { maxP95Ms: 400 } });
  assert.equal(tightened.status, "blocked");
  assert.equal(tightened.capacityProven, false);
  assert.equal(tightened.capacity, "unknown");
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, অজানা লেবেল সৎ", async () => {
  const s = new LoadTestService();
  s.createPlan(admin, planBody());
  await s.requestRun(admin, "checkout-load", { idempotencyKey: "k1" });
  for (const locale of ["bn", "en"]) {
    const screen = loadTestScreen(s.screenData(member), locale);
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.layout, "mobile_first_cards");
    assert.equal(screen.minTouchTargetPx, 44);
    assert.equal(screen.capacity, "unknown");
    assert.equal(screen.runCards[0].status, "not_executed");
    assert.equal(screen.runCards[0].metrics, null);
    assert.ok(screen.runnerLabel.length > 0);
    assert.equal(screen.live, false);
  }
  const empty = loadTestScreen(
    new LoadTestService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.includes("অজানা"));
});

test("পথ-কারখানা: ১৭ পথ, দেহ থেকে ভূমিকা নয়", async () => {
  assert.equal(LOAD_TEST_ROUTES.length, 17);
  const s = new LoadTestService();
  const handle = createLoadTestRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/platform/load-test/plans", actor: admin,
    body: planBody() });
  assert.equal(created.status, 201);
  const run = await handle({ method: "POST",
    path: "/api/platform/load-test/plans/checkout-load/runs",
    actor: admin, body: { idempotencyKey: "k1" } });
  assert.equal(run.status, 201);
  assert.equal(run.body.run.status, "not_executed");
  const forged = await handle({ method: "POST",
    path: "/api/platform/load-test/plans", actor: member,
    body: planBody({ planKey: "other-plan", role: "super_admin",
      staffGrant: true }) });
  assert.equal(forged.status, 403);
  const screen = await handle({ method: "GET",
    path: "/api/platform/load-test/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET",
    path: "/api/platform/load-test/plans/nope-plan", actor: member });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 0);
  assert.ok(missing.body.error.messages.en.length > 0);
});

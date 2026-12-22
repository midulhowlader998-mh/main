import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RegressionService, regressionScreen, regressionErrorScreen,
  createRegressionRoutes, REGRESSION_ROUTES, errorMessages, ERROR_TEXT,
  GATE_TEXT, REGRESSION_ROLES, SUITE_TIERS, RUN_VERDICTS,
  TRIAGE_CLASSES } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const other = { tenantId: "t2", actorId: "dev9", role: "developer" };
const qa = { tenantId: "t1", actorId: "qa1", role: "qa_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
// নকল রানার: অবস্থা-মানচিত্র থেকে আসল আকারের উত্তর দেয়।
const runnerOf = (map) => ({ run: async ({ cases }) => ({
  results: cases.filter((c) => c.caseId in map)
    .map((c) => ({ caseId: c.caseId, status: map[c.caseId], durationMs: 5 })) }) });
const passAll = { run: async ({ cases }) => ({
  results: cases.map((c) => ({ caseId: c.caseId, status: "passed" })) }) };
function mkSuite(s, tier = "pre_release") {
  const suite = s.createSuite(dev, { subjectId: "sub-1", version: "1.0.0",
    tier, titleBn: "প্রকাশ-পূর্ব দল", titleEn: "Pre-release suite" });
  s.addCase(dev, suite.suiteId, { caseId: "login-flow", titleBn: "লগইন",
    titleEn: "Login", severity: "critical", defectRef: "defect-1" });
  s.addCase(dev, suite.suiteId, { caseId: "pay-flow", titleBn: "পেমেন্ট",
    titleEn: "Payment", severity: "high", defectRef: "defect-2" });
  s.addCase(dev, suite.suiteId, { caseId: "profile-flow",
    titleBn: "প্রোফাইল", titleEn: "Profile", severity: "normal" });
  return suite.suiteId;
}
async function baselined(s) {
  const id = mkSuite(s);
  const run = await s.runSuite(dev, id);
  s.setBaseline(qa, id, { runId: run.runId });
  return { id, run };
}

test("দল ও ক্ষেত্র তৈরি, ত্রুটি-সংযোগের আসল গণনা", () => {
  const s = new RegressionService();
  const id = mkSuite(s);
  const d = s.suiteDetail(dev, id);
  assert.equal(d.caseCount, 3); assert.equal(d.defectLinkedCases, 2);
  assert.equal(d.revision, 4); assert.equal(d.baselineRunId, null);
  const cov = s.defectCoverage(dev, id);
  assert.equal(cov.defectLinkedCases, 2); assert.equal(cov.unlinkedCases, 1);
  assert.equal(cov.links.length, 2);
});

test("একই বিষয়/সংস্করণ/স্তরে দ্বিতীয় দল নয়, দ্বৈত ক্ষেত্র নয়", () => {
  const s = new RegressionService(); const id = mkSuite(s);
  assert.throws(() => s.createSuite(dev, { subjectId: "sub-1",
    version: "1.0.0", tier: "pre_release", titleBn: "x", titleEn: "x" }),
    (e) => e.code === "SUITE_EXISTS");
  assert.throws(() => s.addCase(dev, id, { caseId: "login-flow",
    titleBn: "x", titleEn: "x" }), (e) => e.code === "CASE_EXISTS");
  const core = s.createSuite(dev, { subjectId: "sub-1", version: "1.0.0",
    tier: "core", titleBn: "মূল", titleEn: "Core" });
  assert.equal(core.tier, "core");
});

test("রানার অসংযুক্ত: not_run, গণনা শূন্য-আসল, দরজা বন্ধ", async () => {
  const s = new RegressionService(); const id = mkSuite(s);
  const run = await s.runSuite(dev, id);
  assert.equal(run.verdict, "not_run"); assert.equal(run.runnerBound, false);
  assert.deepEqual(run.counts, { passed: 0, failed: 0, skipped: 0, total: 0 });
  assert.equal(run.caseCount, 3);
  const gate = s.releaseGate(dev, "sub-1", "1.0.0");
  assert.equal(gate.canRelease, false);
});

test("খালি দল চালানো যায় না", async () => {
  const s = new RegressionService();
  const suite = s.createSuite(dev, { subjectId: "sub-1", version: "1.0.0",
    tier: "core", titleBn: "মূল", titleEn: "Core" });
  await assert.rejects(() => s.runSuite(dev, suite.suiteId),
    (e) => e.code === "SUITE_EMPTY");
});

test("সম্পূর্ণ পাস চালনা, ভিত্তিরেখা, দরজা খোলা", async () => {
  const s = new RegressionService({ runner: passAll });
  const { id } = await baselined(s);
  const run2 = await s.runSuite(dev, id);
  assert.equal(run2.verdict, "passed");
  assert.deepEqual(run2.counts, { passed: 3, failed: 0, skipped: 0, total: 3 });
  assert.equal(run2.comparison.counts.newFailures, 0);
  const gate = s.releaseGate(dev, "sub-1", "1.0.0");
  assert.equal(gate.canRelease, true); assert.equal(gate.reason, "passed");
  assert.ok(gate.messages.bn.length > 0 && gate.messages.en.length > 0);
});

test("দরজা fail-closed: দল নেই, ভিত্তিরেখা নেই, চালনা নেই", async () => {
  const s = new RegressionService({ runner: passAll });
  assert.equal(s.releaseGate(dev, "sub-x", "1.0.0").reason, "no_suite");
  const id = mkSuite(s);
  assert.equal(s.releaseGate(dev, "sub-1", "1.0.0").reason, "no_baseline");
  const run = await s.runSuite(dev, id);
  s.setBaseline(qa, id, { runId: run.runId });
  // ভিত্তিরেখার চালনাই সর্বশেষ ও পাস — দরজা খোলা।
  assert.equal(s.releaseGate(dev, "sub-1", "1.0.0").canRelease, true);
});

test("নতুন ব্যর্থতা ভিত্তিরেখার তুলনায় ধরা, দরজা বন্ধ", async () => {
  let map = { "login-flow": "passed", "pay-flow": "passed",
    "profile-flow": "passed" };
  const s = new RegressionService({ runner: { run: async (x) =>
    runnerOf(map).run(x) } });
  const { id } = await baselined(s);
  map = { "login-flow": "failed", "pay-flow": "passed",
    "profile-flow": "passed" };
  const run = await s.runSuite(dev, id);
  assert.equal(run.verdict, "failed");
  assert.deepEqual(run.comparison.newFailures, ["login-flow"]);
  assert.equal(run.comparison.counts.newFailures, 1);
  const gate = s.releaseGate(dev, "sub-1", "1.0.0");
  assert.equal(gate.canRelease, false); assert.equal(gate.reason, "new_failures");
});

test("শ্রেণিবিন্যাস দরজা খোলে না, শুধু নতুন পাস খোলে", async () => {
  let map = { "login-flow": "passed", "pay-flow": "passed",
    "profile-flow": "passed" };
  const s = new RegressionService({ runner: { run: async (x) =>
    runnerOf(map).run(x) } });
  const { id } = await baselined(s);
  map = { "login-flow": "passed", "pay-flow": "failed",
    "profile-flow": "passed" };
  const run = await s.runSuite(dev, id);
  const triaged = s.triageFailure(qa, run.runId,
    { caseId: "pay-flow", classification: "expected_change",
      note: "ইচ্ছাকৃত বদল" });
  assert.equal(triaged.results.find((r) => r.caseId === "pay-flow").triage,
    "expected_change");
  assert.equal(s.releaseGate(dev, "sub-1", "1.0.0").canRelease, false);
  map = { "login-flow": "passed", "pay-flow": "passed",
    "profile-flow": "passed" };
  await s.runSuite(dev, id);
  assert.equal(s.releaseGate(dev, "sub-1", "1.0.0").canRelease, true);
});

test("ব্যর্থ চালনা ভিত্তিরেখা হতে পারে না, ডেভেলপার ভিত্তিরেখা বসাতে পারে না", async () => {
  const s = new RegressionService({ runner: runnerOf(
    { "login-flow": "failed", "pay-flow": "passed",
      "profile-flow": "passed" }) });
  const id = mkSuite(s);
  const run = await s.runSuite(dev, id);
  assert.throws(() => s.setBaseline(qa, id, { runId: run.runId }),
    (e) => e.code === "BASELINE_NOT_ALLOWED");
  const s2 = new RegressionService({ runner: passAll });
  const id2 = mkSuite(s2); const run2 = await s2.runSuite(dev, id2);
  assert.throws(() => s2.setBaseline(dev, id2, { runId: run2.runId }),
    (e) => e.code === "FORBIDDEN");
});

test("রানার নীরব/বিকৃত/অসম্পূর্ণ হলে পাস নয়", async () => {
  for (const runner of [
    { run: async () => { throw new Error("down"); } },
    { run: async () => ({ results: "nope" }) },
    { run: async () => ({ results: [{ caseId: "ghost", status: "passed" }] }) },
    { run: async ({ cases }) => ({ results: cases.map((c) =>
      ({ caseId: c.caseId, status: "passed" }))
      .concat([{ caseId: cases[0].caseId, status: "passed" }]) }) },
  ]) {
    const s = new RegressionService({ runner }); const id = mkSuite(s);
    const run = await s.runSuite(dev, id);
    assert.equal(run.verdict, "runner_error");
    assert.equal(run.counts.total, 0);
  }
  const s = new RegressionService({ runner: runnerOf(
    { "login-flow": "passed", "pay-flow": "passed" }) });
  const id = mkSuite(s);
  const run = await s.runSuite(dev, id);
  assert.equal(run.verdict, "incomplete");
  assert.equal(run.counts.total, 2);
});

test("বাদ-পড়া গুরুতর ক্ষেত্র ও প্রকাশ-পূর্বে যেকোনো skipped ব্যর্থ", async () => {
  const s = new RegressionService({ runner: runnerOf(
    { "login-flow": "skipped", "pay-flow": "passed",
      "profile-flow": "passed" }) });
  const run = await s.runSuite(dev, mkSuite(s));
  assert.equal(run.verdict, "failed"); assert.equal(run.counts.skipped, 1);
  const s2 = new RegressionService({ runner: runnerOf(
    { "login-flow": "passed", "pay-flow": "passed",
      "profile-flow": "skipped" }) });
  const run2 = await s2.runSuite(dev, mkSuite(s2));
  assert.equal(run2.verdict, "failed");
  const s3 = new RegressionService({ runner: runnerOf(
    { "login-flow": "passed", "pay-flow": "passed",
      "profile-flow": "skipped" }) });
  const run3 = await s3.runSuite(dev, mkSuite(s3, "core"));
  assert.equal(run3.verdict, "passed");
});

test("দল বদলালে পুরনো চালনায় দরজা বন্ধ (stale)", async () => {
  const s = new RegressionService({ runner: passAll });
  const { id } = await baselined(s);
  await s.runSuite(dev, id);
  assert.equal(s.releaseGate(dev, "sub-1", "1.0.0").canRelease, true);
  s.addCase(dev, id, { caseId: "new-flow", titleBn: "নতুন",
    titleEn: "New", severity: "normal" });
  const gate = s.releaseGate(dev, "sub-1", "1.0.0");
  assert.equal(gate.canRelease, false); assert.equal(gate.reason, "stale_suite");
});

test("ক্ষেত্র সরানো কারণ ছাড়া নয়, সরালে সংস্করণ বাড়ে", async () => {
  const s = new RegressionService({ runner: passAll });
  const { id } = await baselined(s);
  assert.throws(() => s.removeCase(dev, id, "profile-flow", {}),
    (e) => e.code === "VALIDATION");
  const after = s.removeCase(dev, id, "profile-flow",
    { reason: "প্রবাহ উঠে গেছে" });
  assert.equal(after.caseCount, 2);
  assert.equal(s.releaseGate(dev, "sub-1", "1.0.0").canRelease, false);
});

test("অস্থির ক্ষেত্র তুলনায় ধরা পড়ে", async () => {
  let map = { "login-flow": "passed", "pay-flow": "passed",
    "profile-flow": "passed" };
  const s = new RegressionService({ runner: { run: async (x) =>
    runnerOf(map).run(x) } });
  const { id } = await baselined(s);
  map = { "login-flow": "passed", "pay-flow": "failed",
    "profile-flow": "passed" };
  await s.runSuite(dev, id);
  map = { "login-flow": "passed", "pay-flow": "passed",
    "profile-flow": "passed" };
  const run = await s.runSuite(dev, id);
  assert.deepEqual(run.comparison.flakyCases, ["pay-flow"]);
  assert.equal(run.comparison.counts.flakyCases, 1);
});

test("শ্রেণিবিন্যাস শুধু ব্যর্থ ক্ষেত্রে, নোটে গোপন ছাঁটা", async () => {
  const s = new RegressionService({ runner: runnerOf(
    { "login-flow": "passed", "pay-flow": "failed",
      "profile-flow": "passed" }) });
  const id = mkSuite(s); const run = await s.runSuite(dev, id);
  assert.throws(() => s.triageFailure(qa, run.runId,
    { caseId: "login-flow", classification: "flaky" }),
    (e) => e.code === "TRIAGE_NOT_ALLOWED");
  const secret = "sk-" + "a".repeat(24);
  const out = s.triageFailure(dev, run.runId, { caseId: "pay-flow",
    classification: "product_defect", note: `চাবি ${secret} ফাঁস` });
  assert.ok(!JSON.stringify(out).includes(secret));
  assert.equal(out.results.find((r) => r.caseId === "pay-flow").triagedBy,
    "dev1");
});

test("ভূমিকা: QA দল বানাতে/চালাতে পারে না, অন্য ডেভেলপার দেখে না", async () => {
  const s = new RegressionService({ runner: passAll });
  const id = mkSuite(s);
  assert.throws(() => s.createSuite(qa, { subjectId: "sub-2",
    version: "1.0.0", tier: "core", titleBn: "x", titleEn: "x" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.runSuite(qa, id),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.suiteDetail(dev2, id), (e) => e.code === "NOT_FOUND");
  assert.equal(s.suiteDetail(qa, id).suiteId, id);
  assert.equal(s.listSuites(dev2).total, 0);
  assert.equal(s.listSuites(admin).total, 1);
});

test("অন্য ভাড়াটের দল/চালনা দেখা যায় না", async () => {
  const s = new RegressionService({ runner: passAll });
  const id = mkSuite(s); const run = await s.runSuite(dev, id);
  assert.throws(() => s.suiteDetail(other, id), (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.runDetail(other, run.runId),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.releaseGate(other, "sub-1", "1.0.0").reason, "no_suite");
});

test("idempotency: একই চাবিতে একই দল/চালনা, ভিন্ন অনুরোধে সংঘর্ষ", async () => {
  const s = new RegressionService({ runner: passAll });
  const body = { subjectId: "sub-1", version: "1.0.0", tier: "core",
    titleBn: "মূল", titleEn: "Core", idempotencyKey: "k1" };
  const a = s.createSuite(dev, body);
  const b = s.createSuite(dev, body);
  assert.equal(a.suiteId, b.suiteId); assert.equal(b.duplicate, true);
  assert.throws(() => s.createSuite(dev, { ...body, tier: "extended" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  s.addCase(dev, a.suiteId, { caseId: "c1", titleBn: "x", titleEn: "x" });
  const r1 = await s.runSuite(dev, a.suiteId, { idempotencyKey: "r1" });
  const r2 = await s.runSuite(dev, a.suiteId, { idempotencyKey: "r1" });
  assert.equal(r1.runId, r2.runId); assert.equal(r2.duplicate, true);
  assert.equal(s.listRuns(dev).total, 1);
});

test("লেখা বন্ধ থাকলে ৫০৩, রেকর্ড ছাড়া প্রকাশ নয়", () => {
  const s = new RegressionService({ writesEnabled: false });
  assert.throws(() => s.createSuite(dev, { subjectId: "sub-1",
    version: "1.0.0", tier: "core", titleBn: "x", titleEn: "x" }),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.equal(s.releaseGate(dev, "sub-1", "1.0.0").canRelease, false);
});

test("হার-সীমা পেরোলে ৪২৯", () => {
  const s = new RegressionService({ rateLimit: { limit: 1, windowSec: 60 } });
  s.createSuite(dev, { subjectId: "sub-1", version: "1.0.0", tier: "core",
    titleBn: "x", titleEn: "x" });
  assert.throws(() => s.createSuite(dev, { subjectId: "sub-2",
    version: "1.0.0", tier: "core", titleBn: "x", titleEn: "x" }),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
});

test("পর্দা বাংলা/ইংরেজি, মোবাইল-প্রথম, এক ভাষা-বদল, রানার-অবস্থা সৎ", async () => {
  const s = new RegressionService();
  const id = mkSuite(s); await s.runSuite(dev, id);
  const suites = s.listSuites(dev).suites, runs = s.listRuns(dev).runs;
  const gate = s.releaseGate(dev, "sub-1", "1.0.0");
  for (const loc of ["bn", "en"]) {
    const scr = regressionScreen({ suites, runs, gate,
      runnerBound: false, role: "developer" }, loc);
    assert.equal(scr.locale, loc); assert.equal(scr.layout, "mobile-first");
    assert.equal(scr.languageToggle.count, 1);
    assert.equal(scr.runner.mode, "no_runner");
    assert.ok(scr.runner.stateLabel.length > 0);
    assert.equal(scr.gate.canRelease, false);
    assert.equal(scr.suites.total, 1); assert.equal(scr.runs.total, 1);
    assert.equal(scr.runs.cards[0].counts.total, 0);
  }
  const empty = regressionScreen({}, "bn");
  assert.ok(empty.suites.emptyLabel.length > 0);
  assert.ok(empty.runs.emptyLabel.length > 0);
  const err = regressionErrorScreen("RUNNER_NOT_BOUND", "en");
  assert.equal(err.state, "error"); assert.ok(err.message.length > 0);
});

test("পথ-কারখানা: পুরো প্রবাহ ও ভুল পথ", async () => {
  const s = new RegressionService({ runner: passAll });
  const handle = createRegressionRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/developer/regression/suites", actor: dev,
    body: { subjectId: "sub-1", version: "1.0.0", tier: "pre_release",
      titleBn: "দল", titleEn: "Suite" } });
  assert.equal(created.status, 201);
  const id = created.body.suiteId;
  await handle({ method: "POST",
    path: `/api/developer/regression/suites/${id}/cases`, actor: dev,
    body: { caseId: "c1", titleBn: "x", titleEn: "x",
      severity: "critical", defectRef: "defect-1" } });
  const run = await handle({ method: "POST",
    path: `/api/developer/regression/suites/${id}/run`, actor: dev,
    body: {} });
  assert.equal(run.status, 201); assert.equal(run.body.verdict, "passed");
  const base = await handle({ method: "POST",
    path: `/api/developer/regression/suites/${id}/baseline`, actor: qa,
    body: { runId: run.body.runId } });
  assert.equal(base.status, 200);
  const gate = await handle({ method: "GET",
    path: "/api/developer/regression/subjects/sub-1/1.0.0/release-gate",
    actor: dev });
  assert.equal(gate.body.canRelease, true);
  const scr = await handle({ method: "GET",
    path: "/api/developer/regression/screen", actor: dev,
    query: { locale: "en", subjectId: "sub-1", version: "1.0.0" } });
  assert.equal(scr.body.screen.locale, "en");
  assert.equal(scr.body.screen.gate.canRelease, true);
  const bad = await handle({ method: "DELETE",
    path: "/api/developer/regression/suites", actor: dev });
  assert.equal(bad.status, 405);
  const missing = await handle({ method: "GET", path: "/api/nope",
    actor: dev });
  assert.equal(missing.status, 404);
  assert.equal(REGRESSION_ROUTES.length, 15);
});

test("পরিসংখ্যান আসল গণনা, গ্রাহক/আয়/পাইলট শূন্য", async () => {
  const s = new RegressionService({ runner: passAll });
  const { id } = await baselined(s);
  await s.runSuite(dev, id);
  const st = s.stats(admin);
  assert.equal(st.suites, 1); assert.equal(st.cases, 3);
  assert.equal(st.defectLinkedCases, 2); assert.equal(st.baselines, 1);
  assert.equal(st.runs, 2); assert.equal(st.byVerdict.passed, 2);
  assert.equal(st.failures, 0); assert.equal(st.untriagedFailures, 0);
  assert.deepEqual([st.customers, st.revenue, st.pilot], [0, 0, 0]);
  assert.throws(() => s.stats(dev), (e) => e.code === "FORBIDDEN");
  assert.ok(s.auditTrail(qa).total >= 5);
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
});

test("গণনা-বাঁধাই: ভূমিকা ৩, স্তর ৩, রায় ৫, শ্রেণি ৫, বার্তা দুই ভাষায়", () => {
  assert.equal(REGRESSION_ROLES.length, 3);
  assert.equal(SUITE_TIERS.length, 3);
  assert.equal(RUN_VERDICTS.length, 5);
  assert.equal(TRIAGE_CLASSES.length, 5);
  for (const t of [...Object.values(ERROR_TEXT), ...Object.values(GATE_TEXT)])
    assert.ok(t.bn.length > 0 && t.en.length > 0);
  assert.ok(errorMessages("WHATEVER").bn.length > 0);
});

test("মাইগ্রেশন: টেবিল ৫, RLS জোরপূর্বক, down-এ সব মোছা", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_regression.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_regression.down.sql", import.meta.url), "utf8");
  assert.equal((up.match(/CREATE TABLE/g) ?? []).length, 5);
  assert.equal((up.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((up.match(/CREATE POLICY/g) ?? []).length, 5);
  assert.ok(up.includes("runner_bound OR verdict = 'not_run'"));
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 5);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AutomatedTestingService, createAutomatedTestingRoutes,
  automatedTestingScreen, ERROR_TEXT, GATE_TEXT }
  from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "qa1", role: "qa_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const suiteBody = (over = {}) => ({
  slug: "core-flow", titleBn: "মূল প্রবাহ", titleEn: "Core flow",
  target: { type: "module", ref: "developer-testing" },
  cases: [
    { caseId: "login-ok", titleBn: "লগইন", titleEn: "Login",
      kind: "e2e", critical: true },
    { caseId: "pay-ok", titleBn: "অর্থ", titleEn: "Payment",
      kind: "api", critical: true },
    { caseId: "util-ok", titleBn: "সহায়ক", titleEn: "Utility",
      kind: "unit" },
  ], ...over,
});
const echoRunner = (statusByCase, extra = {}) => ({
  run: async (req) => ({ suiteId: req.suiteId, revision: req.revision,
    commitRef: req.commitRef,
    results: req.cases.map((c) => ({ caseId: c.caseId,
      status: statusByCase[c.caseId] ?? "passed", durationMs: 5 })),
    ...extra }),
});
const code = (fn) => { try { fn(); } catch (e) { return e.code; } };

test("সেট নিবন্ধন ঘোষণামূলক; সংস্করণ ১, কোড চলে না", () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  assert.equal(suite.revision, 1);
  assert.equal(suite.caseCount, 3);
  assert.equal(suite.criticalCount, 2);
  assert.equal(suite.declarativeOnly, true);
  assert.equal(suite.executesCode, false);
  assert.equal(suite.runnerBound, false);
  assert.equal(s.listSuites(dev).total, 1);
});

test("একই slug আবার নয়; ভিন্ন ভাড়াটে চলবে", () => {
  const s = new AutomatedTestingService();
  s.createSuite(dev, suiteBody());
  assert.equal(code(() => s.createSuite(dev, suiteBody())),
    "SUITE_SLUG_TAKEN");
  const other = s.createSuite(
    { tenantId: "t2", actorId: "dev9", role: "developer" }, suiteBody());
  assert.equal(other.slug, "core-flow");
});

test("কমান্ড/কোডসহ সেট বা পরীক্ষা প্রত্যাখ্যান", () => {
  const s = new AutomatedTestingService();
  assert.equal(code(() => s.createSuite(dev,
    suiteBody({ command: "npm test" }))), "FORBIDDEN_FIELD");
  const bad = suiteBody();
  bad.cases = [{ ...bad.cases[0], script: "run.sh" }];
  assert.equal(code(() => s.createSuite(dev, bad)), "FORBIDDEN_FIELD");
  assert.equal(s.listSuites(dev).total, 0);
});

test("দ্বৈত caseId, খালি তালিকা, ভুল ধরন প্রত্যাখ্যান", () => {
  const s = new AutomatedTestingService();
  const dup = suiteBody();
  dup.cases = [dup.cases[0], dup.cases[0]];
  assert.equal(code(() => s.createSuite(dev, dup)), "VALIDATION");
  assert.equal(code(() => s.createSuite(dev, suiteBody({ cases: [] }))),
    "VALIDATION");
  const badKind = suiteBody();
  badKind.cases = [{ ...badKind.cases[0], kind: "manual" }];
  assert.equal(code(() => s.createSuite(dev, badKind)), "VALIDATION");
});

test("হালনাগাদে সংস্করণ বাড়ে; পুরোনো run ছবি ধরে থাকে", async () => {
  const s = new AutomatedTestingService({ runner: echoRunner({}) });
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.equal(run.revision, 1);
  const updated = s.updateSuite(dev, suite.suiteId, suiteBody({
    cases: suiteBody().cases.slice(0, 2) }));
  assert.equal(updated.revision, 2);
  assert.equal(updated.caseCount, 2);
  assert.equal(s.runDetail(dev, run.runId).revision, 1);
  assert.equal(s.runDetail(dev, run.runId).declaredCaseCount, 3);
});

test("runner অসংযুক্ত: run pending, রায়/গণনা/কভারেজ null, দরজা বন্ধ", async () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId, { trigger: "ci" });
  assert.equal(run.status, "pending");
  assert.equal(run.verdict, null);
  assert.equal(run.counts, null);
  assert.equal(run.coverage, null);
  assert.equal(run.coverageState, "unavailable");
  assert.equal(run.reason, "runner_unbound");
  assert.deepEqual(run.missingCaseIds,
    ["login-ok", "pay-ok", "util-ok"]);
  const gate = s.gate(dev, suite.suiteId);
  assert.equal(gate.canMerge, false);
  assert.equal(gate.reason, "run_pending");
  assert.equal(s.coverage(dev, suite.suiteId).coverage, null);
  assert.equal(s.status(dev).runnerState, "unbound");
});

test("run না থাকলে দরজা বন্ধ, কারণ দুই ভাষায়", () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  const gate = s.gate(dev, suite.suiteId);
  assert.equal(gate.canMerge, false);
  assert.equal(gate.reason, "no_run");
  assert.ok(gate.messages.bn && gate.messages.en);
});

test("runner echo পাস: সম্পন্ন, গণনা echo থেকে, দরজা খোলা", async () => {
  const s = new AutomatedTestingService({ runner: echoRunner({}) });
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId,
    { trigger: "ci", commitRef: "abc123" });
  assert.equal(run.status, "completed");
  assert.equal(run.verdict, "passed");
  assert.deepEqual(run.counts,
    { total: 3, passed: 3, failed: 0, error: 0, skipped: 0 });
  assert.equal(run.coverage, null);
  assert.equal(s.gate(dev, suite.suiteId).canMerge, true);
});

test("echo-তে ব্যর্থ থাকলে রায় failed, দরজা বন্ধ", async () => {
  const s = new AutomatedTestingService(
    { runner: echoRunner({ "pay-ok": "failed" }) });
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.equal(run.verdict, "failed");
  assert.equal(run.counts.failed, 1);
  assert.equal(s.gate(dev, suite.suiteId).reason, "run_failed");
});

test("কভারেজ শুধু echo থেকে; শতাংশ গণনা মেলে", async () => {
  const s = new AutomatedTestingService({ runner: echoRunner({},
    { coverage: { covered: 80, total: 100 } }) });
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.deepEqual(run.coverage,
    { covered: 80, total: 100, percent: 80, source: "runner_echo" });
  const cov = s.coverage(dev, suite.suiteId);
  assert.equal(cov.coverageState, "runner_echo");
  assert.equal(cov.coverage.percent, 80);
});

test("আংশিক echo: inconclusive, অনুপস্থিত তালিকা, পাস নয়", async () => {
  const partial = { run: async (req) => ({ results: [
    { caseId: "login-ok", status: "passed" }] }) };
  const s = new AutomatedTestingService({ runner: partial });
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.equal(run.status, "inconclusive");
  assert.equal(run.verdict, "inconclusive");
  assert.equal(run.reason, "results_incomplete");
  assert.deepEqual(run.missingCaseIds, ["pay-ok", "util-ok"]);
  assert.equal(s.gate(dev, suite.suiteId).canMerge, false);
});

test("সব বাদ (skipped) হলে পাস নয়", async () => {
  const s = new AutomatedTestingService({ runner: echoRunner({
    "login-ok": "skipped", "pay-ok": "skipped", "util-ok": "skipped" }) });
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.equal(run.status, "completed");
  assert.equal(run.verdict, "inconclusive");
  assert.equal(run.reason, "all_skipped");
  assert.equal(s.gate(dev, suite.suiteId).canMerge, false);
});

test("বাদসহ পাস: গণনায় বাদ দেখা যায়, রায় পাস", async () => {
  const s = new AutomatedTestingService(
    { runner: echoRunner({ "util-ok": "skipped" }) });
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.equal(run.verdict, "passed");
  assert.equal(run.counts.skipped, 1);
});

test("rerun: নতুন রেকর্ড, attempt বাড়ে, আগের লিংক থাকে", async () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  const first = await s.createRun(dev, suite.suiteId, {});
  const second = await s.rerun(dev, first.runId, {});
  assert.equal(second.attempt, 2);
  assert.equal(second.previousRunId, first.runId);
  assert.equal(second.status, "pending");
  assert.equal(s.listRuns(dev).total, 2);
});

test("অস্থির শনাক্তকরণ আসল গণনা থেকে", async () => {
  let flip = false;
  const runner = { run: async (req) => ({ results: req.cases.map((c) => ({
    caseId: c.caseId,
    status: c.caseId === "pay-ok" && flip ? "failed" : "passed" })) }) };
  const s = new AutomatedTestingService({ runner });
  const suite = s.createSuite(dev, suiteBody());
  await s.createRun(dev, suite.suiteId, {});
  flip = true;
  await s.createRun(dev, suite.suiteId, {});
  flip = false;
  await s.createRun(dev, suite.suiteId, {});
  const report = s.flakyReport(dev, suite.suiteId);
  assert.equal(report.completedRuns, 3);
  assert.equal(report.flakyCount, 1);
  const row = report.cases.find((c) => c.caseId === "pay-ok");
  assert.deepEqual(
    { o: row.observations, p: row.passed, f: row.failed, t: row.transitions },
    { o: 3, p: 2, f: 1, t: 2 });
  assert.equal(row.flaky, true);
  assert.equal(report.cases.find((c) => c.caseId === "login-ok").flaky,
    false);
});

test("pending run অস্থির গণনায় আসে না", async () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  await s.createRun(dev, suite.suiteId, {});
  const report = s.flakyReport(dev, suite.suiteId);
  assert.equal(report.completedRuns, 0);
  assert.equal(report.flakyCount, 0);
  assert.equal(report.cases.length, 0);
});

test("অস্থির থাকলে পাস run-এও দরজা বন্ধ; quarantine-এ খোলে", async () => {
  let flip = false;
  const runner = { run: async (req) => ({ results: req.cases.map((c) => ({
    caseId: c.caseId,
    status: c.caseId === "pay-ok" && flip ? "failed" : "passed" })) }) };
  const s = new AutomatedTestingService({ runner });
  const suite = s.createSuite(dev, suiteBody());
  await s.createRun(dev, suite.suiteId, {});
  flip = true;
  await s.createRun(dev, suite.suiteId, {});
  flip = false;
  await s.createRun(dev, suite.suiteId, {});
  let gate = s.gate(dev, suite.suiteId);
  assert.equal(gate.latestVerdict, "passed");
  assert.equal(gate.canMerge, false);
  assert.equal(gate.reason, "flaky_unquarantined");
  const q = s.quarantine(reviewer, suite.suiteId, "pay-ok",
    { note: "মেরামত চলছে" });
  assert.equal(q.status, "active");
  gate = s.gate(dev, suite.suiteId);
  assert.equal(gate.canMerge, true);
  assert.equal(gate.reason, "passed_with_quarantine");
  s.releaseQuarantine(reviewer, suite.suiteId, "pay-ok", {});
  assert.equal(s.gate(dev, suite.suiteId).canMerge, false);
});

test("quarantined পরীক্ষাও run গণনায় থাকে, লুকানো নয়", async () => {
  let flip = false;
  const runner = { run: async (req) => ({ results: req.cases.map((c) => ({
    caseId: c.caseId,
    status: c.caseId === "pay-ok" && flip ? "failed" : "passed" })) }) };
  const s = new AutomatedTestingService({ runner });
  const suite = s.createSuite(dev, suiteBody());
  await s.createRun(dev, suite.suiteId, {});
  flip = true;
  await s.createRun(dev, suite.suiteId, {});
  s.quarantine(reviewer, suite.suiteId, "pay-ok", { note: "আলাদা" });
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.equal(run.verdict, "failed");
  assert.equal(run.counts.failed, 1);
  assert.equal(s.gate(dev, suite.suiteId).canMerge, false);
});

test("সংরক্ষিত সেট চালানো/বদলানো যায় না", async () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  s.archiveSuite(dev, suite.suiteId);
  await assert.rejects(() => s.createRun(dev, suite.suiteId, {}),
    (e) => e.code === "SUITE_ARCHIVED");
  assert.equal(code(() => s.updateSuite(dev, suite.suiteId, suiteBody())),
    "SUITE_ARCHIVED");
});

test("দ্বৈত জমায় এক রেকর্ড; ভিন্ন দেহে একই চাবি ৪০৯", async () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody({ idempotencyKey: "k1" }));
  const again = s.createSuite(dev, suiteBody({ idempotencyKey: "k1" }));
  assert.equal(again.duplicate, true);
  assert.equal(again.suiteId, suite.suiteId);
  assert.equal(code(() => s.createSuite(dev,
    suiteBody({ slug: "other", idempotencyKey: "k1" }))),
    "IDEMPOTENCY_CONFLICT");
  const run = await s.createRun(dev, suite.suiteId,
    { idempotencyKey: "r1" });
  const runAgain = await s.createRun(dev, suite.suiteId,
    { idempotencyKey: "r1" });
  assert.equal(runAgain.duplicate, true);
  assert.equal(runAgain.runId, run.runId);
  assert.equal(s.listRuns(dev).total, 1);
});

test("পর্দা: মোবাইল-প্রথম, এক ভাষা-বদল, pending সৎ, কভারেজ unavailable", async () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  await s.createRun(dev, suite.suiteId, {});
  const handle = createAutomatedTestingRoutes(s);
  const bn = await handle({ method: "GET",
    path: "/api/developer/testing/screen", actor: dev, query: {} });
  assert.equal(bn.status, 200);
  const screen = bn.body.screen;
  assert.equal(screen.layout, "mobile-first");
  assert.equal(screen.languageToggle.count, 1);
  assert.equal(screen.runner.state, "unbound");
  assert.equal(screen.coverage.state, "unavailable");
  assert.equal(screen.runs.cards[0].verdict, null);
  assert.ok(screen.runs.cards[0].statusLabel.includes("অপেক্ষমাণ"));
  assert.equal(screen.suites.cards[0].canMerge, false);
  const en = await handle({ method: "GET",
    path: "/api/developer/testing/screen", actor: dev,
    query: { locale: "en" } });
  assert.equal(en.body.screen.headline, "Automated testing");
  assert.ok(en.body.screen.runner.stateLabel.includes("No runner"));
});

test("পথ-কারখানা: তৈরি, run, অবস্থা, অজানা পথ", async () => {
  const s = new AutomatedTestingService();
  const handle = createAutomatedTestingRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/developer/testing/suites", actor: dev, body: suiteBody() });
  assert.equal(created.status, 201);
  const run = await handle({ method: "POST",
    path: `/api/developer/testing/suites/${created.body.suiteId}/runs`,
    actor: dev, body: { trigger: "ci" } });
  assert.equal(run.status, 201);
  assert.equal(run.body.status, "pending");
  const status = await handle({ method: "GET",
    path: "/api/developer/testing/status", actor: dev });
  assert.equal(status.body.runnerState, "unbound");
  assert.equal(status.body.byStatus.pending, 1);
  const missing = await handle({ method: "GET",
    path: "/api/developer/testing/nope", actor: dev });
  assert.equal(missing.status, 405);
  assert.ok(missing.body.error.messages.bn);
});

test("সব ত্রুটি ও দরজার বার্তা বাংলা ও ইংরেজিতে", () => {
  for (const table of [ERROR_TEXT, GATE_TEXT])
    for (const [k, v] of Object.entries(table)) {
      assert.ok(v.bn && v.en, k);
    }
});

test("মাইগ্রেশন: RLS জোরপূর্বক, pending-এ রায় নয়, down-এ সব ঝরে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_automated_testing.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_automated_testing.down.sql", import.meta.url),
    "utf8");
  for (const t of ["developer_test_suites", "developer_test_runs",
    "developer_test_results", "developer_test_quarantines",
    "developer_test_audit"]) {
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("status <> 'pending'"));
  assert.ok(sql.includes("verdict <> 'passed'"));
  assert.ok(!/\bcommand\b.*text/i.test(sql));
});

test("সেট বদলালে পুরোনো সংস্করণের পাসে দরজা খোলে না", async () => {
  const s = new AutomatedTestingService({ runner: echoRunner({},
    { coverage: { covered: 9, total: 10 } }) });
  const suite = s.createSuite(dev, suiteBody());
  await s.createRun(dev, suite.suiteId, {});
  assert.equal(s.gate(dev, suite.suiteId).canMerge, true);
  s.updateSuite(dev, suite.suiteId, suiteBody({ titleBn: "নতুন নাম" }));
  const gate = s.gate(dev, suite.suiteId);
  assert.equal(gate.canMerge, false);
  assert.equal(gate.reason, "stale_revision");
  assert.equal(s.coverage(dev, suite.suiteId).coverage, null);
  await s.createRun(dev, suite.suiteId, {});
  assert.equal(s.gate(dev, suite.suiteId).canMerge, true);
});

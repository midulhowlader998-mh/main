import { test } from "node:test";
import assert from "node:assert/strict";
import { AutomatedTestingService, createAutomatedTestingRoutes }
  from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const otherTenant = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "qa1", role: "qa_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const FAKE_SECRET = "sk-" + "a".repeat(24);
const suiteBody = (over = {}) => ({
  slug: "core-flow", titleBn: "মূল প্রবাহ", titleEn: "Core flow",
  target: { type: "module", ref: "developer-testing" },
  cases: [
    { caseId: "login-ok", titleBn: "লগইন", titleEn: "Login", kind: "e2e" },
    { caseId: "pay-ok", titleBn: "অর্থ", titleEn: "Payment", kind: "api" },
  ], ...over,
});
const code = (fn) => { try { fn(); } catch (e) { return e.code; } };

test("দেহে ভাড়াটে/ভূমিকা/রায়/ফল/কভারেজ দাবি করলে প্রত্যাখ্যান", async () => {
  const s = new AutomatedTestingService();
  for (const extra of [
    { tenantId: "t2" }, { role: "super_admin" }, { verdict: "passed" },
    { status: "completed" }, { results: [] },
    { coverage: { covered: 1, total: 1 } }, { canMerge: true },
    { runnerBound: true }, { revision: 9 }, { flaky: false },
  ]) assert.equal(code(() => s.createSuite(dev,
    { ...suiteBody(), ...extra })), "FORBIDDEN_FIELD", JSON.stringify(extra));
  const suite = s.createSuite(dev, suiteBody());
  await assert.rejects(() => s.createRun(dev, suite.suiteId,
    { verdict: "passed" }), (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal(s.listRuns(dev).total, 0);
  assert.equal(s.gate(dev, suite.suiteId).canMerge, false);
});

test("বিপজ্জনক চাবি গভীরে থাকলেও প্রত্যাখ্যান, দূষণ নয়", () => {
  const s = new AutomatedTestingService();
  const body = suiteBody();
  body.cases = [JSON.parse(
    '{"caseId":"x","titleBn":"ক","titleEn":"X","kind":"unit",'
    + '"__proto__":{"polluted":true}}')];
  assert.equal(code(() => s.createSuite(dev, body)), "FORBIDDEN_FIELD");
  assert.equal({}.polluted, undefined);
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটে/ডেভেলপারের কাছে পাওয়া যায় না", async () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  const run = await s.createRun(dev, suite.suiteId, {});
  for (const actor of [dev2, otherTenant]) {
    assert.equal(code(() => s.suiteDetail(actor, suite.suiteId)),
      "NOT_FOUND");
    assert.equal(code(() => s.runDetail(actor, run.runId)), "NOT_FOUND");
    assert.equal(code(() => s.gate(actor, suite.suiteId)), "NOT_FOUND");
    assert.equal(s.listSuites(actor).total, 0);
    assert.equal(s.listRuns(actor).total, 0);
  }
  assert.equal(s.suiteDetail(reviewer, suite.suiteId).slug, "core-flow");
  assert.equal(s.runDetail(admin, run.runId).status, "pending");
});

test("পর্যালোচক/সুপার-অ্যাডমিন সেট বা run বানাতে পারেন না", async () => {
  const s = new AutomatedTestingService();
  const suite = s.createSuite(dev, suiteBody());
  for (const actor of [reviewer, admin]) {
    assert.equal(code(() => s.createSuite(actor,
      suiteBody({ slug: "x-suite" }))), "FORBIDDEN");
    await assert.rejects(() => s.createRun(actor, suite.suiteId, {}),
      (e) => e.code === "FORBIDDEN");
  }
  assert.equal(code(() => s.stats(dev)), "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(dev)), "FORBIDDEN");
  assert.equal(s.stats(admin).customers, 0);
});

test("নিজের অস্থির নিজে quarantine নয়; অস্থির না হলে নয়", async () => {
  let flip = false;
  const runner = { run: async (req) => ({ results: req.cases.map((c) => ({
    caseId: c.caseId,
    status: c.caseId === "pay-ok" && flip ? "failed" : "passed" })) }) };
  const s = new AutomatedTestingService({ runner });
  const suite = s.createSuite(dev, suiteBody());
  assert.equal(code(() => s.quarantine(reviewer, suite.suiteId,
    "pay-ok", { note: "আগে" })), "NOT_FLAKY");
  await s.createRun(dev, suite.suiteId, {});
  flip = true;
  await s.createRun(dev, suite.suiteId, {});
  assert.equal(code(() => s.quarantine(dev, suite.suiteId, "pay-ok",
    { note: "নিজে" })), "FORBIDDEN");
  assert.equal(code(() => s.quarantine(admin, suite.suiteId, "pay-ok",
    { note: "অ্যাডমিন" })), "FORBIDDEN");
  assert.equal(code(() => s.quarantine(reviewer, suite.suiteId,
    "login-ok", { note: "স্থির" })), "NOT_FLAKY");
  s.quarantine(reviewer, suite.suiteId, "pay-ok", { note: "ঠিক আছে" });
  assert.equal(code(() => s.quarantine(reviewer, suite.suiteId,
    "pay-ok", { note: "আবার" })), "ALREADY_QUARANTINED");
});

test("echo গরমিল: অচেনা/দ্বৈত/ভিন্ন সেট/সংস্করণ/commit হলে inconclusive", async () => {
  const echoes = [
    { results: [{ caseId: "login-ok", status: "passed" },
      { caseId: "unknown-case", status: "passed" }] },
    { results: [{ caseId: "login-ok", status: "passed" },
      { caseId: "login-ok", status: "passed" }] },
    { suiteId: "suite_other", results: [
      { caseId: "login-ok", status: "passed" },
      { caseId: "pay-ok", status: "passed" }] },
    { revision: 99, results: [
      { caseId: "login-ok", status: "passed" },
      { caseId: "pay-ok", status: "passed" }] },
    { commitRef: "other-commit", results: [
      { caseId: "login-ok", status: "passed" },
      { caseId: "pay-ok", status: "passed" }] },
    { results: [{ caseId: "login-ok", status: "green" },
      { caseId: "pay-ok", status: "passed" }] },
    { results: [{ caseId: "login-ok", status: "passed" },
      { caseId: "pay-ok", status: "passed" }],
      coverage: { covered: 120, total: 100 } },
  ];
  for (const echo of echoes) {
    const s = new AutomatedTestingService(
      { runner: { run: async () => echo } });
    const suite = s.createSuite(dev, suiteBody());
    const run = await s.createRun(dev, suite.suiteId,
      { commitRef: "abc123" });
    assert.equal(run.status, "inconclusive", JSON.stringify(echo));
    assert.equal(run.verdict, "inconclusive");
    assert.equal(run.coverage, null);
    assert.equal(s.gate(dev, suite.suiteId).canMerge, false);
  }
});

test("runner ব্যতিক্রম/সময়-পেরোনো: inconclusive, ভেতরের বার্তা ফাঁস নয়", async () => {
  const throwing = new AutomatedTestingService({ runner: {
    run: async () => { throw new Error("runner-secret-detail"); } } });
  const suite1 = throwing.createSuite(dev, suiteBody());
  const run1 = await throwing.createRun(dev, suite1.suiteId, {});
  assert.equal(run1.reason, "runner_error");
  assert.ok(!JSON.stringify(run1).includes("runner-secret-detail"));
  const slow = new AutomatedTestingService({ runnerTimeoutMs: 20,
    runner: { run: () => new Promise((res) => setTimeout(
      () => res({ results: [] }), 200)) } });
  const suite2 = slow.createSuite(dev, suiteBody());
  const run2 = await slow.createRun(dev, suite2.suiteId, {});
  assert.equal(run2.reason, "runner_timeout");
  assert.equal(run2.verdict, "inconclusive");
});

test("ব্যর্থতার বার্তা ও quarantine নোটে গোপন মান ছাঁটা", async () => {
  let flip = false;
  const runner = { run: async (req) => ({ results: req.cases.map((c) => ({
    caseId: c.caseId,
    status: c.caseId === "pay-ok" && flip ? "failed" : "passed",
    message: `token ${FAKE_SECRET}` })) }) };
  const s = new AutomatedTestingService({ runner });
  const suite = s.createSuite(dev, suiteBody());
  await s.createRun(dev, suite.suiteId, {});
  flip = true;
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.ok(!JSON.stringify(run).includes(FAKE_SECRET));
  const q = s.quarantine(reviewer, suite.suiteId, "pay-ok",
    { note: `key ${FAKE_SECRET}` });
  assert.ok(!JSON.stringify(q).includes(FAKE_SECRET));
  assert.ok(!JSON.stringify(s.auditTrail(reviewer)).includes(FAKE_SECRET));
});

test("লেখা বন্ধে ৫০৩; রেকর্ড বা পাস দাবি হয় না", async () => {
  const s = new AutomatedTestingService({ writesEnabled: false });
  assert.equal(code(() => s.createSuite(dev, suiteBody())),
    "MODULE_DISABLED");
  const live = new AutomatedTestingService();
  const suite = live.createSuite(dev, suiteBody());
  live.writesEnabled = false;
  await assert.rejects(() => live.createRun(dev, suite.suiteId, {}),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.equal(live.listRuns(dev).total, 0);
  assert.equal(live.gate(dev, suite.suiteId).canMerge, false);
});

test("হার-সীমা ৪২৯; জানালা পেরোলে আবার চলে", async () => {
  let now = 1000000;
  const s = new AutomatedTestingService({ now: () => now,
    rateLimit: { limit: 2, windowSec: 60 } });
  const suite = s.createSuite(dev, suiteBody());
  await s.createRun(dev, suite.suiteId, {});
  await assert.rejects(() => s.createRun(dev, suite.suiteId, {}),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
  now += 61000;
  const run = await s.createRun(dev, suite.suiteId, {});
  assert.equal(run.status, "pending");
});

test("পথে দেহের ভূমিকা দাবি চলে না; অধিবেশনের ভূমিকাই শেষ কথা", async () => {
  const s = new AutomatedTestingService();
  const handle = createAutomatedTestingRoutes(s);
  const suite = s.createSuite(dev, suiteBody());
  const res = await handle({ method: "GET",
    path: "/api/admin/developer/testing/stats", actor: dev,
    body: { role: "super_admin" } });
  assert.equal(res.status, 403);
  const claimRes = await handle({ method: "POST",
    path: `/api/developer/testing/suites/${suite.suiteId}/runs`,
    actor: reviewer, body: { role: "developer" } });
  assert.equal(claimRes.status, 400);
  assert.equal(claimRes.body.error.code, "FORBIDDEN_FIELD");
  const runRes = await handle({ method: "POST",
    path: `/api/developer/testing/suites/${suite.suiteId}/runs`,
    actor: reviewer, body: {} });
  assert.equal(runRes.status, 403);
});

test("শিরোনামে HTML থাকলে পর্দায় escape হয়", async () => {
  const s = new AutomatedTestingService();
  s.createSuite(dev, suiteBody({
    titleBn: "<script>alert(1)</script>", titleEn: "<b>x</b>" }));
  const handle = createAutomatedTestingRoutes(s);
  const res = await handle({ method: "GET",
    path: "/api/developer/testing/screen", actor: dev, query: {} });
  const title = res.body.screen.suites.cards[0].title;
  assert.ok(!title.includes("<script>"));
  assert.ok(title.includes("&lt;script&gt;"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { RegressionService, createRegressionRoutes } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const qa = { tenantId: "t1", actorId: "qa1", role: "qa_reviewer" };
const passAll = { run: async ({ cases }) => ({
  results: cases.map((c) => ({ caseId: c.caseId, status: "passed" })) }) };
function mkSuite(s) {
  const suite = s.createSuite(dev, { subjectId: "sub-1", version: "1.0.0",
    tier: "pre_release", titleBn: "দল", titleEn: "Suite" });
  s.addCase(dev, suite.suiteId, { caseId: "c1", titleBn: "x",
    titleEn: "x", severity: "critical", defectRef: "defect-1" });
  return suite.suiteId;
}

test("দেহ থেকে ভাড়াটে/ভূমিকা/রায়/গণনা/দরজা পাঠানো নিষিদ্ধ", async () => {
  const s = new RegressionService({ runner: passAll });
  for (const f of ["tenantId", "actorId", "role", "verdict", "status",
    "canRelease", "releaseGate", "counts", "passed", "failed", "results",
    "runnerBound", "baselineRunId", "revision", "isAdmin", "comparison"]) {
    assert.throws(() => s.createSuite(dev, { subjectId: "sub-1",
      version: "1.0.0", tier: "core", titleBn: "x", titleEn: "x",
      [f]: "x" }), (e) => e.code === "FORBIDDEN_FIELD", f);
  }
  const id = mkSuite(s);
  await assert.rejects(() => s.runSuite(dev, id, { verdict: "passed" }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal(s.listRuns(dev).total, 0);
});

test("বিপজ্জনক চাবি (__proto__/constructor) প্রত্যাখ্যান", () => {
  const s = new RegressionService();
  const body = JSON.parse('{"subjectId":"sub-1","version":"1.0.0",'
    + '"tier":"core","titleBn":"x","titleEn":"x","__proto__":{"a":1}}');
  assert.throws(() => s.createSuite(dev, body),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal({}.a, undefined);
});

test("অচেনা ভূমিকা ও ভাঙা অভিনেতা নিষিদ্ধ", () => {
  const s = new RegressionService();
  for (const actor of [null, {}, { tenantId: "t1", actorId: "x",
    role: "admin" }, { tenantId: "../t", actorId: "x", role: "developer" }])
    assert.throws(() => s.listSuites(actor), (e) => e.code === "FORBIDDEN");
});

test("রানার সব পাস বানালেও অচেনা/দ্বৈত ক্ষেত্রে runner_error", async () => {
  const s = new RegressionService({ runner: { run: async () => ({
    results: [{ caseId: "c1", status: "passed" },
      { caseId: "c1", status: "passed" }] }) } });
  const run = await s.runSuite(dev, mkSuite(s));
  assert.equal(run.verdict, "runner_error");
  assert.equal(s.releaseGate(dev, "sub-1", "1.0.0").canRelease, false);
});

test("রানার সময়সীমা পেরোলে পাস নয়", async () => {
  const s = new RegressionService({ runnerTimeoutMs: 20,
    runner: { run: () => new Promise((r) => setTimeout(() => r({
      results: [{ caseId: "c1", status: "passed" }] }), 200)) } });
  const run = await s.runSuite(dev, mkSuite(s));
  assert.equal(run.verdict, "runner_error");
});

test("ভিত্তিরেখা অন্য দলের চালনা থেকে নয়", async () => {
  const s = new RegressionService({ runner: passAll });
  const id = mkSuite(s);
  const other = s.createSuite(dev, { subjectId: "sub-2", version: "1.0.0",
    tier: "pre_release", titleBn: "দল", titleEn: "Suite" });
  s.addCase(dev, other.suiteId, { caseId: "c1", titleBn: "x", titleEn: "x" });
  const run = await s.runSuite(dev, other.suiteId);
  assert.throws(() => s.setBaseline(qa, id, { runId: run.runId }),
    (e) => e.code === "NOT_FOUND");
});

test("শিরোনামে গোপন আকার থাকলে ছাঁটা থাকে", () => {
  const s = new RegressionService();
  const secret = "sk-" + "b".repeat(24);
  const suite = s.createSuite(dev, { subjectId: "sub-1", version: "1.0.0",
    tier: "core", titleBn: `দল ${secret}`, titleEn: "Suite" });
  assert.ok(!JSON.stringify(suite).includes(secret));
});

test("পথে দেহের ভূমিকা উপেক্ষিত, অধিবেশনের ভূমিকাই চলে", async () => {
  const s = new RegressionService({ runner: passAll });
  const handle = createRegressionRoutes(s);
  const res = await handle({ method: "POST",
    path: "/api/developer/regression/suites",
    actor: { tenantId: "t1", actorId: "qa1", role: "qa_reviewer" },
    body: { subjectId: "sub-1", version: "1.0.0", tier: "core",
      titleBn: "x", titleEn: "x", role: "super_admin" } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "FORBIDDEN_FIELD");
  assert.equal(s.listSuites(qa).total, 0);
});

test("idempotency শিরোনাম থেকে আসে, পুনরাবৃত্তিতে দ্বিতীয় চালনা নয়", async () => {
  const s = new RegressionService({ runner: passAll });
  const handle = createRegressionRoutes(s);
  const id = mkSuite(s);
  const req = { method: "POST",
    path: `/api/developer/regression/suites/${id}/run`, actor: dev,
    headers: { "idempotency-key": "run-key-1" }, body: {} };
  const a = await handle(req); const b = await handle(req);
  assert.equal(a.body.runId, b.body.runId);
  assert.equal(b.body.duplicate, true);
  assert.equal(s.listRuns(dev).total, 1);
});

// ধাপ ৭২৬–৭৩০ QA কৌশল: মূল প্রবাহের পরীক্ষা। নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { QaStrategyService, QA_STRATEGY_ROUTES,
  createQaStrategyRoutes, qaStrategyScreen, computeCoverage,
  evaluateExitGate, ROLES, PLAN_STATES } from "../index.js";

const qa = { tenantId: "t1", actorId: "qa1", role: "qa" };
const qa2 = { tenantId: "t1", actorId: "qa2", role: "qa" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const reviewer2 = { tenantId: "t1", actorId: "rev2", role: "reviewer" };
const security = { tenantId: "t1", actorId: "sec1", role: "security_reviewer" };
const admin = { tenantId: "t1", actorId: "adm1", role: "super_admin" };
const entryAll = () => ({ flow_inventory: true, role_matrix: true,
  synthetic_data: true, environment_declared: true,
  rollback_declared: true, evidence_rules: true });
const plan = (over = {}) => ({ slug: "checkout-qa",
  titleBn: "চেকআউট পরীক্ষা-পরিকল্পনা", titleEn: "Checkout test plan",
  moduleSlug: "checkout", riskLevel: "high", flows: ["pay"],
  environments: ["ci", "staging"], entryCriteria: entryAll(), ...over });
const KINDS = ["happy", "failure", "edge", "role"];
const LEVELS = ["unit", "api", "e2e", "api"];
function addFullMatrix(svc, slug = "checkout-qa") {
  KINDS.forEach((kind, i) => svc.addCase(qa, slug, {
    caseKey: `case-${kind}`, titleBn: `${kind} ক্ষেত্র`,
    titleEn: `${kind} case`, flow: "pay", kind, level: LEVELS[i],
    locales: ["bn", "en"], viewports: ["mobile", "desktop"],
    rolesTested: ["member", "developer"],
    expectedBn: "প্রত্যাশিত ফল", expectedEn: "Expected result" }));
}
const hash = createHash("sha256").update("evidence").digest("hex");
const port = { verify: async () => ({ verified: true, evidenceHash: hash }) };
function approved(svc) {
  svc.createPlan(qa, plan());
  addFullMatrix(svc);
  svc.submitPlan(qa, "checkout-qa");
  svc.reviewPlan(security, "checkout-qa", { decision: "approved" });
  return svc;
}

test("নীতি: ৫ ভূমিকা, ৬ অবস্থা, ২৪ পথ, আসল তথ্য ও production নিষিদ্ধ", () => {
  const svc = new QaStrategyService();
  const p = svc.policy(qa);
  assert.equal(ROLES.length, 5);
  assert.equal(PLAN_STATES.length, 6);
  assert.equal(QA_STRATEGY_ROUTES.length, 24);
  assert.equal(new Set(QA_STRATEGY_ROUTES).size, 24);
  assert.equal(p.matrixCellsTotal, 16);
  assert.equal(p.realUserDataAllowed, false);
  assert.equal(p.productionEnvironmentAllowed, false);
  assert.equal(p.passWithoutEvidenceAllowed, false);
  assert.equal(p.executionBound, false);
  assert.equal(p.defectPolicy.find((d) => d.severity === "critical").waivable, false);
  assert.equal(p.defectPolicy.find((d) => d.severity === "medium").waivable, true);
});

test("পরিকল্পনা খসড়া থেকে শুরু, ক্ষেত্র অচালিত, ঘোষিত ও চালানো কভারেজ আলাদা", () => {
  const svc = new QaStrategyService();
  const created = svc.createPlan(qa, plan());
  assert.equal(created.state, "draft");
  assert.equal(created.coverage.declared.cellsCovered, 0);
  addFullMatrix(svc);
  const cov = svc.coverage(qa, "checkout-qa").coverage;
  assert.equal(cov.declared.cellsCovered, 16);
  assert.equal(cov.declared.percent, 100);
  assert.equal(cov.complete, true);
  // ঘোষণা পূর্ণ হলেও চালানো শূন্য — সৎ অচালিত অবস্থা।
  assert.equal(cov.executed.executed, 0);
  assert.equal(cov.executed.notExecuted, 4);
  assert.equal(cov.executed.state, "not_executed");
  for (const c of svc.listCases(qa, "checkout-qa").cases)
    assert.equal(c.status, "not_executed");
});

test("আংশিক ম্যাট্রিক্সে ফাঁকা ঘর, স্তর ও প্রবাহ গণনায় দেখায়", () => {
  const svc = new QaStrategyService();
  svc.createPlan(qa, plan({ flows: ["pay", "refund"] }));
  svc.addCase(qa, "checkout-qa", { caseKey: "only-happy",
    titleBn: "শুধু সফল", titleEn: "Only happy", flow: "pay",
    kind: "happy", level: "unit", locales: ["bn"],
    viewports: ["mobile"], rolesTested: ["member"],
    expectedBn: "ফল", expectedEn: "Result" });
  const cov = svc.coverage(qa, "checkout-qa").coverage;
  assert.equal(cov.declared.cellsCovered, 1);
  assert.equal(cov.declared.missingCells.length, 15);
  assert.deepEqual(cov.declared.missingLevels, ["api", "e2e"]);
  assert.deepEqual(cov.declared.missingFlows, ["refund"]);
  assert.equal(cov.complete, false);
});

test("প্রবেশ গেট ও কভারেজ ছাড়া অনুমোদন নয়, নিজের অনুমোদন নয়", () => {
  const svc = new QaStrategyService();
  svc.createPlan(qa, plan({ entryCriteria: { flow_inventory: true } }));
  addFullMatrix(svc);
  svc.submitPlan(qa, "checkout-qa");
  assert.throws(() => svc.reviewPlan(security, "checkout-qa",
    { decision: "approved" }), (e) => e.code === "ENTRY_GATE_NOT_MET");
  const svc2 = new QaStrategyService();
  svc2.createPlan(qa, plan());
  svc2.submitPlan(qa, "checkout-qa");
  assert.throws(() => svc2.reviewPlan(security, "checkout-qa",
    { decision: "approved" }), (e) => e.code === "COVERAGE_INCOMPLETE");
  const svc3 = new QaStrategyService();
  svc3.createPlan(admin, plan());
  addFullMatrix(svc3);
  svc3.submitPlan(admin, "checkout-qa");
  assert.throws(() => svc3.reviewPlan(admin, "checkout-qa",
    { decision: "approved" }), (e) => e.code === "SELF_REVIEW");
});

test("উচ্চ-ঝুঁকিতে সাধারণ পর্যালোচক অনুমোদন পারেন না, নিরাপত্তা-পর্যালোচক পারেন", () => {
  const svc = new QaStrategyService();
  svc.createPlan(qa, plan());
  addFullMatrix(svc);
  svc.submitPlan(qa, "checkout-qa");
  assert.throws(() => svc.reviewPlan(reviewer, "checkout-qa",
    { decision: "approved" }), (e) => e.code === "FORBIDDEN");
  assert.equal(svc.reviewPlan(security, "checkout-qa",
    { decision: "approved" }).state, "approved");
  // অনুমোদনের পর ক্ষেত্র বদলানো যায় না।
  assert.throws(() => svc.addCase(qa, "checkout-qa", {
    caseKey: "late", titleBn: "দেরি", titleEn: "Late", flow: "pay",
    kind: "happy", level: "unit", locales: ["bn"],
    viewports: ["mobile"], rolesTested: ["member"],
    expectedBn: "ফল", expectedEn: "Result" }),
    (e) => e.code === "INVALID_STATE");
});

test("প্রত্যাখ্যানে কারণ লাগে, সংশোধন করে আবার জমা চলে", () => {
  const svc = new QaStrategyService();
  svc.createPlan(qa, plan());
  addFullMatrix(svc);
  svc.submitPlan(qa, "checkout-qa");
  assert.throws(() => svc.reviewPlan(security, "checkout-qa",
    { decision: "rejected" }), (e) => e.code === "REASON_REQUIRED");
  assert.equal(svc.reviewPlan(security, "checkout-qa",
    { decision: "rejected", reason: "প্রবাহ বাকি" }).state, "rejected");
  assert.equal(svc.updatePlan(qa, "checkout-qa",
    { titleBn: "নতুন শিরোনাম" }).state, "draft");
});

test("পোর্ট ছাড়া ফল লেখা সৎ ৫০৩, ক্ষেত্র অচালিতই থাকে", async () => {
  const svc = approved(new QaStrategyService());
  await assert.rejects(() => svc.recordResult(qa, "checkout-qa",
    "case-happy", { result: "passed", evidenceRef: "ci/run-1" }),
    (e) => e.code === "EXECUTION_UNBOUND" && e.status === 503);
  assert.equal(svc.listCases(qa, "checkout-qa").cases[0].status,
    "not_executed");
  assert.equal(svc.gates(qa, "checkout-qa").exitGate.met, false);
});

test("পোর্ট যাচাই করলে পাস লেখা হয়, বিকৃত উত্তরে অবস্থা বদলায় না", async () => {
  const svc = approved(new QaStrategyService({ executionPort: port }));
  const r = await svc.recordResult(qa, "checkout-qa", "case-happy",
    { result: "passed", evidenceRef: "ci/run-1" });
  assert.equal(r.case.status, "passed");
  assert.equal(r.case.lastResult.evidenceHash, hash);
  const bad = approved(new QaStrategyService({
    executionPort: { verify: async () => ({ verified: true }) } }));
  await assert.rejects(() => bad.recordResult(qa, "checkout-qa",
    "case-happy", { result: "passed", evidenceRef: "ci/run-2" }),
    (e) => e.code === "RESULT_UNVERIFIED");
  assert.equal(bad.listCases(qa, "checkout-qa").cases[0].status,
    "not_executed");
});

test("ব্যর্থ বাধ্যতামূলক ক্ষেত্রে সরাসরি ত্রুটি-টিকিট, দ্বৈত নয়", async () => {
  const svc = approved(new QaStrategyService({ executionPort: port }));
  const r1 = await svc.recordResult(qa, "checkout-qa", "case-failure",
    { result: "failed", evidenceRef: "ci/run-3", note: "টাকা কাটা ব্যর্থ" });
  assert.equal(r1.autoDefect.severity, "high");
  assert.equal(r1.autoDefect.state, "open");
  const r2 = await svc.recordResult(qa, "checkout-qa", "case-failure",
    { result: "failed", evidenceRef: "ci/run-4", note: "আবার ব্যর্থ" });
  assert.equal(r2.autoDefect, null);
  assert.equal(svc.listDefects(qa, "checkout-qa").total, 1);
});

test("প্রস্থান গেট: সব বাধ্যতামূলক পাস ও বাধা-ত্রুটি মুক্ত হলেই পূর্ণ", async () => {
  const svc = approved(new QaStrategyService({ executionPort: port }));
  for (const kind of KINDS)
    await svc.recordResult(qa, "checkout-qa", `case-${kind}`,
      { result: "passed", evidenceRef: `ci/${kind}` });
  assert.equal(svc.gates(qa, "checkout-qa").exitGate.met, true);
  const d = svc.createDefect(qa, "checkout-qa", { severity: "high",
    titleBn: "গুরুতর ত্রুটি", titleEn: "Serious defect" }).defect;
  assert.equal(svc.gates(qa, "checkout-qa").exitGate.met, false);
  svc.fixDefect(dev, "checkout-qa", d.defectId, { note: "ঠিক করা হয়েছে" });
  // ঠিক হলেও যাচাই না হলে প্রস্থান আটকায়।
  assert.equal(svc.gates(qa, "checkout-qa").exitGate.met, false);
  svc.verifyDefect(qa2, "checkout-qa", d.defectId, {});
  assert.equal(svc.gates(qa, "checkout-qa").exitGate.met, true);
});

test("সাইন-অফ চার-চোখ: তৈরিকারী ও অনুমোদক পারেন না, তৃতীয় জন পারেন", async () => {
  const svc = approved(new QaStrategyService({ executionPort: port }));
  assert.throws(() => svc.signOffPlan(reviewer, "checkout-qa",
    { note: "সব ঠিক" }), (e) => e.code === "EXIT_GATE_NOT_MET");
  for (const kind of KINDS)
    await svc.recordResult(qa, "checkout-qa", `case-${kind}`,
      { result: "passed", evidenceRef: `ci/${kind}` });
  // অনুমোদক sec1 নিজে সাইন-অফ পারেন না।
  assert.throws(() => svc.signOffPlan(security, "checkout-qa",
    { note: "সব ঠিক" }), (e) => e.code === "FOUR_EYES");
  const done = svc.signOffPlan(reviewer, "checkout-qa",
    { note: "প্রমাণ দেখে সাইন-অফ" });
  assert.equal(done.state, "signed_off");
  assert.equal(done.signOff.signedOffBy, "rev1");
});

test("সাইন-অফের পর critical ত্রুটি এলে সাইন-অফ বাতিল হয়", async () => {
  const svc = approved(new QaStrategyService({ executionPort: port }));
  for (const kind of KINDS)
    await svc.recordResult(qa, "checkout-qa", `case-${kind}`,
      { result: "passed", evidenceRef: `ci/${kind}` });
  svc.signOffPlan(reviewer, "checkout-qa", { note: "সাইন-অফ" });
  const r = svc.createDefect(qa, "checkout-qa", { severity: "critical",
    titleBn: "নতুন গুরুতর ত্রুটি", titleEn: "New critical defect" });
  assert.equal(r.planState, "approved");
  assert.equal(svc.planDetail(qa, "checkout-qa").signOff, null);
  const low = svc.createDefect(qa, "checkout-qa", { severity: "low",
    titleBn: "ছোট ত্রুটি", titleEn: "Small defect" });
  assert.equal(low.planState, "approved");
});

test("ত্রুটি-নীতি: critical/high মওকুফ নয়, medium কারণসহ অন্যের মওকুফ চলে", () => {
  const svc = approved(new QaStrategyService());
  const high = svc.createDefect(qa, "checkout-qa", { severity: "high",
    titleBn: "উচ্চ ত্রুটি", titleEn: "High defect" }).defect;
  assert.throws(() => svc.waiveDefect(reviewer, "checkout-qa",
    high.defectId, { reason: "চলবে" }),
    (e) => e.code === "WAIVER_NOT_ALLOWED");
  const med = svc.createDefect(reviewer, "checkout-qa",
    { severity: "medium", titleBn: "মাঝারি", titleEn: "Medium" }).defect;
  assert.throws(() => svc.waiveDefect(reviewer, "checkout-qa",
    med.defectId, { reason: "নিজের মওকুফ" }),
    (e) => e.code === "FOUR_EYES");
  assert.equal(svc.waiveDefect(reviewer2, "checkout-qa", med.defectId,
    { reason: "ঝুঁকি গ্রহণযোগ্য" }).state, "waived");
});

test("ত্রুটি ঠিককারীর নিজের যাচাই নয়, যাচাই-হওয়া আবার খোলা যায়", () => {
  const svc = approved(new QaStrategyService());
  const d = svc.createDefect(qa, "checkout-qa", { severity: "medium",
    titleBn: "ত্রুটি", titleEn: "Defect" }).defect;
  svc.fixDefect(qa, "checkout-qa", d.defectId, { note: "ঠিক" });
  assert.throws(() => svc.verifyDefect(qa, "checkout-qa", d.defectId, {}),
    (e) => e.code === "SELF_VERIFY");
  svc.verifyDefect(qa2, "checkout-qa", d.defectId, {});
  const reopened = svc.reopenDefect(reviewer, "checkout-qa", d.defectId,
    { reason: "আবার দেখা গেছে" });
  assert.equal(reopened.defect.state, "reopened");
});

test("আসল তথ্য ও production পরিবেশ ঘোষণাতেই বাতিল", () => {
  const svc = new QaStrategyService();
  assert.throws(() => svc.createPlan(qa,
    plan({ dataPolicy: "production_copy" })),
    (e) => e.code === "REAL_DATA_FORBIDDEN");
  assert.throws(() => svc.createPlan(qa,
    plan({ environments: ["production"] })),
    (e) => e.code === "PRODUCTION_ENV_FORBIDDEN");
});

test("দ্বৈত জমা: একই চাবিতে একই পরিকল্পনা, ভিন্ন তথ্যে সংঘর্ষ", () => {
  const svc = new QaStrategyService();
  const body = { ...plan(), idempotencyKey: "key-1" };
  assert.equal(svc.createPlan(qa, body).slug, "checkout-qa");
  assert.equal(svc.createPlan(qa, body).slug, "checkout-qa");
  assert.throws(() => svc.createPlan(qa,
    { ...body, titleEn: "Other title" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  assert.equal(svc.listPlans(qa).total, 1);
});

test("পর্দা: এক ভাষা-বদল, মোবাইল-প্রথম, অচালিত সৎভাবে, বাংলা-ইংরেজি", () => {
  const svc = new QaStrategyService();
  svc.createPlan(qa, plan());
  addFullMatrix(svc);
  const plans = svc.listPlans(qa).plans;
  const bn = qaStrategyScreen({ plans, executionBound: false,
    role: "qa" }, "bn");
  assert.equal(bn.layout, "mobile-first");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.plans.cards[0].declaredCoverage.percent, 100);
  assert.equal(bn.plans.cards[0].executedCoverage.notExecuted, 4);
  assert.match(bn.execution.stateLabel, /যুক্ত নয়/);
  const en = qaStrategyScreen({ plans, executionBound: false,
    role: "reviewer" }, "en");
  assert.equal(en.headline, "QA strategy");
  assert.equal(en.plans.cards[0].canSignOff, false);
  const empty = qaStrategyScreen({ plans: [] }, "bn");
  assert.ok(empty.plans.emptyLabel);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ, ভুল পদ্ধতি ৪০৫, অজানা ৪০৪", async () => {
  const svc = new QaStrategyService({ executionPort: port });
  const handle = createQaStrategyRoutes(svc);
  const call = (method, path, actor = qa, body = {}) =>
    handle({ method, path, actor, body });
  assert.equal((await call("POST", "/api/developer/qa-strategy/plans",
    qa, plan())).status, 201);
  for (const [i, kind] of KINDS.entries())
    assert.equal((await call("POST",
      "/api/developer/qa-strategy/plans/checkout-qa/cases", qa, {
        caseKey: `case-${kind}`, titleBn: "ক্ষেত্র", titleEn: "Case",
        flow: "pay", kind, level: LEVELS[i], locales: ["bn", "en"],
        viewports: ["mobile", "desktop"], rolesTested: ["member"],
        expectedBn: "ফল", expectedEn: "Result" })).status, 201);
  await call("POST", "/api/developer/qa-strategy/plans/checkout-qa/submit");
  assert.equal((await call("POST",
    "/api/developer/qa-strategy/plans/checkout-qa/review", security,
    { decision: "approved" })).status, 200);
  for (const kind of KINDS)
    assert.equal((await call("POST",
      `/api/developer/qa-strategy/plans/checkout-qa/cases/case-${kind}/result`,
      qa, { result: "passed", evidenceRef: `ci/${kind}` })).status, 200);
  const gates = await call("GET",
    "/api/developer/qa-strategy/plans/checkout-qa/gates");
  assert.equal(gates.body.exitGate.met, true);
  assert.equal((await call("POST",
    "/api/developer/qa-strategy/plans/checkout-qa/sign-off", reviewer,
    { note: "সাইন-অফ" })).body.state, "signed_off");
  assert.equal((await call("GET", "/api/developer/qa-strategy/screen"))
    .status, 200);
  assert.equal((await call("DELETE",
    "/api/developer/qa-strategy/plans")).status, 405);
  assert.equal((await call("GET", "/api/unknown")).status, 404);
});

test("মাইগ্রেশন পাঠে: ৫ টেবিলে সারি-নিরাপত্তা, down, প্রমাণ ছাড়া পাসের বাধা", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_qa_strategy.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_qa_strategy.down.sql", import.meta.url), "utf8");
  for (const t of ["developer_qa_plans", "developer_qa_cases",
    "developer_qa_results", "developer_qa_defects",
    "developer_qa_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${t}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.match(sql, /data_policy = 'synthetic_only'/);
  assert.match(sql, /status = 'not_executed'/);
  assert.match(sql, /signed_off_by <> creator_id/);
  assert.match(sql, /severity NOT IN \('critical','high'\)/);
  assert.match(sql, /NOT applied to any live database/);
  assert.doesNotMatch(sql, /evidence_content/);
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০, অচালিত গণনা সৎ", () => {
  const svc = approved(new QaStrategyService());
  const s = svc.stats(admin);
  assert.equal(s.customers, 0);
  assert.equal(s.revenue, 0);
  assert.equal(s.pilot, 0);
  assert.equal(s.casesByStatus.not_executed, 4);
  assert.equal(s.casesByStatus.passed, 0);
  assert.equal(s.executionBound, false);
  assert.equal(s.auditChain, false);
});

test("কভারেজ ও গেটের বিশুদ্ধ হিসাব আলাদাভাবেও মেলে", () => {
  const cov = computeCoverage(
    { riskLevel: "low", flows: ["pay"] },
    [{ kind: "happy", level: "manual", flow: "pay",
      locales: ["bn", "en"], viewports: ["mobile", "desktop"],
      mandatory: true, status: "not_executed" }]);
  assert.equal(cov.declared.cellsCovered, 4);
  assert.deepEqual(cov.declared.missingLevels, []);
  const gate = evaluateExitGate(
    { state: "draft", riskLevel: "low", flows: ["pay"],
      entryCriteria: {} }, [], []);
  assert.equal(gate.met, false);
  assert.ok(gate.reasons.length >= 3);
});

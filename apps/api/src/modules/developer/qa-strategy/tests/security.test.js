// ধাপ ৭৩০ QA কৌশল: Security পরীক্ষা। নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { QaStrategyService, createQaStrategyRoutes,
  qaStrategyScreen } from "../index.js";

const qa = { tenantId: "t1", actorId: "qa1", role: "qa" };
const other = { tenantId: "t2", actorId: "qa9", role: "qa" };
const member = { tenantId: "t1", actorId: "mem1", role: "member" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const security = { tenantId: "t1", actorId: "sec1", role: "security_reviewer" };
const admin = { tenantId: "t1", actorId: "adm1", role: "super_admin" };
const entryAll = () => ({ flow_inventory: true, role_matrix: true,
  synthetic_data: true, environment_declared: true,
  rollback_declared: true, evidence_rules: true });
const plan = (over = {}) => ({ slug: "checkout-qa",
  titleBn: "পরিকল্পনা", titleEn: "Plan", moduleSlug: "checkout",
  riskLevel: "high", flows: ["pay"], environments: ["ci"],
  entryCriteria: entryAll(), ...over });
const hash = createHash("sha256").update("evidence").digest("hex");
const port = { verify: async () => ({ verified: true, evidenceHash: hash }) };
function seeded(svc = new QaStrategyService({ executionPort: port })) {
  svc.createPlan(qa, plan());
  ["happy", "failure", "edge", "role"].forEach((kind, i) =>
    svc.addCase(qa, "checkout-qa", { caseKey: `case-${kind}`,
      titleBn: "ক্ষেত্র", titleEn: "Case", flow: "pay", kind,
      level: ["unit", "api", "e2e", "api"][i], locales: ["bn", "en"],
      viewports: ["mobile", "desktop"], rolesTested: ["member"],
      expectedBn: "ফল", expectedEn: "Result" }));
  svc.submitPlan(qa, "checkout-qa");
  svc.reviewPlan(security, "checkout-qa", { decision: "approved" });
  return svc;
}

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটের পরিকল্পনা নেই বলেই উত্তর", () => {
  const svc = seeded();
  assert.throws(() => svc.planDetail(other, "checkout-qa"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listPlans(other).total, 0);
  assert.throws(() => svc.listDefects(other, "checkout-qa"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.stats({ ...admin, tenantId: "t2" }).plans, 0);
});

test("ভূমিকা বাড়ানো যায় না: সদস্য ও অজানা ভূমিকা বাতিল, QA সাইন-অফ পারেন না", () => {
  const svc = seeded();
  assert.throws(() => svc.policy(member), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.createPlan(member, plan({ slug: "x-plan" })),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.signOffPlan(qa, "checkout-qa",
    { note: "নিজে সাইন" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.auditTrail(reviewer),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.policy({ tenantId: "t1", actorId: "x",
    role: "superadmin" }), (e) => e.code === "FORBIDDEN");
});

test("দেহে অবস্থা, পাস, সাইন-অফ বা ভূমিকার দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new QaStrategyService();
  for (const bad of [{ state: "signed_off" }, { status: "passed" },
    { signedOffBy: "qa1" }, { role: "super_admin" },
    { tenantId: "t2" }, { coverage: 100 }, { executed: true },
    { realUserData: true }, { evidenceContent: "raw" },
    { unknownField: 1 }])
    assert.throws(() => svc.createPlan(qa, { ...plan(), ...bad }),
      (e) => e.code === "FORBIDDEN_FIELD");
  const svc2 = seeded();
  await assert.rejects(() => svc2.recordResult(qa, "checkout-qa",
    "case-happy", { result: "passed", evidenceRef: "ci/1",
      evidenceHash: hash }), (e) => e.code === "FORBIDDEN_FIELD");
});

test("প্রমাণ-নির্দেশে গোপন আকার বাতিল, নোটে গোপন ছাঁটা থাকে", async () => {
  const svc = seeded();
  await assert.rejects(() => svc.recordResult(qa, "checkout-qa",
    "case-happy", { result: "passed",
      evidenceRef: "sk-abcdefghijklmnop1234" }),
    (e) => e.code === "VALIDATION");
  const r = await svc.recordResult(qa, "checkout-qa", "case-failure",
    { result: "failed", evidenceRef: "ci/run-9",
      note: "password: 'supersecretvalue' দেখা গেছে" });
  assert.doesNotMatch(JSON.stringify(r), /supersecretvalue/);
  assert.doesNotMatch(JSON.stringify(svc.listDefects(qa, "checkout-qa")),
    /supersecretvalue/);
});

test("পোর্ট ব্যর্থ বা নীরব হলে পাস লেখা হয় না", async () => {
  for (const badPort of [
    { verify: async () => { throw new Error("down"); } },
    { verify: async () => null },
    { verify: async () => ({ verified: false, evidenceHash: hash }) },
    { verify: async () => ({ verified: true, evidenceHash: "xyz" }) },
  ]) {
    const svc = seeded(new QaStrategyService({ executionPort: badPort }));
    await assert.rejects(() => svc.recordResult(qa, "checkout-qa",
      "case-happy", { result: "passed", evidenceRef: "ci/1" }),
      (e) => e.code === "RESULT_UNVERIFIED");
    assert.equal(svc.coverage(qa, "checkout-qa")
      .coverage.executed.passed, 0);
  }
});

test("লেখা বন্ধে নতুন লেখা ৫০৩, সংরক্ষণাগার ও পুনঃখোলা তবু চলে", () => {
  const svc = seeded();
  const d = svc.createDefect(qa, "checkout-qa", { severity: "medium",
    titleBn: "ত্রুটি", titleEn: "Defect" }).defect;
  svc.fixDefect(qa, "checkout-qa", d.defectId, { note: "ঠিক" });
  svc.writesEnabled = false;
  assert.throws(() => svc.createPlan(qa, plan({ slug: "new-plan" })),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => svc.signOffPlan(reviewer, "checkout-qa",
    { note: "সাইন" }), (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.reopenDefect(reviewer, "checkout-qa", d.defectId,
    { reason: "আবার" }).defect.state, "reopened");
  assert.equal(svc.archivePlan(reviewer, "checkout-qa",
    { reason: "বন্ধ" }).state, "archived");
});

test("kill switch ব্যর্থ হলেও বন্ধ ধরা হয়", () => {
  const svc = new QaStrategyService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.throws(() => svc.createPlan(qa, plan()),
    (e) => e.code === "MODULE_DISABLED");
});

test("হার-সীমা: সীমা পেরোলে ৪২৯", () => {
  const svc = new QaStrategyService({
    rateLimit: { limit: 2, windowSec: 60 } });
  svc.createPlan(qa, plan());
  svc.createPlan(qa, plan({ slug: "second-plan" }));
  assert.throws(() => svc.createPlan(qa, plan({ slug: "third-plan" })),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
});

test("পর্দায় শিরোনামের HTML escape হয়, কাঁচা স্ক্রিপ্ট যায় না", () => {
  const svc = new QaStrategyService();
  svc.createPlan(qa, plan({ titleBn: "<script>alert(1)</script>",
    titleEn: "<b>Plan</b>" }));
  const screen = qaStrategyScreen(
    { plans: svc.listPlans(qa).plans, role: "qa" }, "bn");
  assert.doesNotMatch(screen.plans.cards[0].title, /<script>/);
  assert.match(screen.plans.cards[0].title, /&lt;script&gt;/);
});

test("পথ-স্তরে দেহের ভূমিকা উপেক্ষিত, অধিবেশনের ভূমিকাই চলে", async () => {
  const svc = seeded();
  const handle = createQaStrategyRoutes(svc);
  const r = await handle({ method: "POST",
    path: "/api/developer/qa-strategy/plans/checkout-qa/sign-off",
    actor: qa, body: { note: "সাইন", role: "super_admin" } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "FORBIDDEN");
  assert.ok(r.body.error.messages.bn);
  assert.ok(r.body.error.messages.en);
});

test("অডিটে প্রমাণ-নির্দেশ বা গোপন থাকে না, শুধু কাজের হিসাব", async () => {
  const svc = seeded();
  await svc.recordResult(qa, "checkout-qa", "case-happy",
    { result: "passed", evidenceRef: "ci/secret-run-1" });
  const audit = svc.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  assert.doesNotMatch(JSON.stringify(audit), /secret-run/);
  assert.ok(audit.audit.some((a) => a.action === "case.result"));
});

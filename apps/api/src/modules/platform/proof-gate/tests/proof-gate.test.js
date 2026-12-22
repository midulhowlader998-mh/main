// ধাপ ৭৯৬–৮০০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ProofGateService, PROOF_ROLES, STAFF_ROLES, GATE_STATES,
  EVIDENCE_TYPES, NON_PROOF_TYPES } from "../service.js";
import { proofGateScreen } from "../screen.js";
import { createProofGateRoutes, PROOF_GATE_ROUTES } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const qa = { tenantId: "school-1", actorId: "qa-1", role: "qa", staffGrant: true };
const verifier = { tenantId: "school-1", actorId: "v-1", role: "verifier", staffGrant: true };
const verifier2 = { tenantId: "school-1", actorId: "v-2", role: "verifier", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const def = (over = {}) => ({
  gateKey: "login-flow", titleBn: "লগইন প্রবাহ", titleEn: "Login flow",
  workBn: "আসল হিসাবে লগইন করে ড্যাশবোর্ড পর্যন্ত যাওয়া",
  workEn: "Log in with a real account through to the dashboard",
  outcomeBn: "নিজের তথ্যসহ ড্যাশবোর্ড দেখা যায়",
  outcomeEn: "The dashboard shows the account's own data",
  observedWhereBn: "জীবন্ত পর্দা ও সার্ভার লগ",
  observedWhereEn: "Live screen and server log",
  subjectVersion: "1.2.0",
  requiredEvidenceTypes: ["end_to_end_walk", "count_report"],
  ...over });
const port = async ({ evidenceRef, subjectVersion }) => ({
  verified: true, evidenceRef, subjectVersion,
  verificationRef: `verify:${evidenceRef}` });
const ev = (type, ref, over = {}) => ({
  type, subjectVersion: "1.2.0",
  summaryBn: "শুরু থেকে ফল পর্যন্ত হেঁটে দেখা হয়েছে সৎভাবে",
  summaryEn: "Walked from start to outcome and observed the result",
  evidenceRef: ref, ...over });
async function passedGate(svc) {
  svc.createGate(admin, def());
  await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  await svc.submitEvidence(member, "login-flow",
    ev("count_report", "count:login-1"));
  return svc.passGate(verifier, "login-flow", {});
}

test("গণনা বাঁধা: ভূমিকা ৫, কর্মী ৩, অবস্থা ৫, প্রমাণ-ধরন ৮, অপ্রমাণ ৪, পথ ১৮", () => {
  assert.equal(PROOF_ROLES.length, 5);
  assert.deepEqual([...STAFF_ROLES], ["verifier", "qa", "super_admin"]);
  assert.equal(GATE_STATES.length, 5);
  assert.equal(EVIDENCE_TYPES.length, 8);
  assert.equal(NON_PROOF_TYPES.length, 4);
  assert.equal(PROOF_GATE_ROUTES.length, 18);
  assert.equal(new Set(PROOF_GATE_ROUTES).size, 18);
});

test("পুরো প্রবাহ: সংজ্ঞা, যাচাইকৃত প্রমাণ, স্বতন্ত্র পাস, প্রকাশ অনুমোদিত", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  const gate = svc.createGate(admin, def());
  assert.equal(gate.status, "open");
  assert.equal(gate.releaseAllowed, false);
  assert.equal(gate.unproven.length, 2);
  const first = await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  assert.equal(first.evidence.status, "verified");
  assert.equal(first.gate.releaseAllowed, false);
  await svc.submitEvidence(member, "login-flow",
    ev("count_report", "count:login-1"));
  const check = svc.checkGate(qa, "login-flow", {});
  assert.equal(check.check.eligible, true);
  assert.equal(check.gate.status, "open");
  const passed = svc.passGate(verifier, "login-flow", {});
  assert.equal(passed.status, "passed");
  assert.equal(passed.releaseAllowed, true);
  assert.equal(passed.fullProofStillRequired, false);
  assert.equal(passed.passRecord.passedBy, "v-1");
  assert.equal(svc.passGate(verifier2, "login-flow", {})
    .alreadyPassed, true);
  assert.equal(svc.releaseCheck(member, "login-flow")
    .releaseAllowed, true);
});

test("পোর্ট অসংযুক্ত: প্রমাণ unverified, দরজা fail-closed, পাস নয়", async () => {
  const svc = new ProofGateService();
  svc.createGate(admin, def());
  const sub = await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  assert.equal(sub.evidence.status, "unverified");
  assert.equal(sub.evidence.verificationReason, "port_unbound");
  await svc.submitEvidence(member, "login-flow",
    ev("count_report", "count:login-1"));
  const check = svc.checkGate(qa, "login-flow", {});
  assert.equal(check.check.eligible, false);
  assert.equal(check.gate.status, "blocked");
  code(() => svc.passGate(verifier, "login-flow", {}), "GATE_BLOCKED");
  const report = svc.unprovenReport(member, "login-flow");
  assert.equal(report.releaseAllowed, false);
  assert.ok(report.unproven.some(
    (u) => u.kind === "unverified_evidence"
      && u.reason === "port_unbound"));
  assert.equal(svc.getGate(member, "login-flow")
    .evaluation.evidencePortBound, false);
});

test("পোর্ট অস্বীকার, ব্যর্থতা, অমিল ও সূত্রহীন verified — সব unverified", async () => {
  const cases = [
    async () => ({ verified: false }),
    async () => { throw new Error("down"); },
    async () => ({ verified: true, evidenceRef: "other:ref",
      verificationRef: "verify:x" }),
    async ({ evidenceRef }) => ({ verified: true, evidenceRef }),
  ];
  for (const p of cases) {
    const svc = new ProofGateService({ evidenceVerifierPort: p });
    svc.createGate(admin, def());
    const sub = await svc.submitEvidence(member, "login-flow",
      ev("end_to_end_walk", "walk:login-1"));
    assert.equal(sub.evidence.status, "unverified");
    code(() => svc.passGate(verifier, "login-flow", {}),
      "GATE_BLOCKED");
  }
});

test("ইচ্ছাকৃত অসম্পূর্ণ প্রবাহে দরজা আটকায় ও অপ্রমাণিত তালিকা সৎ", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  svc.createGate(admin, def());
  await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  const check = svc.checkGate(qa, "login-flow", {});
  assert.equal(check.gate.status, "blocked");
  assert.deepEqual(check.check.missingTypes, ["count_report"]);
  assert.throws(() => svc.passGate(verifier, "login-flow", {}),
    (e) => e.code === "GATE_BLOCKED"
      && e.details.missingTypes.includes("count_report"));
  assert.equal(svc.releaseCheck(member, "login-flow")
    .releaseAllowed, false);
});

test("পৃষ্ঠা খোলা, কোড থাকা, সাফল্যের বার্তা প্রমাণ হিসেবে জমাই নয়", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  svc.createGate(admin, def());
  for (const type of NON_PROOF_TYPES)
    await rejects(() => svc.submitEvidence(member, "login-flow",
      ev(type, "walk:x-1")), "EVIDENCE_INSUFFICIENT");
  assert.equal(svc.listEvidence(member, "login-flow").total, 0);
});

test("আসল-ফলের প্রমাণ ছাড়া দরজা সংজ্ঞায়িত হয় না; অসম্পূর্ণ সংজ্ঞাও নয়", () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  code(() => svc.createGate(admin, def({
    requiredEvidenceTypes: ["automated_test", "screenshot"] })),
    "DEFINITION_INSUFFICIENT");
  code(() => svc.createGate(admin, def({ outcomeBn: "হবে" })),
    "DEFINITION_INSUFFICIENT");
  code(() => svc.createGate(admin, def({
    workEn: "TODO describe the work properly later on" })),
    "DEFINITION_INSUFFICIENT");
  code(() => svc.createGate(admin, def({ titleEn: "" })),
    "DEFINITION_INSUFFICIENT");
  assert.equal(svc.listGates(admin).total, 0);
});

test("পুরনো সংস্করণের প্রমাণ গ্রহণ নয়", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  svc.createGate(admin, def());
  await rejects(() => svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:old-1",
      { subjectVersion: "1.1.0" })), "STALE_EVIDENCE");
  assert.equal(svc.listEvidence(member, "login-flow").total, 0);
});

test("নিজের দাবি বা নিজের প্রমাণ নিজে যাচাই নয় (four-eyes)", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  svc.createGate(qa, def());
  await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  await svc.submitEvidence(verifier, "login-flow",
    ev("count_report", "count:login-1"));
  code(() => svc.passGate(verifier, "login-flow", {}),
    "SELF_VERIFICATION");
  assert.equal(svc.passGate(verifier2, "login-flow", {}).status,
    "passed");
  const svc2 = new ProofGateService({ evidenceVerifierPort: port });
  svc2.createGate(superAdmin, def());
  await svc2.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  await svc2.submitEvidence(member, "login-flow",
    ev("count_report", "count:login-1"));
  code(() => svc2.passGate(superAdmin, "login-flow", {}),
    "SELF_VERIFICATION");
});

test("শর্তসাপেক্ষ পাস সৎ নথি: পূর্ণ প্রমাণ বাকি, প্রকাশ নয়, পরে পূর্ণ পাস", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  svc.createGate(admin, def());
  await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  code(() => svc.conditionalPass(superAdmin, "login-flow", {}),
    "REASON_REQUIRED");
  const cond = svc.conditionalPass(superAdmin, "login-flow",
    { reason: "জরুরি সংশোধন, গণনা-প্রতিবেদন বাকি" });
  assert.equal(cond.status, "conditionally_passed");
  assert.equal(cond.releaseAllowed, false);
  assert.equal(cond.fullProofStillRequired, true);
  assert.equal(cond.conditional.releaseProven, false);
  assert.equal(cond.conditional.unproven.length, 1);
  await svc.submitEvidence(member, "login-flow",
    ev("count_report", "count:login-1"));
  assert.equal(svc.getGate(member, "login-flow").status, "open");
  assert.equal(svc.passGate(verifier, "login-flow", {}).status,
    "passed");
});

test("প্রমাণ হারালে পাস করা দরজা আবার আটকায়", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  const passed = await passedGate(svc);
  assert.equal(passed.releaseAllowed, true);
  const lost = svc.markEvidenceLost(qa, "login-flow", "ev-1",
    { reason: "প্রমাণের ফাইল পাওয়া যাচ্ছে না" });
  assert.equal(lost.gate.status, "blocked");
  assert.equal(lost.gate.releaseAllowed, false);
  assert.ok(lost.gate.unproven.some(
    (u) => u.kind === "lost_evidence"));
  assert.equal(svc.markEvidenceLost(qa, "login-flow", "ev-1",
    { reason: "আবার" }).alreadyLost, true);
});

test("কড়া করা: নতুন আবশ্যিক ধরন যোগে পাস আবার আটকায়, বাদ দেওয়ার পথ নেই", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  await passedGate(svc);
  const tight = svc.tightenGate(qa, "login-flow",
    { addRequiredEvidenceTypes: ["security_review"] });
  assert.equal(tight.status, "blocked");
  assert.deepEqual(tight.requiredEvidenceTypes,
    ["end_to_end_walk", "count_report", "security_review"]);
  assert.equal(tight.releaseAllowed, false);
});

test("দ্বৈত জমা একই ফল, একই সূত্রে ভিন্ন বিবরণে সংঘর্ষ, দরজা দ্বৈতও", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  assert.equal(svc.createGate(admin, def()).alreadyExists, false);
  assert.equal(svc.createGate(admin, def()).alreadyExists, true);
  code(() => svc.createGate(admin, def({ titleEn: "Other flow" })),
    "GATE_EXISTS");
  const one = await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  const two = await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  assert.equal(two.alreadySubmitted, true);
  assert.equal(two.evidence.evidenceId, one.evidence.evidenceId);
  await rejects(() => svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1", {
      summaryEn: "A different account of the same walk here" })),
    "EVIDENCE_CONFLICT");
});

test("বন্ধ অবস্থা ও কিল-সুইচ: নতুন কাজ আটকায়, প্রত্যাহার/আটকানো/কড়া চলে", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port,
    killSwitch: { isEnabled: () => false } });
  code(() => svc.createGate(admin, def()), "MODULE_DISABLED");
  const svc2 = new ProofGateService({ evidenceVerifierPort: port });
  await passedGate(svc2);
  svc2.writesEnabled = false;
  await rejects(() => svc2.submitEvidence(member, "login-flow",
    ev("screenshot", "shot:login-1")), "MODULE_DISABLED");
  assert.equal(svc2.revokePass(verifier, "login-flow",
    { reason: "সন্দেহ দেখা দিয়েছে" }).status, "blocked");
  assert.equal(svc2.tightenGate(qa, "login-flow",
    { addRequiredEvidenceTypes: ["qa_review"] }).status, "blocked");
  assert.equal(svc2.withdrawGate(superAdmin, "login-flow",
    { reason: "দাবি প্রত্যাহার" }).status, "withdrawn");
  assert.equal(svc2.releaseCheck(member, "login-flow")
    .releaseAllowed, false);
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, দুই ভাষায় সৎ অবস্থা", async () => {
  const svc = new ProofGateService();
  svc.createGate(admin, def());
  await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  const data = svc.screenData(member, "login-flow");
  const bn = proofGateScreen(data, "bn");
  const en = proofGateScreen(data, "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.live, false);
  assert.equal(bn.title, "লগইন প্রবাহ");
  assert.equal(en.title, "Login flow");
  assert.ok(bn.portLabel.includes("অযাচাইকৃত"));
  assert.ok(en.portLabel.includes("unverified"));
  assert.equal(bn.evidenceCards[0].countsAsProof, false);
  assert.equal(bn.releaseAllowed, false);
  assert.ok(bn.unprovenCards.length >= 2);
  const empty = proofGateScreen(
    new ProofGateService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানায় ৪০৪", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  const handle = createProofGateRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/proof-gate/gates", actor: admin, body: def() });
  assert.equal(created.status, 201);
  const sub = await handle({ method: "POST",
    path: "/api/platform/proof-gate/gates/login-flow/evidence",
    actor: member, body: ev("end_to_end_walk", "walk:login-1") });
  assert.equal(sub.status, 201);
  assert.equal(sub.body.evidence.status, "verified");
  await handle({ method: "POST",
    path: "/api/platform/proof-gate/gates/login-flow/evidence",
    actor: member, body: ev("count_report", "count:login-1") });
  const passed = await handle({ method: "POST",
    path: "/api/platform/proof-gate/gates/login-flow/pass",
    actor: verifier, body: {} });
  assert.equal(passed.body.status, "passed");
  const screen = await handle({ method: "GET",
    path: "/api/platform/proof-gate/screen", actor: member,
    query: { gateKey: "login-flow", locale: "en" } });
  assert.equal(screen.body.screen.headline, "Proof gate");
  assert.equal((await handle({ method: "DELETE",
    path: "/api/platform/proof-gate/gates", actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/elsewhere", actor: admin })).status, 404);
});

test("মাইগ্রেশন পাঠে: ৪ টেবিলে RLS বাধ্যতামূলক, তারিখ/সময় কলাম নেই, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_proof_gate.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_proof_gate.down.sql", import.meta.url), "utf8");
  for (const t of ["proof_gate_gates", "proof_gate_evidence",
    "proof_gate_checks", "proof_gate_audit"]) {
    assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`));
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.ok(!/timestamptz|timestamp|\bdate\b|\btime\b/i.test(
    sql.replace(/--[^\n]*/g, "")));
  assert.ok(sql.includes("passed_by <> created_by"));
  assert.ok(sql.includes("verification_ref IS NOT NULL"));
  assert.ok(sql.includes("full_proof_still_required"));
  assert.ok(sql.includes("NOT applied to any live database"));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; auditChain মিথ্যা ঘোষিত", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  await passedGate(svc);
  const stats = svc.stats(superAdmin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.releaseAllowed, 1);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(superAdmin);
  assert.ok(audit.total >= 4);
  assert.ok(!JSON.stringify(audit).includes("walk:login-1"));
});

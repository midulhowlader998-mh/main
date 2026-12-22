// ধাপ ৮০০ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { ProofGateService } from "../service.js";
import { createProofGateRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "school-1", actorId: "m-2", role: "member" };
const otherTenant = { tenantId: "school-2", actorId: "m-9", role: "member" };
const qa = { tenantId: "school-1", actorId: "qa-1", role: "qa", staffGrant: true };
const verifier = { tenantId: "school-1", actorId: "v-1", role: "verifier", staffGrant: true };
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
async function eligible(svc) {
  svc.createGate(admin, def());
  await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  await svc.submitEvidence(member, "login-flow",
    ev("count_report", "count:login-1"));
}

test("দেহে পরিচয়, অবস্থা, verified, পাস বা ছাড়ের দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "verified", "passed", "releaseAllowed", "contentHash",
    "verifierId", "passedBy", "submittedBy", "onBehalfOf", "waived",
    "auditChain", "isAdmin"])
    code(() => svc.createGate(admin, { ...def(), [field]: "x" }),
      "FORBIDDEN_FIELD");
  svc.createGate(admin, def());
  for (const field of ["verified", "submittedBy", "tenantId", "role",
    "staffGrant", "contentHash"])
    await rejects(() => svc.submitEvidence(member, "login-flow",
      { ...ev("end_to_end_walk", "walk:login-1"), [field]: "x" }),
      "FORBIDDEN_FIELD");
  assert.equal(svc.listEvidence(member, "login-flow").total, 0);
});

test("staff grant বাঁধা না থাকলে কর্মী ভূমিকা denied; সদস্যের grant-এও নয়", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  await eligible(svc);
  for (const actor of [
    { tenantId: "school-1", actorId: "v-9", role: "verifier" },
    { tenantId: "school-1", actorId: "v-9", role: "verifier", staffGrant: "yes" },
    { tenantId: "school-1", actorId: "q-9", role: "qa", staffGrant: false },
    { tenantId: "school-1", actorId: "s-9", role: "super_admin" },
    { tenantId: "school-1", actorId: "m-9", role: "member", staffGrant: true },
    { tenantId: "school-1", actorId: "t-9", role: "tenant_admin", staffGrant: true },
  ]) {
    code(() => svc.passGate(actor, "login-flow", {}), "FORBIDDEN");
    code(() => svc.checkGate(actor, "login-flow", {}), "FORBIDDEN");
  }
  code(() => svc.conditionalPass(
    { tenantId: "school-1", actorId: "s-9", role: "super_admin" },
    "login-flow", { reason: "জরুরি" }), "FORBIDDEN");
  code(() => svc.stats(member), "FORBIDDEN");
  code(() => svc.auditTrail(qa), "FORBIDDEN");
  assert.equal(svc.getGate(member, "login-flow").status, "open");
});

test("ভূমিকা বাড়ানো যায় না: সদস্য দরজা বানায় না, QA পাস দেয় না", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  code(() => svc.createGate(member, def()), "FORBIDDEN");
  await eligible(svc);
  code(() => svc.passGate(qa, "login-flow", {}), "FORBIDDEN");
  code(() => svc.passGate(admin, "login-flow", {}), "FORBIDDEN");
  code(() => svc.conditionalPass(verifier, "login-flow",
    { reason: "জরুরি সংশোধন" }), "FORBIDDEN");
  code(() => svc.listGates(
    { tenantId: "school-1", actorId: "x", role: "root" }), "FORBIDDEN");
  code(() => svc.listGates(null), "FORBIDDEN");
  code(() => svc.listGates(
    { tenantId: "", actorId: "m", role: "member" }), "FORBIDDEN");
});

test("অন্য ভাড়াটের রেকর্ড সব পথে NOT_FOUND, কর্মী হলেও", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  await eligible(svc);
  const outsiders = [otherTenant,
    { tenantId: "school-2", actorId: "v-9", role: "verifier", staffGrant: true },
    { tenantId: "school-2", actorId: "sa-9", role: "super_admin", staffGrant: true }];
  for (const actor of outsiders) {
    code(() => svc.getGate(actor, "login-flow"), "NOT_FOUND");
    code(() => svc.unprovenReport(actor, "login-flow"), "NOT_FOUND");
    code(() => svc.releaseCheck(actor, "login-flow"), "NOT_FOUND");
    code(() => svc.listEvidence(actor, "login-flow"), "NOT_FOUND");
    assert.equal(svc.listGates(actor).total, 0);
  }
  await rejects(() => svc.submitEvidence(otherTenant, "login-flow",
    ev("screenshot", "shot:x-1")), "NOT_FOUND");
  code(() => svc.passGate(outsiders[1], "login-flow", {}), "NOT_FOUND");
});

test("জাল প্রমাণ: অন্যের সূত্র নিজের নামে, গোপন তথ্য, স্ক্রিপ্ট — সব আটকায়", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  svc.createGate(admin, def());
  await svc.submitEvidence(member, "login-flow",
    ev("end_to_end_walk", "walk:login-1"));
  // একই সূত্র ভিন্ন বিবরণে অন্যের নামে চালানো যায় না।
  await rejects(() => svc.submitEvidence(member2, "login-flow",
    ev("end_to_end_walk", "walk:login-1", {
      summaryEn: "Claiming this walk as my own work here" })),
    "EVIDENCE_CONFLICT");
  await rejects(() => svc.submitEvidence(member, "login-flow",
    ev("log_extract", "log:x-1", {
      summaryEn: "Log line shows password=hunter2 in plain text" })),
    "SECRET_IN_EVIDENCE");
  await rejects(() => svc.submitEvidence(member, "login-flow",
    ev("screenshot", "shot:x-1", {
      summaryEn: "<script>alert(1)</script> dashboard shown here" })),
    "PLAIN_TEXT_ONLY");
  await rejects(() => svc.submitEvidence(member, "login-flow",
    ev("screenshot", "https://example.com/shot.png")), "VALIDATION");
  assert.equal(svc.listEvidence(member, "login-flow").total, 1);
});

test("দরজা এড়ানোর পথ নেই: যাচাই ছাড়া পাস, শর্তসাপেক্ষকে পূর্ণ বলা, শিথিল", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  svc.createGate(admin, def());
  code(() => svc.passGate(verifier, "login-flow", {}), "GATE_BLOCKED");
  const cond = svc.conditionalPass(superAdmin, "login-flow",
    { reason: "জরুরি সংশোধন চলছে" });
  assert.equal(cond.releaseAllowed, false);
  code(() => svc.passGate(verifier, "login-flow", {}), "GATE_BLOCKED");
  // কড়া করা ছাড়া আবশ্যিক ধরন কমানোর কোনো পদ্ধতিই নেই।
  assert.equal(typeof svc.loosenGate, "undefined");
  assert.equal(typeof svc.waiveEvidence, "undefined");
  assert.equal(typeof svc.deleteEvidence, "undefined");
  assert.equal(typeof svc.deleteGate, "undefined");
});

test("পথ-স্তরে ভূমিকা/grant দাবি ও অন্য ভাড়াটে ঢোকানো যায় না", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  const handle = createProofGateRoutes(svc);
  await eligible(svc);
  const forged = await handle({ method: "POST",
    path: "/api/platform/proof-gate/gates/login-flow/pass",
    actor: member, body: { role: "verifier", staffGrant: true } });
  assert.equal(forged.status, 403);
  const cross = await handle({ method: "GET",
    path: "/api/platform/proof-gate/gates/login-flow",
    actor: otherTenant, body: { tenantId: "school-1" } });
  assert.equal(cross.status, 404);
  assert.equal(svc.getGate(member, "login-flow").status, "open");
});

test("ত্রুটি-বার্তায় ফাঁস নেই; সব বার্তা বাংলা ও ইংরেজিতে", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  await eligible(svc);
  try {
    svc.getGate(otherTenant, "login-flow");
    assert.fail("should throw");
  } catch (e) {
    const messages = errorMessages(e.code);
    assert.ok(messages.bn.length > 0 && messages.en.length > 0);
    assert.ok(!messages.bn.includes("school-1"));
    assert.ok(!messages.en.includes("walk:login-1"));
  }
  for (const codeName of ["GATE_BLOCKED", "SELF_VERIFICATION",
    "STALE_EVIDENCE", "MODULE_DISABLED"]) {
    const m = errorMessages(codeName);
    assert.ok(m.bn.length > 0 && m.en.length > 0, codeName);
  }
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত; প্রমাণ মুছে পাস বাঁচানো যায় না", async () => {
  const svc = new ProofGateService({ evidenceVerifierPort: port });
  await eligible(svc);
  const view = svc.getGate(member, "login-flow");
  view.evidence[0].status = "lost";
  view.requiredEvidenceTypes.length = 0;
  view.status = "passed";
  const again = svc.getGate(member, "login-flow");
  assert.equal(again.status, "open");
  assert.equal(again.evidence[0].status, "verified");
  assert.equal(again.requiredEvidenceTypes.length, 2);
  svc.passGate(verifier, "login-flow", {});
  // পাসের পর নতুন প্রমাণ জমা বা অবস্থা বদলানো যায় না; শুধু
  // প্রত্যাহার/হারানো/কড়া — সবই দরজা বন্ধের দিকে।
  await rejects(() => svc.submitEvidence(member, "login-flow",
    ev("screenshot", "shot:login-1")), "INVALID_STATE");
});

// ধাপ ৯৮১–৯৮৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CrowdfundingGateService, CROWDFUNDING_GATE_ROLES,
  REVIEW_STATES, CONCLUSION_CODES, PAYMENT_READINESS_STATES,
  CONDITION_STATES, DECISIONS, GATE_CONDITIONS }
  from "../service.js";
import { crowdfundingGateScreen } from "../screen.js";
import { createCrowdfundingGateRoutes, CROWDFUNDING_GATE_ROUTES }
  from "../routes.js";

const admin = { tenantId: "plat-1", actorId: "ta-1", role: "tenant_admin" };
const admin2 = { tenantId: "plat-1", actorId: "ta-2", role: "tenant_admin" };
const editor = { tenantId: "plat-1", actorId: "ed-1", role: "editor" };
const member = { tenantId: "plat-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "plat-1", actorId: "m-2", role: "member" };
const otherTenant = { tenantId: "plat-2", actorId: "ta-9", role: "tenant_admin" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const reviewBody = (over = {}) => ({
  reviewId: "bd-review-1",
  titleBn: "বাংলাদেশে ক্রাউডফান্ডিং আইনি পর্যালোচনা",
  titleEn: "Crowdfunding legal review for Bangladesh",
  jurisdictionLabel: "Bangladesh",
  reviewerLabel: "বাইরের আইনি পর্যালোচক (লেবেল)",
  scopeBn: "অনুমতি, অর্থ ধরে রাখা ও ফেরতের শর্ত পর্যালোচনা।",
  scopeEn: "Review of permission, escrow and refund conditions.",
  escrowRulesBn: "অর্থ আলাদা হিসাবে ধরে রাখা হবে এবং শর্ত পূরণ না হলে ছাড়া হবে না।",
  escrowRulesEn: "Funds are held separately and released only when conditions are met.",
  refundRulesBn: "লক্ষ্য পূরণ না হলে পুরো অর্থ একই পথে ফেরত দেওয়া হবে, ফি কাটা হবে না।",
  refundRulesEn: "If the goal is not met, the full amount is refunded by the same path with no fee deducted.",
  feeDisclosureBn: "সব ফি ও কর আগেই প্রকাশ করা হবে।",
  feeDisclosureEn: "All fees and taxes are disclosed in advance.",
  ...over });
const legalPort = async ({ reviewId, jurisdictionLabel, contentDigest }) => ({
  decision: "verified", conclusionCode: "permitted_with_conditions",
  verificationRef: `legal:${reviewId}`, reviewId, jurisdictionLabel,
  contentDigest });
const paymentPort = async ({ reviewId, escrowDigest }) => ({
  ready: true, paymentRef: `escrow:${reviewId}`, reviewId, escrowDigest });
const MANUAL = GATE_CONDITIONS.filter((c) => !c.derived).map((c) => c.key);
async function readyReview(svc) {
  svc.createReview(admin, reviewBody());
  await svc.submitLegalVerification(editor, "bd-review-1");
  await svc.checkPaymentReadiness(editor, "bd-review-1");
  for (const key of MANUAL)
    svc.patchCondition(editor, key, { reviewId: "bd-review-1",
      metStatus: "met", evidenceRef: `evidence:${key}`,
      noteBn: "প্রমাণ যাচাই করা হয়েছে।",
      noteEn: "Evidence has been checked.", expectedRevision: 1 });
  return svc.getReview(admin, "bd-review-1").review;
}
async function openGate(svc) {
  const review = await readyReview(svc);
  return svc.decide(admin2, { reviewId: "bd-review-1",
    decision: "open",
    rationaleBn: "সব শর্ত পূরণ ও যাচাই সম্পূর্ণ, তাই দরজা খোলার সিদ্ধান্ত।",
    rationaleEn: "All conditions are met and verification is complete, so the gate opens.",
    expectedRevision: review.revision, idempotencyKey: "decision-1" });
}

test("গণনা বাঁধা: ভূমিকা ৩, পর্যালোচনা-অবস্থা ৫, উপসংহার ৩, পেমেন্ট-অবস্থা ৩, শর্ত-অবস্থা ৪, সিদ্ধান্ত ২, শর্ত ৮, পথ ১৮", () => {
  assert.equal(CROWDFUNDING_GATE_ROLES.length, 3);
  assert.equal(REVIEW_STATES.length, 5);
  assert.equal(CONCLUSION_CODES.length, 3);
  assert.equal(PAYMENT_READINESS_STATES.length, 3);
  assert.equal(CONDITION_STATES.length, 4);
  assert.equal(DECISIONS.length, 2);
  assert.equal(GATE_CONDITIONS.length, 8);
  assert.equal(GATE_CONDITIONS.filter((c) => c.derived).length, 3);
  assert.equal(CROWDFUNDING_GATE_ROUTES.length, 18);
});

test("খালি অবস্থায় দরজা বন্ধ, সৎ বার্তা, আইনি পরামর্শ বা অর্থের দাবি নেই", () => {
  const svc = new CrowdfundingGateService();
  const gate = svc.getGate(member);
  assert.equal(gate.gateState, "closed");
  assert.equal(gate.gateOpen, false);
  assert.equal(gate.moneyCollectionEnabled, false);
  assert.equal(gate.fundsCollected, false);
  assert.equal(gate.legalAdvice, false);
  assert.equal(gate.lawfulnessClaimed, false);
  assert.equal(gate.legalVerificationStatus,
    "pending_legal_verification");
  assert.equal(gate.paymentReadinessStatus,
    "pending_payment_readiness");
  assert.match(gate.closedMessageBn, /চালু নয়/);
  assert.equal(gate.conditions.length, 8);
  assert.ok(gate.conditions.every((c) => c.metStatus === "pending"));
  const screen = crowdfundingGateScreen(svc.screenData(member), "bn");
  assert.equal(screen.state, "empty");
  assert.equal(screen.languageToggle.count, 1);
  assert.equal(screen.gateOpen, false);
  assert.equal(screen.auditChain, false);
});

test("পোর্ট অসংযুক্ত থাকলে আইনি ও পেমেন্ট যাচাই pending, দরজা খোলে না", async () => {
  const svc = new CrowdfundingGateService();
  const created = svc.createReview(admin, reviewBody()).review;
  assert.equal(created.status, "pending_legal_verification");
  assert.equal(created.conclusionCode, null);
  const verified = await svc.submitLegalVerification(editor, "bd-review-1");
  assert.equal(verified.legalVerificationStatus,
    "pending_legal_verification");
  assert.equal(verified.review.conclusionCode, null);
  const payment = await svc.checkPaymentReadiness(editor, "bd-review-1");
  assert.equal(payment.paymentReadinessStatus,
    "pending_payment_readiness");
  assert.equal(payment.fundsMoved, false);
  const gate = svc.getGate(member);
  assert.equal(gate.gateOpen, false);
  assert.ok(gate.reasons.includes("legal_verification_pending"));
  assert.ok(gate.reasons.includes("payment_readiness_pending"));
  // ফেরতের নিয়ম বন্ধ অবস্থাতেও প্রকাশ্য।
  assert.match(gate.review.refundRulesBn, /ফেরত/);
  code(() => svc.decide(admin2, { reviewId: "bd-review-1",
    decision: "open",
    rationaleBn: "সব শর্ত পূরণ হয়েছে বলে মনে হয়।",
    rationaleEn: "All conditions seem to be met.",
    expectedRevision: svc.getReview(admin, "bd-review-1").review.revision,
    idempotencyKey: "early-open" }), "CONDITIONS_UNMET");
});

test("সব শর্ত ও পোর্ট যাচাই শেষে খোলার সিদ্ধান্ত কার্যকর, তবু মডিউলে অর্থ নয়", async () => {
  const svc = new CrowdfundingGateService(
    { legalVerificationPort: legalPort, paymentPort });
  const decided = await openGate(svc);
  assert.equal(decided.gate.gateOpen, true);
  const gate = svc.getGate(member, { jurisdictionLabel: "Bangladesh" });
  assert.equal(gate.gateState, "open");
  assert.equal(gate.moneyCollectionEnabled, true);
  assert.equal(gate.moneyCollectionInModule, false);
  assert.equal(gate.fundsCollected, false);
  assert.equal(gate.crowdfundingLaunched, false);
  assert.equal(gate.legalAdvice, false);
  assert.equal(gate.lawfulnessClaimed, false);
  assert.ok(gate.conditions.every((c) => c.metStatus === "met"));
  // একই চাবিতে একই সিদ্ধান্ত দ্বৈত রেকর্ড বানায় না।
  const dup = svc.decide(admin2, { reviewId: "bd-review-1",
    decision: "open",
    rationaleBn: "সব শর্ত পূরণ ও যাচাই সম্পূর্ণ, তাই দরজা খোলার সিদ্ধান্ত।",
    rationaleEn: "All conditions are met and verification is complete, so the gate opens.",
    expectedRevision: 999, idempotencyKey: "decision-1" });
  assert.equal(dup.duplicate, true);
  assert.equal(svc.stats(admin).decisions, 1);
});

test("ভিত্তি বদলালে বা প্রমাণ মেয়াদোত্তীর্ণ হলে দরজা নিজে থেকে বন্ধ", async () => {
  const svc = new CrowdfundingGateService(
    { legalVerificationPort: legalPort, paymentPort });
  await openGate(svc);
  assert.equal(svc.getGate(member).gateOpen, true);
  const cond = svc.getReview(editor, "bd-review-1").review.conditions
    .find((c) => c.key === "privacy_consent_ready");
  svc.patchCondition(editor, "privacy_consent_ready", {
    reviewId: "bd-review-1", metStatus: "expired",
    noteBn: "প্রমাণের মেয়াদ শেষ।", noteEn: "Evidence has expired.",
    expectedRevision: cond.revision });
  let gate = svc.getGate(member);
  assert.equal(gate.gateOpen, false);
  assert.ok(gate.unmetConditions.includes("privacy_consent_ready"));
  // একই প্রমাণ আবার met করলেও পুরনো সিদ্ধান্ত ফেরে না।
  const cond2 = svc.getReview(editor, "bd-review-1").review.conditions
    .find((c) => c.key === "privacy_consent_ready");
  svc.patchCondition(editor, "privacy_consent_ready", {
    reviewId: "bd-review-1", metStatus: "met",
    evidenceRef: "evidence:privacy_consent_ready",
    noteBn: "নতুন করে যাচাই করা হয়েছে।",
    noteEn: "Checked again.", expectedRevision: cond2.revision });
  gate = svc.getGate(member);
  assert.equal(gate.gateOpen, false);
  assert.ok(gate.reasons.includes("basis_changed"));
});

test("এক এলাকার অনুমতি অন্য এলাকায় ধরে নেওয়া যায় না", async () => {
  const svc = new CrowdfundingGateService(
    { legalVerificationPort: legalPort, paymentPort });
  await openGate(svc);
  const gate = svc.getGate(member, { jurisdictionLabel: "India" });
  assert.equal(gate.gateOpen, false);
  assert.ok(gate.reasons.includes("jurisdiction_mismatch"));
});

test("আগ্রহ মানেই অর্থ নয়: সম্মতি ছাড়া নয়, দ্বৈত নয়, প্রত্যাহার চলে", () => {
  const svc = new CrowdfundingGateService();
  code(() => svc.registerInterest(member,
    { jurisdictionLabel: "Bangladesh", consentFlag: false,
      attestsAdult: true }), "CONSENT_REQUIRED");
  const first = svc.registerInterest(member,
    { jurisdictionLabel: "Bangladesh", consentFlag: true,
      consentPurpose: "gate_status_only", attestsAdult: true,
      note: "চালু হলে জানতে চাই।" }).interest;
  assert.equal(first.moneyTaken, false);
  assert.equal(first.marketingConsent, false);
  assert.equal(first.exportable, false);
  const dup = svc.registerInterest(member,
    { jurisdictionLabel: "Bangladesh", consentFlag: true,
      attestsAdult: true });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.interest.interestId, first.interestId);
  // অন্যের আগ্রহ দেখা যায় না, প্রশাসকের কাছেও তালিকা নেই।
  code(() => svc.getInterest(member2, first.interestId), "NOT_FOUND");
  code(() => svc.getInterest(admin, first.interestId), "NOT_FOUND");
  assert.equal(svc.stats(admin).activeInterest, 1);
  const withdrawn = svc.withdrawInterest(member, first.interestId);
  assert.equal(withdrawn.interest.status, "withdrawn");
  assert.equal(svc.stats(admin).activeInterest, 0);
});

test("পর্যালোচনা বদলালে যাচাই ও শর্ত আবার pending/unmet", async () => {
  const svc = new CrowdfundingGateService(
    { legalVerificationPort: legalPort, paymentPort });
  const review = await readyReview(svc);
  assert.equal(review.status, "verified");
  const updated = svc.updateReview(admin, "bd-review-1", {
    refundRulesBn: "লক্ষ্য পূরণ না হলে পুরো অর্থ ফেরত দেওয়া হবে এবং কোনো ফি কাটা হবে না।",
    expectedRevision: review.revision }).review;
  assert.equal(updated.status, "pending_legal_verification");
  assert.equal(updated.conclusionCode, null);
  assert.equal(updated.paymentStatus, "pending_payment_readiness");
  assert.ok(updated.conditions
    .filter((c) => !c.derived)
    .every((c) => c.metStatus === "unmet"));
  assert.equal(svc.getGate(member).gateOpen, false);
});

test("পর্দায় একটিমাত্র বাংলা|EN, শর্ত ও ফেরতের নিয়ম, ভুয়া খোলা নয়", async () => {
  const svc = new CrowdfundingGateService();
  svc.createReview(admin, reviewBody());
  const bn = crowdfundingGateScreen(svc.screenData(member), "bn");
  const en = crowdfundingGateScreen(svc.screenData(member), "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(en.languageToggle.selected, "en");
  assert.equal(bn.conditionCards.length, 8);
  assert.match(bn.review.refundRules, /ফেরত/);
  assert.match(en.review.refundRules, /refunded/);
  assert.equal(bn.gateOpen, false);
  assert.match(bn.legalLabel, /আইনি পরামর্শও নয়/);
  assert.match(bn.paymentLabel, /কোনো অর্থ নড়েনি/);
  assert.equal(bn.legalAdvice, false);
  assert.equal(bn.live, false);
});

test("পথ-কারখানা unwired: খণ্ডের চার API মেলে, অর্থের পথ নেই", async () => {
  const svc = new CrowdfundingGateService();
  const handle = createCrowdfundingGateRoutes(svc);
  const base = "/api/platform/crowdfunding-gate";
  const created = await handle({ method: "POST",
    path: `${base}/reviews`, actor: admin, body: reviewBody() });
  assert.equal(created.status, 201);
  const gate = await handle({ method: "GET", path: `${base}/gate`,
    actor: member });
  assert.equal(gate.status, 200);
  assert.equal(gate.body.gateOpen, false);
  const patched = await handle({ method: "PATCH",
    path: `${base}/conditions/refund_rules_published`, actor: editor,
    body: { reviewId: "bd-review-1", metStatus: "met",
      evidenceRef: "evidence:refund", noteBn: "নিয়ম প্রকাশিত।",
      noteEn: "Rules published.", expectedRevision: 1 } });
  assert.equal(patched.status, 200);
  const decided = await handle({ method: "POST",
    path: `${base}/decision`, actor: admin2,
    body: { reviewId: "bd-review-1", decision: "closed",
      rationaleBn: "শর্ত অপূর্ণ থাকায় দরজা বন্ধ রাখা হলো।",
      rationaleEn: "The gate stays closed while conditions are unmet.",
      idempotencyKey: "close-1" } });
  assert.equal(decided.status, 201);
  assert.equal(decided.body.gate.gateOpen, false);
  for (const path of [`${base}/donate`, `${base}/pay`,
    `${base}/collect`, `${base}/pledge`]) {
    const res = await handle({ method: "POST", path, actor: member,
      body: { amountMinor: 1000 } });
    assert.equal(res.status, 405);
    assert.equal(res.body.screen.gateOpen, false);
  }
  const outside = await handle({ method: "GET",
    path: "/api/policy/crowdfunding/gate", actor: member });
  assert.equal(outside.status, 404);
});

test("মাইগ্রেশনে RLS, তারিখ/সময় বা অর্থ/বিপণনের কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_crowdfunding_gate.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_crowdfunding_gate.down.sql", import.meta.url),
    "utf8");
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((sql.match(/CREATE POLICY/g) ?? []).length, 5);
  assert.doesNotMatch(sql,
    /timestamp|timestamptz|\bdate\b|created_at|updated_at|expires_at/i);
  assert.doesNotMatch(sql, /amount|funds_collected|lawful/i);
  assert.match(sql, /marketing_consent = false/);
  assert.match(sql, /consent_purpose = 'gate_status_only'/);
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 5);
});

test("পরিসংখ্যানে গ্রাহক/আয়/পাইলট ০, অডিটে লেখার মান নেই", async () => {
  const svc = new CrowdfundingGateService();
  svc.createReview(admin, reviewBody());
  svc.registerInterest(member, { jurisdictionLabel: "Bangladesh",
    consentFlag: true, attestsAdult: true, note: "জানতে চাই।" });
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.fundsCollected, 0);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(admin);
  assert.ok(audit.total >= 2);
  assert.doesNotMatch(JSON.stringify(audit), /জানতে চাই|ফেরত দেওয়া/);
  code(() => svc.stats(member), "FORBIDDEN");
  code(() => svc.getReview(otherTenant, "bd-review-1"), "NOT_FOUND");
});

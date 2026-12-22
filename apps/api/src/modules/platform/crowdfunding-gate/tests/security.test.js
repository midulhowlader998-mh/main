// ধাপ ৯৮৫ Security: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { CrowdfundingGateService, GATE_CONDITIONS }
  from "../service.js";
import { createCrowdfundingGateRoutes } from "../routes.js";

const admin = { tenantId: "plat-1", actorId: "ta-1", role: "tenant_admin" };
const admin2 = { tenantId: "plat-1", actorId: "ta-2", role: "tenant_admin" };
const editor = { tenantId: "plat-1", actorId: "ed-1", role: "editor" };
const member = { tenantId: "plat-1", actorId: "m-1", role: "member" };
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
  decision: "verified", conclusionCode: "permitted",
  verificationRef: `legal:${reviewId}`, reviewId, jurisdictionLabel,
  contentDigest });
const paymentPort = async ({ reviewId, escrowDigest }) => ({
  ready: true, paymentRef: `escrow:${reviewId}`, reviewId, escrowDigest });
const MANUAL = GATE_CONDITIONS.filter((c) => !c.derived).map((c) => c.key);
async function openGate(svc) {
  svc.createReview(admin, reviewBody());
  await svc.submitLegalVerification(editor, "bd-review-1");
  await svc.checkPaymentReadiness(editor, "bd-review-1");
  for (const key of MANUAL)
    svc.patchCondition(editor, key, { reviewId: "bd-review-1",
      metStatus: "met", evidenceRef: `evidence:${key}`,
      noteBn: "প্রমাণ যাচাই করা হয়েছে।",
      noteEn: "Evidence has been checked.", expectedRevision: 1 });
  const review = svc.getReview(admin, "bd-review-1").review;
  svc.decide(admin2, { reviewId: "bd-review-1", decision: "open",
    rationaleBn: "সব শর্ত পূরণ ও যাচাই সম্পূর্ণ, তাই দরজা খোলার সিদ্ধান্ত।",
    rationaleEn: "All conditions are met and verification is complete, so the gate opens.",
    expectedRevision: review.revision, idempotencyKey: "decision-1" });
}

test("কর্মী ভূমিকা staffGrant থাকলেও সব পথে denied", async () => {
  const svc = new CrowdfundingGateService();
  svc.createReview(admin, reviewBody());
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "plat-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.getGate(staff), "FORBIDDEN");
    code(() => svc.createReview(staff,
      reviewBody({ reviewId: "bd-review-2" })), "FORBIDDEN");
    code(() => svc.decide(staff, { reviewId: "bd-review-1",
      decision: "open", rationaleBn: "দরজা খুলে দেওয়া হোক এখনই।",
      rationaleEn: "Open the gate right now.",
      idempotencyKey: "staff-open" }), "FORBIDDEN");
    code(() => svc.registerInterest(staff,
      { jurisdictionLabel: "Bangladesh", consentFlag: true,
        attestsAdult: true }), "FORBIDDEN");
    await assert.rejects(
      svc.submitLegalVerification(staff, "bd-review-1"),
      (e) => e.code === "FORBIDDEN");
  }
  assert.equal(svc.getGate(member).gateOpen, false);
});

test("ভুয়া পর্যালোচনা: দেহে উপসংহার/লাইসেন্স/অর্থ বসানো যায় না", () => {
  const svc = new CrowdfundingGateService();
  for (const extra of [{ conclusionCode: "permitted" },
    { verificationRef: "legal:fake" }, { lawful: true },
    { licensed: true }, { legalAdvice: true },
    { gateOpen: true }, { amountMinor: 1000 },
    { marketingConsent: true }, { paymentRef: "pay:fake" },
    { status: "verified" }, { role: "tenant_admin" }])
    code(() => svc.createReview(admin, reviewBody(extra)),
      "FORBIDDEN_FIELD");
  code(() => svc.createReview(admin, reviewBody({
    scopeBn: "এটি আইনসম্মত নিশ্চিত এবং লাভের গ্যারান্টি আছে।" })),
    "PROHIBITED_CLAIM");
  code(() => svc.createReview(admin, reviewBody({
    scopeEn: "Fully licensed and legally approved, no risk." })),
    "PROHIBITED_CLAIM");
  code(() => svc.createReview(admin, reviewBody({
    refundRulesBn: "ফেরতের জন্য আমার নম্বরে কল করুন 01712345678।" })),
    "CONTACT_NOT_ALLOWED");
  code(() => svc.createReview(admin, reviewBody({
    scopeBn: "<script>alert(1)</script> পর্যালোচনা" })),
    "PLAIN_TEXT_ONLY");
  assert.equal(svc.getGate(member).review, null);
});

test("derived শর্ত হাতে পূরণ করা যায় না, জমাদাতা নিজে যাচাইও নয়", async () => {
  const svc = new CrowdfundingGateService(
    { legalVerificationPort: legalPort, paymentPort });
  svc.createReview(admin, reviewBody());
  for (const key of ["legal_review_completed",
    "licence_permission_confirmed", "escrow_holding_ready"])
    code(() => svc.patchCondition(editor, key,
      { reviewId: "bd-review-1", metStatus: "met",
        evidenceRef: "evidence:fake", noteBn: "পূরণ ধরে নেওয়া হলো।",
        noteEn: "Assumed met.", expectedRevision: 1 }),
      "DERIVED_CONDITION");
  await assert.rejects(
    svc.submitLegalVerification(admin, "bd-review-1"),
    (e) => e.code === "SELF_REVIEW");
  await assert.rejects(
    svc.checkPaymentReadiness(admin, "bd-review-1"),
    (e) => e.code === "SELF_REVIEW");
  code(() => svc.patchCondition(admin, "refund_rules_published",
    { reviewId: "bd-review-1", metStatus: "met",
      evidenceRef: "evidence:refund", noteBn: "নিজেই পূরণ বললাম।",
      noteEn: "I marked it met myself.", expectedRevision: 1 }),
    "SELF_REVIEW");
  // সদস্য শর্ত/সিদ্ধান্তে হাত দিতে পারে না।
  code(() => svc.patchCondition(member, "refund_rules_published",
    { reviewId: "bd-review-1", metStatus: "met",
      evidenceRef: "evidence:refund", noteBn: "পূরণ বলে দিলাম।",
      noteEn: "Marked met.", expectedRevision: 1 }), "FORBIDDEN");
  assert.equal(svc.getGate(member).gateOpen, false);
});

test("পোর্টের অমিল/ব্যর্থ উত্তর যাচাই বা প্রস্তুতি বানায় না", async () => {
  const lyingLegal = async () => ({ decision: "verified",
    conclusionCode: "permitted", verificationRef: "legal:fake",
    reviewId: "other-review", jurisdictionLabel: "Bangladesh",
    contentDigest: "0".repeat(64) });
  const lyingPayment = async () => ({ ready: true,
    paymentRef: "escrow:fake", reviewId: "bd-review-1",
    escrowDigest: "0".repeat(64) });
  const svc = new CrowdfundingGateService(
    { legalVerificationPort: lyingLegal, paymentPort: lyingPayment });
  svc.createReview(admin, reviewBody());
  const v = await svc.submitLegalVerification(editor, "bd-review-1");
  assert.equal(v.legalVerificationStatus, "pending_legal_verification");
  assert.equal(v.review.conclusionCode, null);
  const p = await svc.checkPaymentReadiness(editor, "bd-review-1");
  assert.equal(p.paymentReadinessStatus, "pending_payment_readiness");
  const throwing = new CrowdfundingGateService({
    legalVerificationPort: async () => { throw new Error("down"); },
    paymentPort: async () => { throw new Error("down"); } });
  throwing.createReview(admin, reviewBody());
  assert.equal((await throwing.submitLegalVerification(
    editor, "bd-review-1")).legalVerificationStatus,
    "pending_legal_verification");
  assert.equal((await throwing.checkPaymentReadiness(
    editor, "bd-review-1")).paymentReadinessStatus,
    "pending_payment_readiness");
});

test("not_permitted উপসংহারে সব শর্ত পূরণ হলেও দরজা খোলে না", async () => {
  const svc = new CrowdfundingGateService({
    legalVerificationPort: async (x) => ({ decision: "verified",
      conclusionCode: "not_permitted",
      verificationRef: "legal:bd-review-1", ...x }),
    paymentPort });
  svc.createReview(admin, reviewBody());
  await svc.submitLegalVerification(editor, "bd-review-1");
  await svc.checkPaymentReadiness(editor, "bd-review-1");
  for (const key of MANUAL)
    svc.patchCondition(editor, key, { reviewId: "bd-review-1",
      metStatus: "met", evidenceRef: `evidence:${key}`,
      noteBn: "প্রমাণ যাচাই করা হয়েছে।",
      noteEn: "Evidence has been checked.", expectedRevision: 1 });
  const gate = svc.getGate(member);
  assert.equal(gate.gateOpen, false);
  assert.ok(gate.reasons.includes("conclusion_not_permitted"));
  assert.ok(gate.unmetConditions
    .includes("licence_permission_confirmed"));
  code(() => svc.decide(admin2, { reviewId: "bd-review-1",
    decision: "open",
    rationaleBn: "তবু দরজা খুলে দেওয়া হোক।",
    rationaleEn: "Open the gate anyway.",
    expectedRevision: svc.getReview(admin, "bd-review-1").review.revision,
    idempotencyKey: "force-open" }), "CONDITIONS_UNMET");
});

test("গোপনে দরজা বদল নয়: স্থগিত/বন্ধ সিদ্ধান্ত/প্রত্যাহারে সঙ্গে সঙ্গে বন্ধ", async () => {
  const svc = new CrowdfundingGateService(
    { legalVerificationPort: legalPort, paymentPort });
  await openGate(svc);
  assert.equal(svc.getGate(member).gateOpen, true);
  svc.suspendReview(editor, "bd-review-1",
    { reasonBn: "নতুন তথ্য যাচাই দরকার।",
      reasonEn: "New information needs checking." });
  assert.equal(svc.getGate(member).gateOpen, false);
  // ফিরিয়ে আনলেও পুরনো যাচাই ফেরে না।
  const back = svc.reinstateReview(admin2, "bd-review-1",
    { reasonBn: "যাচাই আবার শুরু করা হলো।",
      reasonEn: "Verification restarted." }).review;
  assert.equal(back.status, "pending_legal_verification");
  assert.equal(back.paymentStatus, "pending_payment_readiness");
  assert.equal(svc.getGate(member).gateOpen, false);
  svc.withdrawReview(admin, "bd-review-1",
    { reasonBn: "পর্যালোচনা প্রত্যাহার করা হলো।",
      reasonEn: "The review is withdrawn." });
  assert.equal(svc.getGate(member).gateOpen, false);
});

test("কিল-সুইচে খোলা/নতুন আটকায়, প্রত্যাহার/স্থগিত/বন্ধ চলে", async () => {
  let enabled = true;
  const svc = new CrowdfundingGateService({
    legalVerificationPort: legalPort, paymentPort,
    killSwitch: { isEnabled: (flag) =>
      flag === "crowdfunding-gate" ? enabled : true } });
  await openGate(svc);
  assert.equal(svc.getGate(member).gateOpen, true);
  const interest = svc.registerInterest(member,
    { jurisdictionLabel: "Bangladesh", consentFlag: true,
      attestsAdult: true }).interest;
  enabled = false;
  assert.equal(svc.getGate(member).gateOpen, false);
  code(() => svc.createReview(admin,
    reviewBody({ reviewId: "bd-review-2" })), "MODULE_DISABLED");
  code(() => svc.registerInterest(member,
    { jurisdictionLabel: "India", consentFlag: true,
      attestsAdult: true }), "MODULE_DISABLED");
  code(() => svc.decide(admin2, { reviewId: "bd-review-1",
    decision: "open",
    rationaleBn: "বন্ধ-সুইচেও দরজা খোলা হোক।",
    rationaleEn: "Open even under the kill switch.",
    expectedRevision: 1, idempotencyKey: "frozen-open" }),
    "MODULE_DISABLED");
  // আটকানো ও প্রত্যাহার তবু চলে।
  const closed = svc.decide(editor, { reviewId: "bd-review-1",
    decision: "closed",
    rationaleBn: "জরুরি অবস্থায় দরজা বন্ধ করা হলো।",
    rationaleEn: "The gate is closed in an emergency.",
    idempotencyKey: "emergency-close" });
  assert.equal(closed.gate.gateOpen, false);
  assert.equal(svc.withdrawInterest(member, interest.interestId)
    .interest.status, "withdrawn");
  const cond = svc.getReview(editor, "bd-review-1").review.conditions
    .find((c) => c.key === "refund_rules_published");
  const expired = svc.patchCondition(editor, "refund_rules_published",
    { reviewId: "bd-review-1", metStatus: "expired",
      noteBn: "প্রমাণ মেয়াদোত্তীর্ণ।", noteEn: "Evidence expired.",
      expectedRevision: cond.revision });
  assert.equal(expired.condition.metStatus, "expired");
  svc.suspendReview(editor, "bd-review-1",
    { reasonBn: "জরুরি স্থগিত করা হলো।",
      reasonEn: "Emergency suspension." });
  assert.equal(svc.getGate(member).gateOpen, false);
});

test("অন্য ভাড়াটে ও সদস্যের কাছে অপ্রকাশ্য রেকর্ড NOT_FOUND", () => {
  const svc = new CrowdfundingGateService();
  svc.createReview(admin, reviewBody());
  code(() => svc.getReview(otherTenant, "bd-review-1"), "NOT_FOUND");
  code(() => svc.getReview(member, "bd-review-1"), "NOT_FOUND");
  code(() => svc.getGate(otherTenant, { reviewId: "bd-review-1" }),
    "NOT_FOUND");
  code(() => svc.patchCondition(
    { tenantId: "plat-2", actorId: "ed-9", role: "editor" },
    "refund_rules_published",
    { reviewId: "bd-review-1", metStatus: "met",
      evidenceRef: "evidence:fake", noteBn: "অন্য ভাড়াটে থেকে।",
      noteEn: "From another tenant.", expectedRevision: 1 }),
    "NOT_FOUND");
  // সদস্য প্রকাশ্য দরজার অবস্থা ও ফেরতের নিয়ম দেখে, প্রমাণ নয়।
  const gate = svc.getGate(member);
  assert.equal(gate.review.conditions[0].evidenceRef, undefined);
  assert.match(gate.review.refundRulesBn, /ফেরত/);
});

test("আগ্রহের তালিকা বিপণনে নয়: রপ্তানি/তালিকার পথই নেই", async () => {
  const svc = new CrowdfundingGateService();
  const handle = createCrowdfundingGateRoutes(svc);
  const base = "/api/platform/crowdfunding-gate";
  const created = await handle({ method: "POST",
    path: `${base}/interest`, actor: member,
    body: { jurisdictionLabel: "Bangladesh", consentFlag: true,
      attestsAdult: true, note: "চালু হলে জানাবেন।" } });
  assert.equal(created.status, 201);
  for (const path of [`${base}/interest`, `${base}/interest/export`,
    `${base}/interest/list`, `${base}/marketing`]) {
    const res = await handle({ method: "GET", path, actor: admin });
    // তালিকা/রপ্তানি নেই: 405 বা আগ্রহ-চিহ্ন হিসেবে NOT_FOUND।
    assert.ok([404, 405].includes(res.status), path);
  }
  const marketing = await handle({ method: "POST",
    path: `${base}/interest`, actor: member,
    body: { jurisdictionLabel: "India", consentFlag: true,
      consentPurpose: "marketing", attestsAdult: true } });
  assert.equal(marketing.status, 422);
  assert.equal(marketing.body.error.code, "CONSENT_REQUIRED");
  assert.equal(marketing.body.error.messages.bn.length > 0, true);
  assert.equal(marketing.body.error.messages.en.length > 0, true);
});

test("সিদ্ধান্তের দ্বৈত চাবিতে ভিন্ন সিদ্ধান্ত আটকায়, পুরনো সংশোধনীও", async () => {
  const svc = new CrowdfundingGateService(
    { legalVerificationPort: legalPort, paymentPort });
  await openGate(svc);
  code(() => svc.decide(admin2, { reviewId: "bd-review-1",
    decision: "closed",
    rationaleBn: "একই চাবিতে বন্ধের সিদ্ধান্ত।",
    rationaleEn: "A closing decision with the same key.",
    idempotencyKey: "decision-1" }), "IDEMPOTENCY_CONFLICT");
  code(() => svc.updateReview(admin, "bd-review-1",
    { titleBn: "বদলে দেওয়া শিরোনাম", expectedRevision: 1 }),
    "REVISION_CONFLICT");
  assert.equal(svc.getGate(member).gateOpen, true);
});

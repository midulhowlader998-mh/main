// ধাপ ৫১১–৫১৫: প্রতারণা প্রতিরোধ QA পরীক্ষা। সংখ্যা docs/qa-তে।
import test from "node:test";
import assert from "node:assert/strict";
import { FraudPreventionService } from "../service.js";
import { createFraudPreventionRoutes } from "../routes.js";

const internal = { accountId: "svc-1", tenantId: "t1", role: "internal_service" };
const reviewer = { accountId: "rev-1", tenantId: "t1", role: "risk_reviewer" };
const reviewer2 = { accountId: "rev-2", tenantId: "t1", role: "risk_reviewer" };
const admin = { accountId: "admin-1", tenantId: null, role: "platform_admin" };
const subject = (id = "user-1", tenantId = "t1") =>
  ({ accountId: id, tenantId, role: "member" });
let seq = 0;
const base = (over = {}) => ({
  subjectRef: "user-1", subjectType: "account", actionType: "purchase",
  signals: [], idempotencyKey: `k-${++seq}`, ...over });
const sig = (code, bucket, source) => ({ code, bucket, source });
const holdInput = (over = {}) => base({ signals: [
  sig("self_dealing_pattern", "high", "ledger")], ...over });

test("৫১২: সংকেত না থাকলে allow, সততার প্রমাণ দাবি নয়", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, base());
  assert.equal(r.decision, "allow");
  assert.equal(r.status, "closed_allow");
  assert.deepEqual(r.reasonCodes, []);
});

test("৫১২: মাঝারি ঝুঁকিতে শুধু অতিরিক্ত যাচাই, যাচাই পাসে মুক্তি", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, base({ signals: [
    sig("coupon_redemption_velocity", "elevated", "coupons")] }));
  assert.equal(r.decision, "step_up_challenge");
  const done = await s.challengeResult(internal, r.assessmentId,
    { outcome: "passed" });
  assert.equal(done.status, "released");
});

test("৫১২: যাচাই ব্যর্থ হলে শাস্তি নয়, মানব-পর্যালোচনায় যায়", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, base({ signals: [
    sig("coupon_redemption_velocity", "elevated", "coupons")] }));
  const done = await s.challengeResult(internal, r.assessmentId,
    { outcome: "failed" });
  assert.equal(done.status, "pending_review");
  const q = await s.queue(reviewer, { status: "pending_review" });
  assert.equal(q.count, 1);
});

test("৫১২: উচ্চ ঝুঁকিতে action-specific hold, স্বয়ংক্রিয় নিষেধাজ্ঞা নেই", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, holdInput());
  assert.equal(r.decision, "hold_for_review");
  assert.equal(r.appealAvailable, true);
  assert.ok(!JSON.stringify(r).match(/ban|closure|seizure|permanent/i));
});

test("৫১৪: ভাগ করা নেটওয়ার্ক ও নতুন অ্যাকাউন্ট একা hold করতে পারে না", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, base({ signals: [
    sig("shared_network_density", "high", "network_aggregate"),
    sig("new_account_high_value_action", "high", "ledger")] }));
  assert.notEqual(r.decision, "hold_for_review");
});

test("৫১৪: সরবরাহকারী ব্যর্থতায় পেমেন্ট-ব্যর্থতার সংকেত বাদ ও লিখিত", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, base({
    actionType: "payment_attempt",
    context: { providerOutage: true },
    signals: [sig("payment_failure_velocity", "high", "payments")] }));
  assert.equal(r.decision, "allow");
  assert.deepEqual(r.excludedSignals,
    [{ code: "payment_failure_velocity", reason: "provider_outage" }]);
});

test("৫১৪: প্রতিষ্ঠানের ভাগ করা নেটওয়ার্কে ঘনত্বের সংকেত বাদ", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, base({
    context: { sharedInstitutionNetwork: true },
    signals: [sig("shared_network_density", "high", "network_aggregate")] }));
  assert.equal(r.decision, "allow");
  assert.equal(r.excludedSignals.length, 1);
});

test("৫১৪: একই সংকেত দ্বিগুণ গণনা হয় না", async () => {
  const s = new FraudPreventionService();
  const one = await s.evaluate(internal, base({ signals: [
    sig("mass_registration_velocity", "low", "registration")] }));
  const dup = await s.evaluate(internal, base({ signals: [
    sig("mass_registration_velocity", "low", "registration"),
    sig("mass_registration_velocity", "low", "registration")] }));
  assert.equal(one.decision, dup.decision);
  assert.equal(dup.reasonCodes.length, 1);
});

test("৫১২: একই idempotency চাবিতে একই ফল, ভিন্ন তথ্যে সংঘাত", async () => {
  const s = new FraudPreventionService();
  const input = holdInput();
  const a = await s.evaluate(internal, input);
  const b = await s.evaluate(internal, input);
  assert.equal(a.assessmentId, b.assessmentId);
  assert.equal(b.replayed, true);
  assert.equal(s.recordCount, 1);
  await assert.rejects(
    s.evaluate(internal, { ...input, actionType: "registration" }),
    (e) => e.code === "STATE_CONFLICT");
});

test("৫১২: পর্যালোচক কারণসহ মুক্তি দেন, খাতায় audit থাকে", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, holdInput());
  const out = await s.release(reviewer, r.assessmentId,
    { reasonCode: "subject_verified" });
  assert.equal(out.status, "released");
  assert.ok(s.auditLog.some((e) => e.action === "fraud.reviewed" &&
    e.messages.bn && e.messages.en));
});

test("৫১৪: প্রমাণ ছাড়া hold বহাল রাখা যায় না", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, holdInput());
  await assert.rejects(s.review(reviewer, r.assessmentId,
    { outcome: "uphold_hold", reasonCode: "evidence_confirmed" }),
    (e) => e.code === "VALIDATION_FAILED");
  const out = await s.review(reviewer, r.assessmentId, {
    outcome: "uphold_hold", reasonCode: "evidence_confirmed",
    evidenceCodes: ["self_dealing_pattern"] });
  assert.equal(out.status, "upheld_hold");
});

test("৫১৪: আপিলে ভিন্ন পর্যালোচক সিদ্ধান্ত দেন ও মুক্তি মেলে", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, holdInput());
  await s.review(reviewer, r.assessmentId, {
    outcome: "uphold_hold", reasonCode: "evidence_confirmed",
    evidenceCodes: ["self_dealing_pattern"] });
  const appeal = await s.appeal(subject(), r.assessmentId,
    { reasonCode: "insufficient_evidence" });
  assert.equal(appeal.appealAvailable, true);
  await assert.rejects(s.decideAppeal(reviewer, r.assessmentId,
    { outcome: "release", reasonCode: "insufficient_evidence" }),
    (e) => e.code === "FORBIDDEN");
  const out = await s.decideAppeal(reviewer2, r.assessmentId,
    { outcome: "release", reasonCode: "insufficient_evidence" });
  assert.equal(out.status, "released");
});

test("৫১৪: আপিল পুনঃজমা idempotent, বন্ধ অবস্থায় আপিল নয়", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, holdInput());
  await s.appeal(subject(), r.assessmentId,
    { reasonCode: "duplicate_or_error" });
  const again = await s.appeal(subject(), r.assessmentId,
    { reasonCode: "duplicate_or_error" });
  assert.equal(again.replayed, true);
  const ok = await s.evaluate(internal, base());
  await assert.rejects(s.appeal(subject(), ok.assessmentId,
    { reasonCode: "duplicate_or_error" }),
    (e) => e.code === "STATE_CONFLICT");
});

test("৫১৩: route প্রবাহ ও বাংলা-ইংরেজি পর্দা, খালি তালিকা সৎ", async () => {
  const s = new FraudPreventionService();
  const handle = createFraudPreventionRoutes(s);
  const empty = await handle({ method: "GET", path: "/admin/risk/queue",
    actor: reviewer, query: { locale: "bn" } });
  assert.equal(empty.body.screen.state, "empty");
  assert.ok(empty.body.screen.emptyLabel.labels.bn);
  assert.ok(empty.body.screen.emptyLabel.labels.en);
  const ev = await handle({ method: "POST", path: "/internal/risk/evaluate",
    actor: internal, body: holdInput() });
  assert.equal(ev.status, 200);
  const mine = await handle({ method: "GET",
    path: `/risk/assessments/${ev.body.assessmentId}`,
    actor: subject(), query: { locale: "en" } });
  assert.equal(mine.body.screen.appealAvailable, true);
  assert.ok(mine.body.screen.labels.en);
  assert.equal(mine.body.screen.minTouchTargetPx, 44);
  const rules = await handle({ method: "GET", path: "/admin/risk/rules",
    actor: reviewer });
  assert.equal(rules.body.version, 1);
});

test("৫১৪: নিয়ম বদল সংস্করণসহ, পুরোনো সিদ্ধান্তের ব্যাখ্যা অটুট", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, holdInput());
  await s.patchRules(admin, { holdThreshold: 90, expectedVersion: 1 });
  const explained = await s.explain(reviewer, r.assessmentId);
  assert.equal(explained.ruleVersion, 1);
  assert.equal(explained.thresholds.hold, 60);
  await assert.rejects(s.patchRules(admin,
    { holdThreshold: 95, expectedVersion: 1 }),
    (e) => e.code === "VERSION_CONFLICT");
});

test("৫১৪: audit ব্যর্থ হলে অবস্থা বদলায় না", async () => {
  let failAudit = false;
  const s = new FraudPreventionService({ auditPort: {
    record: async () => { if (failAudit) throw new Error("down"); } } });
  const r = await s.evaluate(internal, holdInput());
  failAudit = true;
  await assert.rejects(s.release(reviewer, r.assessmentId,
    { reasonCode: "subject_verified" }),
    (e) => e.code === "SERVICE_UNAVAILABLE");
  failAudit = false;
  assert.equal((await s.explain(reviewer, r.assessmentId)).status,
    "pending_review");
});

test("৫১৪: সংরক্ষণ পূর্ণ হলে সৎ ত্রুটি, pending মুছে ফেলা নয়", async () => {
  const s = new FraudPreventionService({ maxRecords: 1 });
  await s.evaluate(internal, holdInput());
  await assert.rejects(s.evaluate(internal, base()),
    (e) => e.code === "SERVICE_UNAVAILABLE");
  assert.equal((await s.queue(reviewer)).count, 1);
});

test("৫১৫: পুরোনো বন্ধ রেকর্ডের সংকেত-বিবরণ মোছা যায়, খোলা নয়", async () => {
  let now = 1_700_000_000_000;
  const s = new FraudPreventionService({ now: () => now });
  const closed = await s.evaluate(internal, base({ signals: [
    sig("contact_pattern_risk", "low", "contact_verification")] }));
  const open = await s.evaluate(internal, holdInput());
  now += 1000;
  const out = await s.purgeSignalDetail(admin,
    new Date(now).toISOString());
  assert.equal(out.purged, 1);
  assert.equal((await s.explain(reviewer, closed.assessmentId))
    .signalsPurged, true);
  assert.equal((await s.explain(reviewer, open.assessmentId))
    .signals.length, 1);
});

test("৫১৪: escalate হলেও আপিলের পথ বন্ধ হয় না", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, holdInput());
  await s.review(reviewer, r.assessmentId,
    { outcome: "escalate", reasonCode: "needs_specialist" });
  const appeal = await s.appeal(subject(), r.assessmentId,
    { reasonCode: "insufficient_evidence" });
  assert.equal(appeal.appealAvailable, true);
  const out = await s.decideAppeal(reviewer2, r.assessmentId,
    { outcome: "release", reasonCode: "insufficient_evidence" });
  assert.equal(out.status, "released");
  assert.ok(!JSON.stringify(s.auditLog).includes('"actorId":"user-1"'));
});

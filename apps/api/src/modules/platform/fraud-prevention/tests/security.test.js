// ধাপ ৫১৫: প্রতারণা প্রতিরোধ Security আক্রমণ-পরীক্ষা।
import test from "node:test";
import assert from "node:assert/strict";
import { FraudPreventionService, DECISIONS } from "../service.js";
import { createFraudPreventionRoutes } from "../routes.js";

const internal = { accountId: "svc-1", tenantId: "t1", role: "internal_service" };
const reviewer = { accountId: "rev-1", tenantId: "t1", role: "risk_reviewer" };
const otherReviewer = { accountId: "rev-9", tenantId: "t2", role: "risk_reviewer" };
const admin = { accountId: "admin-1", tenantId: null, role: "platform_admin" };
const member = { accountId: "user-1", tenantId: "t1", role: "member" };
let seq = 1000;
const hold = (over = {}) => ({
  subjectRef: "user-1", subjectType: "seller", actionType: "purchase",
  signals: [{ code: "self_dealing_pattern", bucket: "high", source: "ledger" }],
  idempotencyKey: `s-${++seq}`, ...over });

test("SEC: শেষ ব্যবহারকারী মূল্যায়ন চালিয়ে সীমা অনুমান করতে পারে না", async () => {
  const s = new FraudPreventionService();
  await assert.rejects(s.evaluate(member, hold()),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(s.evaluate(null, hold()),
    (e) => e.code === "UNAUTHENTICATED");
  assert.throws(() => s.getRules(member), (e) => e.code === "FORBIDDEN");
});

test("SEC: কাঁচা ব্যক্তিগত তথ্য ও অতিরিক্ত ক্ষেত্র প্রত্যাখ্যাত", async () => {
  const s = new FraudPreventionService();
  for (const bad of [
    hold({ email: "a@example.com" }),
    hold({ ip: "1.2.3.4" }),
    hold({ cardNumber: "4242424242424242" }),
    hold({ deviceFingerprint: "abc" }),
    hold({ tenantId: "t2" }),
    hold({ role: "platform_admin" }),
    hold({ score: 0 }),
    hold({ subjectRef: "a@example.com" }),
    hold({ signals: [{ code: "self_dealing_pattern", bucket: "high",
      source: "ledger", rawCount: 99 }] }),
  ]) {
    await assert.rejects(s.evaluate(internal, bad),
      (e) => e.code === "VALIDATION_FAILED");
  }
  assert.equal(s.recordCount, 0);
});

test("SEC: ভুয়া উৎসের সংকেত ও অজানা সংকেত প্রত্যাখ্যাত", async () => {
  const s = new FraudPreventionService();
  await assert.rejects(s.evaluate(internal, hold({ signals: [
    { code: "payment_failure_velocity", bucket: "high", source: "ledger" }] })),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(s.evaluate(internal, hold({ signals: [
    { code: "made_up_signal", bucket: "high", source: "ledger" }] })),
    (e) => e.code === "VALIDATION_FAILED");
});

test("SEC: অন্য ভাড়াটের পর্যালোচক দেখা-মুক্তি-ব্যাখ্যা কিছুই পান না", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, hold());
  assert.equal((await s.queue(otherReviewer)).count, 0);
  await assert.rejects(s.explain(otherReviewer, r.assessmentId),
    (e) => e.code === "NOT_FOUND" && e.statusCode === 404);
  await assert.rejects(s.release(otherReviewer, r.assessmentId,
    { reasonCode: "subject_verified" }), (e) => e.code === "NOT_FOUND");
  // অস্তিত্বহীন রেকর্ডেও একই উত্তর: অস্তিত্ব ফাঁস হয় না।
  await assert.rejects(s.explain(otherReviewer, "risk-9999"),
    (e) => e.code === "NOT_FOUND");
});

test("SEC: অন্য ভাড়াটে বা অন্য ব্যক্তি আপিল/নিজের দৃশ্য পায় না", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, hold());
  await assert.rejects(
    s.appeal({ ...member, tenantId: "t2" }, r.assessmentId,
      { reasonCode: "duplicate_or_error" }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(
    () => s.subjectView({ ...member, accountId: "user-2" }, r.assessmentId),
    (e) => e.code === "NOT_FOUND");
});

test("SEC: platform_admin বৈশ্বিক তালিকা দেখলেও audit হয়", async () => {
  const s = new FraudPreventionService();
  await s.evaluate(internal, hold());
  assert.equal((await s.queue(admin)).count, 1);
  assert.ok(s.auditLog.some((e) => e.action === "fraud.queue_read" &&
    e.actorId === "admin-1" && e.messages.bn && e.messages.en));
});

test("SEC: নিজের মামলা নিজে পর্যালোচনা করা যায় না", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, hold());
  await assert.rejects(
    s.review({ accountId: "user-1", tenantId: "t1", role: "risk_reviewer" },
      r.assessmentId, { outcome: "release", reasonCode: "subject_verified" }),
    (e) => e.code === "FORBIDDEN");
});

test("SEC: নিয়মে শাস্তির ফল যোগ করা যায় না, দুর্বল সংকেত শক্ত করা যায় না", async () => {
  const s = new FraudPreventionService();
  await assert.rejects(s.patchRules(admin, { automatedBan: true }),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(s.patchRules(admin,
    { weights: { shared_network_density: 50 } }),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(s.patchRules(reviewer, { holdThreshold: 90 }),
    (e) => e.code === "FORBIDDEN");
  assert.deepEqual([...DECISIONS],
    ["allow", "step_up_challenge", "hold_for_review"]);
});

test("SEC: বিষয়ের দৃশ্যে score, ওজন, সীমা বা সংকেত থাকে না", async () => {
  const s = new FraudPreventionService();
  const handle = createFraudPreventionRoutes(s);
  const ev = await handle({ method: "POST", path: "/internal/risk/evaluate",
    actor: internal, body: hold() });
  const mine = await handle({ method: "GET",
    path: `/risk/assessments/${ev.body.assessmentId}`, actor: member });
  const blob = JSON.stringify(mine.body);
  assert.ok(!blob.includes("score") && !blob.includes("self_dealing") &&
    !blob.includes("threshold") && !blob.includes("weight"));
});

test("SEC: সংরক্ষিত রেকর্ডে কাঁচা subject বা যোগাযোগের তথ্য নেই", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, hold());
  const view = await s.explain(reviewer, r.assessmentId);
  const blob = JSON.stringify({ view, audit: s.auditLog });
  assert.ok(!blob.includes("user-1"));
  assert.match(view.subjectHashPrefix, /^[0-9a-f]{12}$/);
});

test("SEC: note-এ যোগাযোগের তথ্য ঢোকানো যায় না", async () => {
  const s = new FraudPreventionService();
  const r = await s.evaluate(internal, hold());
  await assert.rejects(s.release(reviewer, r.assessmentId,
    { reasonCode: "subject_verified", note: "mail a@example.com" }),
    (e) => e.code === "VALIDATION_FAILED");
});

test("SEC: route-এ body দিয়ে ভূমিকা বা ভাড়াটে বদলানো যায় না", async () => {
  const s = new FraudPreventionService();
  const handle = createFraudPreventionRoutes(s);
  const r = await s.evaluate(internal, hold());
  const res = await handle({ method: "POST",
    path: `/admin/risk/${r.assessmentId}/release`,
    actor: otherReviewer,
    body: { reasonCode: "subject_verified", tenantId: "t1",
      role: "platform_admin" } });
  assert.equal(res.status, 404);
  assert.equal((await s.explain(reviewer, r.assessmentId)).status,
    "pending_review");
});

test("SEC: অজানা পথ 404 ও ভুল পদ্ধতি 405, বার্তা দুই ভাষায়", async () => {
  const handle = createFraudPreventionRoutes(new FraudPreventionService());
  const nf = await handle({ method: "GET", path: "/admin/risk/nope",
    actor: reviewer });
  assert.equal(nf.status, 404);
  assert.ok(nf.body.error.messages.bn && nf.body.error.messages.en);
  const mm = await handle({ method: "DELETE", path: "/admin/risk/queue",
    actor: reviewer });
  assert.equal(mm.status, 405);
});

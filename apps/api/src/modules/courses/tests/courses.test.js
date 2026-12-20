import { test } from "node:test";
import assert from "node:assert/strict";
import { CoursesService } from "../index.js";

let seq = 0;
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new CoursesService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    // Test double ONLY: the module ships no payment system. Reports exact echo.
    paymentVerifier: async ({ amountMinor, currency, learnerId, courseId }) =>
      ({ status: "succeeded", amountMinor, currency, learnerId, courseId }),
    ...opts,
  });
  return { svc, advanceDays: (d) => { clock += d * 86400000; } };
}
/** Published paid course: preview text, required video (600s), required quiz (pass 60). */
function paidCourse(svc, over = {}) {
  const c = svc.createCourse({ actorId: "inst1", slug: `course-${++seq}`, title: "Course",
    priceMinor: 50000, currency: "BDT", ...over });
  const preview = svc.addLesson(c.id, { actorId: "inst1", title: "Intro", position: 1, type: "text",
    required: false, preview: true, contentRef: "https://cdn.example/intro" });
  const video = svc.addLesson(c.id, { actorId: "inst1", title: "Core", position: 2, type: "video",
    durationSeconds: 600, contentRef: "https://cdn.example/core" });
  const quiz = svc.addLesson(c.id, { actorId: "inst1", title: "Quiz", position: 3, type: "quiz",
    passScorePercent: 60, contentRef: "quiz://q1" });
  for (const l of [preview, video, quiz]) svc.publishLesson(l.id, { actorId: "inst1" });
  svc.publishCourse(c.id, { actorId: "inst1" });
  return { course: svc.getCourse(c.id), preview, video, quiz };
}
function freeCourse(svc, over = {}) {
  const c = svc.createCourse({ actorId: "inst1", slug: `free-${++seq}`, title: "Free", ...over });
  const l = svc.addLesson(c.id, { actorId: "inst1", title: "Only", position: 1, type: "text",
    contentRef: "https://cdn.example/only" });
  svc.publishLesson(l.id, { actorId: "inst1" });
  svc.publishCourse(c.id, { actorId: "inst1" });
  return { course: svc.getCourse(c.id), lesson: l };
}
const throws = (fn, code) => assert.throws(fn, (e) => e.code === code, code);
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code, code);
async function paidEnrolment(svc, course, learnerId = "learn1", paymentId = `pay_${++seq}`) {
  const e = svc.enrol(course.id, { learnerId });
  assert.equal(e.status, "pending_payment");
  return svc.confirmPayment(e.id, { paymentId, learnerId });
}

// ---- course / lesson lifecycle ----
test("publish requires published required lessons; slug unique; owner-only edits", () => {
  const { svc } = makeService();
  const c = svc.createCourse({ actorId: "inst1", slug: "a-course", title: "A" });
  throws(() => svc.publishCourse(c.id, { actorId: "inst1" }), "COURSE_NOT_READY");
  throws(() => svc.createCourse({ actorId: "inst1", slug: "a-course", title: "B" }), "SLUG_TAKEN");
  throws(() => svc.createCourse({ actorId: "inst1", slug: "Bad Slug", title: "B" }), "VALIDATION_FAILED");
  throws(() => svc.updateCourse(c.id, { title: "X" }, { actorId: "other" }), "FORBIDDEN");
  const opt = svc.addLesson(c.id, { actorId: "inst1", title: "Opt", position: 1, type: "text",
    required: false, contentRef: "x" });
  svc.publishLesson(opt.id, { actorId: "inst1" });
  throws(() => svc.publishCourse(c.id, { actorId: "inst1" }), "COURSE_NOT_READY"); // no required lesson
});
test("price validation: floats/negative rejected, paid needs currency, free forbids currency", () => {
  const { svc } = makeService();
  for (const priceMinor of [10.5, -1, "5000", NaN])
    throws(() => svc.createCourse({ actorId: "i", slug: `s-${++seq}`, title: "T", priceMinor, currency: "BDT" }), "INVALID_PRICE");
  throws(() => svc.createCourse({ actorId: "i", slug: `s-${++seq}`, title: "T", priceMinor: 100 }), "INVALID_CURRENCY");
  throws(() => svc.createCourse({ actorId: "i", slug: `s-${++seq}`, title: "T", priceMinor: 0, currency: "BDT" }), "INVALID_CURRENCY");
});
test("lesson publish needs content (and quiz pass mark); duplicate position refused", () => {
  const { svc } = makeService();
  const c = svc.createCourse({ actorId: "inst1", slug: `c-${++seq}`, title: "T" });
  const empty = svc.addLesson(c.id, { actorId: "inst1", title: "E", position: 1, type: "video" });
  throws(() => svc.publishLesson(empty.id, { actorId: "inst1" }), "LESSON_NOT_READY");
  throws(() => svc.addLesson(c.id, { actorId: "inst1", title: "D", position: 1 }), "POSITION_TAKEN");
  const quiz = svc.addLesson(c.id, { actorId: "inst1", title: "Q", position: 2, type: "quiz", contentRef: "q" });
  throws(() => svc.publishLesson(quiz.id, { actorId: "inst1" }), "LESSON_NOT_READY");
});

// ---- paid gate ----
test("paid gate: pending_payment grants nothing; content locked until verified payment", async () => {
  const { svc } = makeService();
  const { course, preview, video } = paidCourse(svc);
  // Anonymous / not enrolled: preview open, paid lesson locked + redacted.
  assert.equal(svc.getLessonContent(preview.id, {}).contentRef, "https://cdn.example/intro");
  throws(() => svc.getLessonContent(video.id, {}), "PAYMENT_REQUIRED");
  const listed = svc.listLessons(course.id, {});
  assert.equal(listed.find((l) => l.id === video.id).contentRef, null);
  assert.equal(listed.find((l) => l.id === video.id).locked, true);
  // Enrolled but unpaid: still locked.
  const e = svc.enrol(course.id, { learnerId: "learn1" });
  assert.equal(e.status, "pending_payment");
  throws(() => svc.getLessonContent(video.id, { learnerId: "learn1" }), "PAYMENT_REQUIRED");
  throws(() => svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 600 }), "ENROLMENT_NOT_ACTIVE");
  // Verified exact payment unlocks.
  const active = await svc.confirmPayment(e.id, { paymentId: "pay_1", learnerId: "learn1" });
  assert.equal(active.status, "active");
  assert.equal(svc.getLessonContent(video.id, { learnerId: "learn1" }).locked, false);
  // Idempotent re-confirm with same payment; different payment refused.
  assert.equal((await svc.confirmPayment(e.id, { paymentId: "pay_1", learnerId: "learn1" })).duplicateDelivery, true);
  await rejects(svc.confirmPayment(e.id, { paymentId: "pay_2", learnerId: "learn1" }), "ALREADY_PAID");
});
test("no payment verifier configured: paid access refused honestly, enrolment stays pending", async () => {
  const { svc } = makeService({ paymentVerifier: null });
  const { course, video } = paidCourse(svc);
  const e = svc.enrol(course.id, { learnerId: "learn1" });
  await rejects(svc.confirmPayment(e.id, { paymentId: "pay_1", learnerId: "learn1" }),
    "PAYMENT_VERIFIER_NOT_CONFIGURED");
  assert.equal(svc.getEnrolment(e.id).status, "pending_payment");
  throws(() => svc.getLessonContent(video.id, { learnerId: "learn1" }), "PAYMENT_REQUIRED");
});
test("wrong amount / wrong currency / unpaid / wrong learner verdicts grant nothing", async () => {
  for (const verdict of [
    { status: "succeeded", amountMinor: 49999, currency: "BDT" },
    { status: "succeeded", amountMinor: 50000, currency: "USD" },
    { status: "pending", amountMinor: 50000, currency: "BDT" },
    { status: "succeeded", amountMinor: 50000, currency: "BDT", learnerId: "someone-else" },
    { status: "succeeded" }, // bare claim, no exact echo
  ]) {
    const { svc } = makeService({ paymentVerifier: async () => verdict });
    const { course } = paidCourse(svc);
    const e = svc.enrol(course.id, { learnerId: "learn1" });
    await rejects(svc.confirmPayment(e.id, { paymentId: "pay_1", learnerId: "learn1" }), "PAYMENT_NOT_VERIFIED");
    assert.equal(svc.getEnrolment(e.id).status, "pending_payment");
    assert.deepEqual(svc.summary().verifiedRevenueMinorByCurrency, {});
  }
});
test("one payment activates exactly one enrolment; price snapshot survives price change", async () => {
  const { svc } = makeService();
  const { course } = paidCourse(svc);
  const e1 = svc.enrol(course.id, { learnerId: "learn1" });
  svc.updateCourse(course.id, { priceMinor: 90000 }, { actorId: "inst1" }); // price rises after enrol
  const active = await svc.confirmPayment(e1.id, { paymentId: "pay_1", learnerId: "learn1" });
  assert.equal(active.priceMinorSnapshot, 50000); // snapshot honoured
  const e2 = svc.enrol(course.id, { learnerId: "learn2" });
  assert.equal(e2.priceMinorSnapshot, 90000);
  await rejects(svc.confirmPayment(e2.id, { paymentId: "pay_1", learnerId: "learn2" }), "PAYMENT_ALREADY_USED");
});
test("free course enrols active immediately; draft/archived/full/closed enrolments refused", () => {
  const { svc } = makeService();
  const { course, lesson } = freeCourse(svc);
  const e = svc.enrol(course.id, { learnerId: "learn1" });
  assert.equal(e.status, "active");
  assert.equal(svc.enrol(course.id, { learnerId: "learn1" }).duplicateDelivery, true);
  assert.equal(svc.getLessonContent(lesson.id, { learnerId: "learn1" }).locked, false);
  throws(() => svc.enrol(course.id, { learnerId: "inst1" }), "VALIDATION_FAILED");
  const draft = svc.createCourse({ actorId: "inst1", slug: `d-${++seq}`, title: "D" });
  throws(() => svc.enrol(draft.id, { learnerId: "x" }), "COURSE_NOT_PUBLISHED");
  const { course: tiny } = freeCourse(svc, { maxEnrolments: 1 });
  svc.enrol(tiny.id, { learnerId: "a" });
  throws(() => svc.enrol(tiny.id, { learnerId: "b" }), "COURSE_FULL");
  const { course: closed } = freeCourse(svc, { enrolmentClosesAt: "2025-12-31T00:00:00.000Z" });
  throws(() => svc.enrol(closed.id, { learnerId: "a" }), "ENROLMENT_CLOSED");
});
test("prerequisite must be completed, not merely enrolled", () => {
  const { svc } = makeService();
  const { course: base, lesson } = freeCourse(svc);
  const { course: adv } = freeCourse(svc, { prerequisiteCourseIds: [base.id] });
  throws(() => svc.enrol(adv.id, { learnerId: "learn1" }), "PREREQUISITE_NOT_MET");
  const e = svc.enrol(base.id, { learnerId: "learn1" });
  throws(() => svc.enrol(adv.id, { learnerId: "learn1" }), "PREREQUISITE_NOT_MET");
  svc.completeLesson(e.id, lesson.id, { learnerId: "learn1", acknowledged: true });
  assert.equal(svc.enrol(adv.id, { learnerId: "learn1" }).status, "active");
});
test("access expiry: active enrolment expires honestly and content re-locks", async () => {
  const { svc, advanceDays } = makeService();
  const { course, video } = paidCourse(svc, { accessDurationDays: 30 });
  const e = await paidEnrolment(svc, course);
  advanceDays(31);
  assert.equal(svc.getEnrolment(e.id).status, "expired");
  throws(() => svc.getLessonContent(video.id, { learnerId: "learn1" }), "PAYMENT_REQUIRED");
  throws(() => svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 600 }), "ENROLMENT_NOT_ACTIVE");
});

// ---- progress evidence ----
test("progress evidence: watch-time, quiz pass, acknowledgement; duplicates idempotent", async () => {
  const { svc } = makeService();
  const { course, video, quiz } = paidCourse(svc);
  const e = await paidEnrolment(svc, course);
  throws(() => svc.completeLesson(e.id, video.id, { learnerId: "learn1" }), "EVIDENCE_REQUIRED");
  throws(() => svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 100 }), "INSUFFICIENT_WATCH_TIME");
  throws(() => svc.completeLesson(e.id, video.id, { learnerId: "other", watchedSeconds: 600 }), "FORBIDDEN");
  const r = svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 540 }); // exactly 90%
  assert.equal(r.evidence.kind, "watch_time");
  assert.equal(r.progress.percent, 50);
  assert.equal(svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 600 }).duplicateDelivery, true);
  throws(() => svc.completeLesson(e.id, quiz.id, { learnerId: "learn1", scorePercent: 59 }), "QUIZ_NOT_PASSED");
  const done = svc.completeLesson(e.id, quiz.id, { learnerId: "learn1", scorePercent: 60 });
  assert.equal(done.progress.isComplete, true);
  assert.equal(done.progress.percent, 100);
  assert.equal(svc.getEnrolment(e.id).status, "completed");
});
test("sequential course locks later required lessons", async () => {
  const { svc } = makeService();
  const { course, video, quiz } = paidCourse(svc, { sequential: true });
  const e = await paidEnrolment(svc, course);
  throws(() => svc.completeLesson(e.id, quiz.id, { learnerId: "learn1", scorePercent: 100 }), "LESSON_LOCKED");
  svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 600 });
  assert.equal(svc.completeLesson(e.id, quiz.id, { learnerId: "learn1", scorePercent: 100 }).progress.isComplete, true);
});
test("new required lesson reopens completed enrolments; lesson with progress cannot unpublish", async () => {
  const { svc } = makeService();
  const { course, lesson } = freeCourse(svc);
  const e = svc.enrol(course.id, { learnerId: "learn1" });
  svc.completeLesson(e.id, lesson.id, { learnerId: "learn1", acknowledged: true });
  assert.equal(svc.getEnrolment(e.id).status, "completed");
  throws(() => svc.unpublishLesson(lesson.id, { actorId: "inst1" }), "LESSON_HAS_PROGRESS");
  const extra = svc.addLesson(course.id, { actorId: "inst1", title: "Extra", position: 2, type: "text", contentRef: "x" });
  svc.publishLesson(extra.id, { actorId: "inst1" });
  assert.equal(svc.getEnrolment(e.id).status, "active"); // honestly reopened
  assert.equal(svc.getProgress(e.id).percent, 50);
});

// ---- certificate ----
test("certificate only on full completion, issued once, verifiable, code shown once", async () => {
  const { svc } = makeService();
  const { course, video, quiz } = paidCourse(svc);
  const e = await paidEnrolment(svc, course);
  throws(() => svc.issueCertificate(e.id, { learnerId: "learn1" }), "COURSE_NOT_COMPLETED");
  svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 600 });
  throws(() => svc.issueCertificate(e.id, { learnerId: "learn1" }), "COURSE_NOT_COMPLETED");
  svc.completeLesson(e.id, quiz.id, { learnerId: "learn1", scorePercent: 80 });
  throws(() => svc.issueCertificate(e.id, { learnerId: "stranger" }), "FORBIDDEN");
  const cert = svc.issueCertificate(e.id, { learnerId: "learn1" });
  assert.match(cert.code, /^cert_[0-9a-f]{48}$/);
  assert.equal(cert.codeHash, undefined); // hash never exposed
  const dup = svc.issueCertificate(e.id, { learnerId: "learn1" });
  assert.equal(dup.id, cert.id); assert.equal(dup.code, null); assert.equal(dup.duplicateDelivery, true);
  assert.deepEqual(svc.verifyCertificate(cert.code).valid, true);
  assert.deepEqual(svc.verifyCertificate("cert_forged"), { valid: false, status: "not_found" });
  // After a certificate exists, required-lesson changes are refused.
  const extra = svc.addLesson(course.id, { actorId: "inst1", title: "Late", position: 9, type: "text", contentRef: "x" });
  throws(() => svc.publishLesson(extra.id, { actorId: "inst1" }), "CERTIFICATES_ISSUED");
});
test("certificate disabled course and manual revoke", () => {
  const { svc } = makeService();
  const { course, lesson } = freeCourse(svc, { certificateEnabled: false });
  const e = svc.enrol(course.id, { learnerId: "learn1" });
  svc.completeLesson(e.id, lesson.id, { learnerId: "learn1", acknowledged: true });
  throws(() => svc.issueCertificate(e.id, { learnerId: "learn1" }), "CERTIFICATE_DISABLED");
  const { course: c2, lesson: l2 } = freeCourse(svc);
  const e2 = svc.enrol(c2.id, { learnerId: "learn1" });
  svc.completeLesson(e2.id, l2.id, { learnerId: "learn1", acknowledged: true });
  const cert = svc.issueCertificate(e2.id, { learnerId: "learn1" });
  throws(() => svc.revokeCertificate(cert.id, { actorId: "inst1" }), "VALIDATION_FAILED"); // reason required
  svc.revokeCertificate(cert.id, { actorId: "inst1", reason: "academic dishonesty" });
  assert.equal(svc.verifyCertificate(cert.code).valid, false);
  assert.equal(svc.verifyCertificate(cert.code).status, "revoked");
  throws(() => svc.issueCertificate(e2.id, { learnerId: "learn1" }), "CERTIFICATE_REVOKED");
});
test("refund suspends access, revokes certificate, removes revenue, cannot reinstate", async () => {
  const { svc } = makeService();
  const { course, video, quiz } = paidCourse(svc);
  const e = await paidEnrolment(svc, course, "learn1", "pay_refund");
  svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 600 });
  svc.completeLesson(e.id, quiz.id, { learnerId: "learn1", scorePercent: 90 });
  const cert = svc.issueCertificate(e.id, { learnerId: "learn1" });
  assert.deepEqual(svc.summary().verifiedRevenueMinorByCurrency, { BDT: 50000 });
  svc.handlePaymentRefunded({ paymentId: "pay_refund", by: "ops1" });
  assert.equal(svc.getEnrolment(e.id).status, "suspended");
  assert.equal(svc.verifyCertificate(cert.code).valid, false);
  throws(() => svc.getLessonContent(video.id, { learnerId: "learn1" }), "PAYMENT_REQUIRED");
  throws(() => svc.reinstateEnrolment(e.id, { actorId: "inst1" }), "PAYMENT_REFUNDED");
  assert.deepEqual(svc.summary().verifiedRevenueMinorByCurrency, {});
  assert.equal(svc.handlePaymentRefunded({ paymentId: "pay_refund", by: "ops1" }).duplicateDelivery, true);
  throws(() => svc.handlePaymentRefunded({ paymentId: "pay_unknown", by: "ops1" }), "PAYMENT_NOT_FOUND");
});
test("paid enrolment cannot be silently cancelled; unpaid pending can", async () => {
  const { svc } = makeService();
  const { course } = paidCourse(svc);
  const pending = svc.enrol(course.id, { learnerId: "learn1" });
  assert.equal(svc.cancelEnrolment(pending.id, { learnerId: "learn1" }).status, "cancelled");
  const e = await paidEnrolment(svc, course, "learn2");
  throws(() => svc.cancelEnrolment(e.id, { learnerId: "learn2" }), "ALREADY_PAID");
});
test("archive stops new enrolments but existing learners keep access and can finish", async () => {
  const { svc } = makeService();
  const { course, video, quiz } = paidCourse(svc);
  const e = await paidEnrolment(svc, course);
  svc.archiveCourse(course.id, { actorId: "inst1", reason: "superseded" });
  throws(() => svc.enrol(course.id, { learnerId: "learn2" }), "COURSE_NOT_PUBLISHED");
  assert.equal(svc.getLessonContent(video.id, { learnerId: "learn1" }).locked, false);
  svc.completeLesson(e.id, video.id, { learnerId: "learn1", watchedSeconds: 600 });
  svc.completeLesson(e.id, quiz.id, { learnerId: "learn1", scorePercent: 70 });
  assert.equal(svc.issueCertificate(e.id, { learnerId: "learn1" }).status, "issued");
});

// ---- kill-switch / summary ----
test("kill-switch: flags gate mutations, reads and verification stay up", async () => {
  const { svc } = makeService();
  const { course, lesson } = freeCourse(svc);
  const e = svc.enrol(course.id, { learnerId: "learn1" });
  svc.completeLesson(e.id, lesson.id, { learnerId: "learn1", acknowledged: true });
  const cert = svc.issueCertificate(e.id, { learnerId: "learn1" });
  throws(() => svc.killSwitch.set("enrolment", false, { by: "ops1" }), "REASON_REQUIRED");
  throws(() => svc.killSwitch.set("nope", false, { by: "ops1", reason: "x" }), "UNKNOWN_FLAG");
  svc.killSwitch.set("enrolment", false, { by: "ops1", reason: "incident" });
  throws(() => svc.enrol(course.id, { learnerId: "learn2" }), "MODULE_DISABLED");
  svc.killSwitch.set("module", false, { by: "ops1", reason: "maintenance" });
  throws(() => svc.createCourse({ actorId: "i", slug: `x-${++seq}`, title: "T" }), "MODULE_DISABLED");
  // Reads still honest and available.
  assert.equal(svc.getCourse(course.id).status, "published");
  assert.equal(svc.getProgress(e.id).percent, 100);
  assert.equal(svc.verifyCertificate(cert.code).valid, true);
  svc.killSwitch.set("module", true, { by: "ops1" });
  svc.killSwitch.set("enrolment", true, { by: "ops1" });
  assert.equal(svc.enrol(course.id, { learnerId: "learn2" }).status, "active");
  assert.equal(svc.killSwitch.snapshot().history.length, 4);
});
test("summary counts recorded state only, revenue per currency from verified payments", async () => {
  const { svc } = makeService();
  const { course } = paidCourse(svc);
  svc.enrol(course.id, { learnerId: "pending-learner" }); // unpaid: no revenue
  await paidEnrolment(svc, course, "learn1");
  const s = svc.summary();
  assert.equal(s.source, "recorded_enrolments_only");
  assert.deepEqual(s.verifiedRevenueMinorByCurrency, { BDT: 50000 });
  assert.equal(s.enrolments.pending_payment, 1);
  assert.equal(s.enrolments.active, 1);
  assert.ok(svc.listAudit().length >= 5);
});

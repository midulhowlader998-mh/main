// Course assessment QA (steps 306-309).
import { test } from "node:test";
import assert from "node:assert/strict";
import { AssessmentService } from "../service.js";
import { createAssessmentRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian", linkedLearnerIds: ["learner-1"] };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function makeSvc(over = {}) {
  let clock = Date.parse("2026-01-01T10:00:00Z");
  const svc = new AssessmentService({
    courseAccess: async (tenantId, courseId, learnerId) => learnerId !== "learner-2",
    now: () => clock, ...over,
  });
  return { svc, advance: (sec) => { clock += sec * 1000; } };
}
function makeAssessment(svc, over = {}) {
  const asm = svc.createAssessment(teacher, {
    courseId: "course-1", kind: "exam", titleBn: "মধ্যবর্তী মূল্যায়ন",
    titleEn: "Mid assessment", passPercent: 50, maxAttempts: 2, ...over,
  });
  const q1 = svc.addQuestion(teacher, asm.id, {
    type: "mcq", promptBn: "২+২ কত?", promptEn: "2+2?", marks: 2, negativeMarks: 0.5,
    options: [{ id: "a", textBn: "৩", textEn: "3" }, { id: "b", textBn: "৪", textEn: "4" }],
    correctOptionIds: ["b"], explanationBn: "২+২=৪", explanationEn: "2+2=4",
  });
  const q2 = svc.addQuestion(teacher, asm.id, {
    type: "true_false", promptBn: "ঢাকা রাজধানী", promptEn: "Dhaka is the capital",
    marks: 1, correct: true,
  });
  const q3 = svc.addQuestion(teacher, asm.id, {
    type: "written", promptBn: "ব্যাখ্যা করুন", promptEn: "Explain", marks: 5,
    modelAnswer: "গোপন model", rubric: [
      { labelBn: "ধারণা", labelEn: "Concept", maxMarks: 2 },
      { labelBn: "উদাহরণ", labelEn: "Example", maxMarks: 3 }],
  });
  return { asm, q1, q2, q3 };
}

test("307: full flow — publish, timed attempt, autosave, server score, written marking, pass", async () => {
  const { svc } = makeSvc();
  const { asm, q1, q2, q3 } = makeAssessment(svc, { timeLimitSec: 600 });
  // Draft is invisible to learners: NOT_FOUND, existence not leaked.
  assert.equal(code(() => svc.publishAssessment(learner, asm.id)), "NOT_FOUND");
  svc.publishAssessment(teacher, asm.id);
  const attempt = await svc.startAttempt(learner, asm.id);
  assert.equal(attempt.status, "in_progress");
  assert.ok(attempt.deadlineAt > attempt.startedAt);
  // Answer key absent from the learner paper.
  const paper = JSON.stringify(attempt);
  assert.ok(!paper.includes("correctOptionIds") && !paper.includes("গোপন model") && !paper.includes("rubric"));
  svc.saveAnswers(learner, attempt.attemptId, { answers: [
    { questionId: q1.id, selectedOptionIds: ["b"] }] });
  const submitted = svc.submitAttempt(learner, attempt.attemptId, { answers: [
    { questionId: q1.id, selectedOptionIds: ["b"] },
    { questionId: q2.id, selectedOptionIds: ["false"] },
    { questionId: q3.id, text: "আমার ব্যাখ্যা" }] });
  // Written unmarked: no fake final total.
  assert.equal(submitted.total, null);
  assert.equal(submitted.passed, null);
  assert.equal(submitted.pendingMarking, 1);
  assert.equal(svc.markingQueue(teacher, asm.id).length, 1);
  const marked = svc.markWritten(teacher, attempt.attemptId,
    { marks: [{ questionId: q3.id, earned: 4, comment: "ভালো" }] });
  assert.equal(marked.total, 6); // 2 + 0 + 4
  assert.equal(marked.maxTotal, 8);
  assert.equal(marked.percent, 75);
  assert.equal(marked.passed, true);
  assert.deepEqual(marked.breakdown.map((b) => b.earned), [2, 0, 4]);
  const mine = svc.myResults(learner);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].percent, 75);
  assert.equal(mine[0].passed, true);
  assert.deepEqual(svc.counts(teacher), {
    assessments: 1, questions: 3, attempts: 1, answers: 3,
    marks: 1, markingHistory: 1, audit: svc.counts(teacher).audit });
});

test("307: negative marking floors at zero and discloses the raw total", async () => {
  const { svc } = makeSvc();
  const { asm, q1 } = makeAssessment(svc);
  svc.publishAssessment(teacher, asm.id);
  const attempt = await svc.startAttempt(learner, asm.id);
  const r = svc.submitAttempt(learner, attempt.attemptId,
    { answers: [{ questionId: q1.id, selectedOptionIds: ["a"] }] });
  assert.equal(r.breakdown[0].earned, -0.5);
  assert.equal(r.total, 0);
  assert.equal(r.rawTotalBeforeFloor, -0.5);
  assert.equal(r.passed, false);
});

test("308: API + bn/en screens; body score/role ignored; unknown 404, delete 405", async () => {
  const { svc } = makeSvc();
  const handle = createAssessmentRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/learning/assessments",
    actor: teacher, body: { courseId: "course-1", titleBn: "<b>কুইজ</b>", titleEn: "Quiz",
      score: 100, passed: true, role: "owner", tenantId: "t9" } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.equal(created.body.data.status, "draft");
  const q = await handle({ method: "POST", path: `/api/learning/assessments/${id}/questions`,
    actor: teacher, body: { type: "mcq", promptBn: "প্রশ্ন", promptEn: "Q", marks: 1,
      options: [{ id: "a", textBn: "ক", textEn: "A" }, { id: "b", textBn: "খ", textEn: "B" }],
      correctOptionIds: ["a"] } });
  assert.equal(q.status, 201);
  await handle({ method: "POST", path: `/api/learning/assessments/${id}/publish`, actor: teacher, body: {} });
  const started = await handle({ method: "POST", path: `/api/learning/assessments/${id}/attempts`,
    actor: learner, body: { learnerId: "learner-2", score: 100 } });
  assert.equal(started.status, 201);
  assert.ok(!JSON.stringify(started.body).includes("correctOptionIds"));
  const submitted = await handle({ method: "POST",
    path: `/api/learning/attempts/${started.body.data.attemptId}/submit`,
    actor: learner, body: { score: 100, passed: true, percent: 100,
      answers: [{ questionId: q.body.data.id, selectedOptionIds: ["b"] }] } });
  assert.equal(submitted.body.data.total, 0); // server score, not body's 100
  assert.equal(submitted.body.data.passed, false);
  const bn = await handle({ method: "GET", path: `/api/learning/assessments/${id}/screen`, actor: learner });
  assert.ok(bn.body.html.includes("প্রকাশিত") && bn.body.html.includes("&lt;b&gt;") && bn.body.html.includes("44px"));
  assert.ok(!bn.body.html.includes("correctOptionIds"));
  const en = await handle({ method: "GET", path: `/api/learning/assessments/${id}/screen`,
    actor: learner, query: { locale: "en" } });
  assert.ok(en.body.html.includes("Published"));
  const empty = await handle({ method: "GET", path: "/api/learning/assessments",
    actor: { tenantId: "t2", userId: "x-1", role: "learner" }, query: { format: "screen" } });
  assert.ok(empty.body.html.includes("এখনো কোনো মূল্যায়ন নেই"));
  assert.equal((await handle({ method: "GET", path: "/api/learning/assessments/nope", actor: learner })).status, 404);
  assert.equal((await handle({ method: "DELETE", path: `/api/learning/assessments/${id}`, actor: teacher })).status, 405);
});

test("309: double submit, empty paper, attempt limit, retake best vs latest", async () => {
  const { svc } = makeSvc();
  const { asm, q1, q2 } = makeAssessment(svc, { maxAttempts: 2, retakePolicy: "best" });
  svc.publishAssessment(teacher, asm.id);
  const a1 = await svc.startAttempt(learner, asm.id);
  const resumed = await svc.startAttempt(learner, asm.id);
  assert.equal(resumed.attemptId, a1.attemptId); // open attempt resumed, not duplicated
  assert.equal(resumed.resumed, true);
  const empty = svc.submitAttempt(learner, a1.attemptId,
    { answers: [], idempotencyKey: "k1" });
  assert.equal(empty.total, 0); // empty paper is a real zero
  const dup = svc.submitAttempt(learner, a1.attemptId,
    { answers: [], idempotencyKey: "k1" });
  assert.equal(dup.duplicate, true);
  assert.equal(code(() => svc.submitAttempt(learner, a1.attemptId,
    { answers: [{ questionId: q1.id, selectedOptionIds: ["b"] }] })), "ALREADY_SUBMITTED");
  assert.equal(code(() => svc.saveAnswers(learner, a1.attemptId, { answers: [] })),
    "ALREADY_SUBMITTED"); // answers frozen after submit
  const a2 = await svc.startAttempt(learner, asm.id);
  svc.submitAttempt(learner, a2.attemptId, { answers: [
    { questionId: q1.id, selectedOptionIds: ["b"] },
    { questionId: q2.id, selectedOptionIds: ["true"] }] });
  assert.equal(await acode(() => svc.startAttempt(learner, asm.id)), "ATTEMPT_LIMIT");
  const mine = svc.myResults(learner)[0];
  assert.equal(mine.attemptsUsed, 2);
  assert.equal(mine.countedAttemptId, a2.attemptId); // best counts
  assert.equal(mine.percent, 37.5);
});

test("309: server-clock expiry settles autosaved answers honestly", async () => {
  const { svc, advance } = makeSvc();
  const { asm, q1 } = makeAssessment(svc, { timeLimitSec: 60, graceSec: 0 });
  svc.publishAssessment(teacher, asm.id);
  const attempt = await svc.startAttempt(learner, asm.id);
  svc.saveAnswers(learner, attempt.attemptId,
    { answers: [{ questionId: q1.id, selectedOptionIds: ["b"] }] });
  advance(120); // past deadline on the server clock
  assert.equal(code(() => svc.saveAnswers(learner, attempt.attemptId, { answers: [] })),
    "ATTEMPT_CLOSED");
  const result = svc.getAttempt(learner, attempt.attemptId);
  assert.equal(result.status, "expired");
  assert.equal(result.expired, true);
  assert.equal(result.total, 2); // autosaved answer scored, not faked submitted
});

test("309: voided question recalculates every result; last question cannot void", async () => {
  const { svc } = makeSvc();
  const { asm, q1, q2 } = makeAssessment(svc);
  svc.publishAssessment(teacher, asm.id);
  const attempt = await svc.startAttempt(learner, asm.id);
  const before = svc.submitAttempt(learner, attempt.attemptId, { answers: [
    { questionId: q1.id, selectedOptionIds: ["a"] },
    { questionId: q2.id, selectedOptionIds: ["true"] }] });
  assert.equal(before.total, 0.5); // -0.5 + 1, written blank 0
  assert.equal(before.maxTotal, 8);
  assert.equal(code(() => svc.voidQuestion(teacher, asm.id, q1.id, {})), "REASON_REQUIRED");
  svc.voidQuestion(teacher, asm.id, q1.id, { reason: "প্রশ্নে ভুল ছিল" });
  const after = svc.getAttempt(learner, attempt.attemptId);
  assert.equal(after.total, 1);
  assert.equal(after.maxTotal, 6);
  assert.equal(after.breakdown.length, 2);
});

test("309: manual release hides results from learner and guardian until published", async () => {
  const { svc } = makeSvc();
  const { asm, q1 } = makeAssessment(svc, { resultRelease: "manual", showAnswers: "after_release" });
  svc.publishAssessment(teacher, asm.id);
  const attempt = await svc.startAttempt(learner, asm.id);
  const submitted = svc.submitAttempt(learner, attempt.attemptId,
    { answers: [{ questionId: q1.id, selectedOptionIds: ["b"] }] });
  assert.equal(submitted.total, undefined); // held even in submit response
  assert.equal(code(() => svc.getAttempt(learner, attempt.attemptId)), "RESULT_NOT_RELEASED");
  assert.equal(code(() => svc.getAttempt(guardian, attempt.attemptId)), "RESULT_NOT_RELEASED");
  assert.equal(svc.myResults(learner)[0].percent, null);
  assert.equal(svc.getAttempt(teacher, attempt.attemptId).total, 2); // teacher sees
  svc.publishResults(teacher, asm.id);
  const seen = svc.getAttempt(guardian, attempt.attemptId);
  assert.equal(seen.total, 2);
  assert.deepEqual(seen.questions[0].correctOptionIds, ["b"]); // revealed after release
  assert.equal(code(() => svc.getAttempt(
    { ...guardian, linkedLearnerIds: ["someone-else"] }, attempt.attemptId)), "NOT_FOUND");
});

test("309: publish gate, locked edits, version conflict, audit rollback", async () => {
  const { svc } = makeSvc();
  const bare = svc.createAssessment(teacher,
    { courseId: "course-1", titleBn: "খালি", titleEn: "Empty" });
  assert.equal(code(() => svc.publishAssessment(teacher, bare.id)), "PUBLISH_GATE_FAILED");
  const { asm, q1 } = makeAssessment(svc);
  svc.publishAssessment(teacher, asm.id);
  assert.equal(code(() => svc.addQuestion(teacher, asm.id, {
    type: "true_false", promptBn: "x", promptEn: "x", marks: 1, correct: true })),
    "ASSESSMENT_LOCKED");
  assert.equal(code(() => svc.removeQuestion(teacher, asm.id, q1.id)), "ASSESSMENT_LOCKED");
  const draft = svc.createAssessment(teacher,
    { courseId: "course-1", titleBn: "খসড়া", titleEn: "Draft" });
  assert.equal(code(() => svc.updateAssessment(teacher, draft.id,
    { titleEn: "New", expectedVersion: 99 })), "VERSION_CONFLICT");
  // Audit sink failure rolls the whole mutation back.
  const failing = new AssessmentService({ auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => failing.createAssessment(teacher,
    { courseId: "course-1", titleBn: "ক", titleEn: "A" })), "AUDIT_UNAVAILABLE");
  assert.equal(failing.counts(teacher).assessments, 0);
});

test("309: enrollment port is honest — no port, no attempt; not enrolled blocked", async () => {
  const noPort = new AssessmentService();
  const { asm } = makeAssessment(noPort);
  noPort.publishAssessment(teacher, asm.id);
  assert.equal(await acode(() => noPort.startAttempt(learner, asm.id)), "ACCESS_UNAVAILABLE");
  const { svc } = makeSvc();
  const made = makeAssessment(svc);
  svc.publishAssessment(teacher, made.asm.id);
  assert.equal(await acode(() => svc.startAttempt(learner2, made.asm.id)), "NOT_ENROLLED");
  // Open assessment (no enrollment required) needs no port.
  const open = makeAssessment(noPort, { requiresEnrollment: false });
  noPort.publishAssessment(teacher, open.asm.id);
  assert.equal((await noPort.startAttempt(learner, open.asm.id)).status, "in_progress");
});

test("309: written marking rules — blank stays 0, over-max refused, re-mark needs reason", async () => {
  const { svc } = makeSvc();
  const { asm, q3 } = makeAssessment(svc);
  svc.publishAssessment(teacher, asm.id);
  const attempt = await svc.startAttempt(learner, asm.id);
  svc.submitAttempt(learner, attempt.attemptId,
    { answers: [{ questionId: q3.id, text: "উত্তর" }] });
  assert.equal(code(() => svc.markWritten(teacher, attempt.attemptId,
    { marks: [{ questionId: q3.id, earned: 6 }] })), "VALIDATION");
  svc.markWritten(teacher, attempt.attemptId, { marks: [{ questionId: q3.id, earned: 3 }] });
  assert.equal(code(() => svc.markWritten(admin, attempt.attemptId,
    { marks: [{ questionId: q3.id, earned: 5 }] })), "REASON_REQUIRED");
  const remarked = svc.markWritten(admin, attempt.attemptId,
    { marks: [{ questionId: q3.id, earned: 5 }], reason: "পুনঃযাচাই" });
  assert.equal(remarked.total, 5);
  assert.equal(svc.counts(teacher).markingHistory, 2);
  // Rubric must sum to the question marks at creation.
  const draft = svc.createAssessment(teacher,
    { courseId: "course-1", titleBn: "ক", titleEn: "A" });
  assert.equal(code(() => svc.addQuestion(teacher, draft.id, {
    type: "written", promptBn: "ক", promptEn: "A", marks: 5,
    rubric: [{ labelBn: "ক", labelEn: "A", maxMarks: 2 }] })), "VALIDATION");
});

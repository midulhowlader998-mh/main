// Course assessment Security (step 310): attacks run directly at the
// service/API layer, bypassing any screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AssessmentService } from "../service.js";
import { createAssessmentRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const teacher2 = { tenantId: "t1", userId: "teacher-2", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner" };
const ops = { tenantId: "t1", userId: "ops-1", role: "staff", isOps: true };
const otherTenant = { tenantId: "t2", userId: "teacher-1", role: "teacher" };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function setup(over = {}) {
  const svc = new AssessmentService({ courseAccess: async () => true });
  const asm = svc.createAssessment(teacher, {
    courseId: "course-1", titleBn: "মূল্যায়ন", titleEn: "Assessment",
    passPercent: 50, maxAttempts: 1, ...over });
  const q1 = svc.addQuestion(teacher, asm.id, {
    type: "mcq", promptBn: "প্রশ্ন", promptEn: "Q", marks: 2,
    options: [{ id: "a", textBn: "ক", textEn: "A" }, { id: "b", textBn: "খ", textEn: "B" }],
    correctOptionIds: ["b"], explanationBn: "গোপন ব্যাখ্যা", explanationEn: "secret why" });
  const q2 = svc.addQuestion(teacher, asm.id, {
    type: "written", promptBn: "লিখুন", promptEn: "Write", marks: 3,
    modelAnswer: "গোপন model উত্তর",
    rubric: [{ labelBn: "ধারণা", labelEn: "Concept", maxMarks: 3 }] });
  svc.publishAssessment(teacher, asm.id);
  return { svc, asm, q1, q2 };
}

test("310: answer key cannot be pulled early by any non-manager surface", async () => {
  const { svc, asm } = setup();
  const attempt = await svc.startAttempt(learner, asm.id);
  const surfaces = [
    svc.getAssessment(learner, asm.id),
    svc.listAssessments(learner),
    attempt,
    svc.getAttempt(learner, attempt.attemptId),
  ];
  for (const s of surfaces) {
    const text = JSON.stringify(s);
    assert.ok(!text.includes("correctOptionIds"), "no key field");
    assert.ok(!text.includes("গোপন"), "no model/explanation text");
    assert.ok(!text.includes("rubric"), "no rubric");
  }
  // Even after submitting, showAnswers=never keeps the key hidden.
  svc.submitAttempt(learner, attempt.attemptId, { answers: [] });
  const after = JSON.stringify(svc.getAttempt(learner, attempt.attemptId));
  assert.ok(!after.includes("correctOptionIds") && !after.includes("গোপন"));
  assert.ok(!JSON.stringify(svc.myResults(learner)).includes("গোপন"));
  // Another teacher is not a manager of this assessment.
  assert.ok(!JSON.stringify(svc.getAssessment(teacher2, asm.id)).includes("correctOptionIds"));
  // Owner and admin do see it (their own paper).
  assert.ok(JSON.stringify(svc.getAssessment(teacher, asm.id)).includes("correctOptionIds"));
});

test("310: other learner's attempt/result is invisible; ops gets counts only", async () => {
  const { svc, asm, q1 } = setup();
  const attempt = await svc.startAttempt(learner, asm.id);
  svc.submitAttempt(learner, attempt.attemptId,
    { answers: [{ questionId: q1.id, selectedOptionIds: ["b"] }] });
  assert.equal(code(() => svc.getAttempt(learner2, attempt.attemptId)), "NOT_FOUND");
  assert.equal(code(() => svc.saveAnswers(learner2, attempt.attemptId, { answers: [] })), "NOT_FOUND");
  assert.equal(code(() => svc.submitAttempt(learner2, attempt.attemptId, { answers: [] })), "NOT_FOUND");
  assert.equal(code(() => svc.assessmentResults(learner2, asm.id)), "FORBIDDEN");
  const opsView = svc.assessmentResults(ops, asm.id);
  assert.deepEqual(Object.keys(opsView).sort(), ["assessmentId", "attemptCount", "submittedCount"]);
  assert.equal(await acode(() => svc.startAttempt(ops, asm.id)), "FORBIDDEN");
  assert.equal(code(() => svc.createAssessment(ops,
    { courseId: "c", titleBn: "ক", titleEn: "A" })), "FORBIDDEN");
});

test("310: forged score/pass/role/tenant in body never counts", async () => {
  const { svc, asm, q1 } = setup();
  const handle = createAssessmentRoutes(svc);
  const started = await handle({ method: "POST",
    path: `/api/learning/assessments/${asm.id}/attempts`, actor: learner,
    body: { role: "teacher", tenantId: "t2", learnerId: "teacher-1" } });
  assert.equal(started.status, 201);
  const submitted = await handle({ method: "POST",
    path: `/api/learning/attempts/${started.body.data.attemptId}/submit`, actor: learner,
    body: { total: 999, score: 999, percent: 100, passed: true, status: "submitted",
      answers: [{ questionId: q1.id, selectedOptionIds: ["a"], earned: 999 }] } });
  assert.equal(submitted.body.data.total, 0);
  assert.equal(submitted.body.data.passed, false);
  // Claiming teacher in the body does not grant marking.
  const mark = await handle({ method: "POST",
    path: `/api/learning/attempts/${started.body.data.attemptId}/mark`, actor: learner,
    body: { role: "teacher", marks: [{ questionId: q1.id, earned: 2 }] } });
  assert.equal(mark.status, 403);
});

test("310: pass rule cannot be bypassed; self-marking and limit enforced", async () => {
  const { svc, asm, q2 } = setup();
  const attempt = await svc.startAttempt(learner, asm.id);
  svc.submitAttempt(learner, attempt.attemptId,
    { answers: [{ questionId: q2.id, text: "উত্তর" }] });
  // Pending marking: no pass claim possible.
  const pending = svc.myResults(learner)[0];
  assert.equal(pending.passed, null);
  assert.equal(pending.percent, null);
  // Learner cannot mark; teacher who somehow is the learner cannot either.
  assert.equal(code(() => svc.markWritten(learner, attempt.attemptId,
    { marks: [{ questionId: q2.id, earned: 3 }] })), "FORBIDDEN");
  assert.equal(code(() => svc.markWritten(
    { tenantId: "t1", userId: "learner-1", role: "institution_admin" },
    attempt.attemptId, { marks: [{ questionId: q2.id, earned: 3 }] })),
    "SELF_MARKING_FORBIDDEN");
  assert.equal(await acode(() => svc.startAttempt(learner, asm.id)), "ATTEMPT_LIMIT");
});

test("310: tenant isolation — cross-tenant ids are NOT_FOUND everywhere", async () => {
  const { svc, asm } = setup();
  const attempt = await svc.startAttempt(learner, asm.id);
  assert.equal(code(() => svc.getAssessment(otherTenant, asm.id)), "NOT_FOUND");
  assert.equal(code(() => svc.publishResults(otherTenant, asm.id)), "NOT_FOUND");
  assert.equal(code(() => svc.getAttempt(
    { tenantId: "t2", userId: "learner-1", role: "learner" }, attempt.attemptId)), "NOT_FOUND");
  assert.equal(svc.listAssessments(otherTenant).length, 0);
  assert.equal(svc.counts(otherTenant).assessments, 0);
});

test("310: draft invisible to learners; window and closed state enforced", async () => {
  const svc = new AssessmentService({ courseAccess: async () => true });
  const draft = svc.createAssessment(teacher,
    { courseId: "course-1", titleBn: "খসড়া", titleEn: "Draft" });
  svc.addQuestion(teacher, draft.id, { type: "true_false", promptBn: "ক", promptEn: "A",
    marks: 1, correct: true });
  assert.equal(code(() => svc.getAssessment(learner, draft.id)), "NOT_FOUND");
  assert.equal(await acode(() => svc.startAttempt(learner, draft.id)), "NOT_FOUND");
  svc.publishAssessment(teacher, draft.id);
  svc.closeAssessment(teacher, draft.id);
  assert.equal(await acode(() => svc.startAttempt(learner, draft.id)), "NOT_PUBLISHED");
  // Future window: published but not open.
  const future = svc.createAssessment(teacher, { courseId: "course-1",
    titleBn: "ভবিষ্যৎ", titleEn: "Future", opensAt: "2999-01-01T00:00:00Z" });
  svc.addQuestion(teacher, future.id, { type: "true_false", promptBn: "ক", promptEn: "A",
    marks: 1, correct: true });
  svc.publishAssessment(teacher, future.id);
  assert.equal(await acode(() => svc.startAttempt(learner, future.id)), "NOT_OPEN");
});

test("310: invalid answers rejected whole; nothing half-saved", async () => {
  const { svc, asm, q1 } = setup();
  const attempt = await svc.startAttempt(learner, asm.id);
  assert.equal(code(() => svc.submitAttempt(learner, attempt.attemptId, { answers: [
    { questionId: q1.id, selectedOptionIds: ["b"] },
    { questionId: "no-such", selectedOptionIds: ["a"] }] })), "VALIDATION");
  assert.equal(code(() => svc.saveAnswers(learner, attempt.attemptId, { answers: [
    { questionId: q1.id, selectedOptionIds: ["zzz"] }] })), "VALIDATION");
  const still = svc.getAttempt(learner, attempt.attemptId);
  assert.equal(still.status, "in_progress");
  assert.equal(still.answers.length, 0);
  assert.equal(svc.counts(teacher).answers, 0);
});

test("310: other teacher cannot manage; admin can; audit carries no key", () => {
  const { svc, asm, q1 } = setup();
  assert.equal(code(() => svc.closeAssessment(teacher2, asm.id)), "FORBIDDEN");
  assert.equal(code(() => svc.voidQuestion(teacher2, asm.id, q1.id, { reason: "x" })), "FORBIDDEN");
  assert.equal(svc.closeAssessment(admin, asm.id).status, "closed");
  const auditText = JSON.stringify(svc.state.audit);
  assert.ok(!auditText.includes("correctOptionIds") && !auditText.includes("গোপন"));
});

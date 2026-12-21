// Steps 262-264: main flow, screen/API, edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionExamService } from "../service.js";
import { createInstitutionExamRoutes } from "../routes.js";
import { screenForExam, screenForExams } from "../screen.js";

const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const teacherMath = { tenantId: "t1", userId: "teacher-math", role: "teacher" };
const teacherBan = { tenantId: "t1", userId: "teacher-ban", role: "teacher" };
const student1 = { tenantId: "t1", userId: "u-s1", role: "student", studentId: "s1" };
const guardian1 = { tenantId: "t1", userId: "u-g1", role: "guardian", childStudentIds: ["s1"] };

function build(svc = new InstitutionExamService()) {
  const exam = svc.createExam(admin, {
    institutionId: "inst1", institutionType: "school", classId: "class-10",
    academicYear: 2026, nameBn: "অর্ধবার্ষিক পরীক্ষা", nameEn: "Half-yearly Exam",
    examType: "term", startsOn: "2026-06-01", endsOn: "2026-06-10",
  });
  const math = svc.addSubject(admin, exam.id, {
    subjectId: "math", nameBn: "গণিত", nameEn: "Mathematics", fullMarks: 100,
    passMarks: 33, examDate: "2026-06-02", evaluatorTeacherId: "teacher-math",
    questionPaperRef: "qp-secret-math",
  });
  const ban = svc.addSubject(admin, exam.id, {
    subjectId: "bangla", nameBn: "বাংলা", nameEn: "Bangla", fullMarks: 100,
    examDate: "2026-06-03", evaluatorTeacherId: "teacher-ban",
    questionPaperRef: "qp-secret-ban",
  });
  const c1 = svc.addCandidate(admin, exam.id, { studentId: "s1", roll: "1" });
  const c2 = svc.addCandidate(admin, exam.id, { studentId: "s2", roll: "2" });
  return { svc, exam, math, ban, c1, c2 };
}
function toMarking(ctx) {
  ctx.svc.transition(admin, ctx.exam.id, { to: "running" });
  ctx.svc.transition(admin, ctx.exam.id, { to: "marking" });
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("262 main flow: draft→running→marking→completed with counted marks", () => {
  const ctx = build();
  const { svc, exam, math, ban, c1, c2 } = ctx;
  assert.equal(svc.getExam(admin, exam.id).totalFullMarks, 200);
  toMarking(ctx);
  const r1 = svc.submitMarks(teacherMath, exam.id, { entries: [
    { candidateId: c1.id, subjectId: math.id, score: 88.5 },
    { candidateId: c2.id, subjectId: math.id, absent: true },
  ] });
  assert.deepEqual([r1.written, r1.markCount], [2, 2]);
  svc.submitMarks(teacherBan, exam.id, { entries: [
    { candidateId: c1.id, subjectId: ban.id, score: 91 },
    { candidateId: c2.id, subjectId: ban.id, score: 40 },
  ] });
  const done = svc.transition(admin, exam.id, { to: "completed" });
  assert.equal(done.status, "completed");
  assert.deepEqual(svc.counts(admin),
    { exams: 1, subjects: 2, candidates: 2, marks: 4, markHistory: 4, audit: 10 });
  // Student/guardian see own marks only after completion.
  const own = svc.getExam(student1, exam.id);
  assert.equal(own.marksVisible, true);
  assert.deepEqual(own.marks.map((m) => m.score).sort(), [88.5, 91]);
  assert.equal(svc.getExam(guardian1, exam.id).marks.length, 2);
  assert.ok(!JSON.stringify(own).includes("qp-secret"));
  assert.ok(!JSON.stringify(own).includes("s2"));
});

test("262 marks hidden before completion; teacher sees only own subject", () => {
  const ctx = build();
  toMarking(ctx);
  ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 70 }] });
  const own = ctx.svc.getExam(student1, ctx.exam.id);
  assert.equal(own.marksVisible, false);
  assert.equal(own.marks.length, 0);
  const t = ctx.svc.getExam(teacherMath, ctx.exam.id);
  assert.deepEqual(t.subjects.map((s) => s.subjectId), ["math"]);
  assert.ok(!JSON.stringify(t).includes("qp-secret"));
});

test("263 API + bn/en screens, empty state, escape, no exam DELETE", async () => {
  const svc = new InstitutionExamService();
  const handle = createInstitutionExamRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/institution-exams", actor: admin,
    body: { institutionId: "inst1", institutionType: "madrasa", classId: "c1",
      academicYear: 2026, nameBn: "পরীক্ষা <b>", nameEn: "Exam", examType: "term",
      status: "completed", tenantId: "evil", role: "owner" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft");
  const id = created.body.data.id;
  const subj = await handle({ method: "POST", path: `/api/institution-exams/${id}/subjects`,
    actor: admin, body: { subjectId: "math", nameBn: "গণিত", nameEn: "Mathematics",
      fullMarks: 100, evaluatorTeacherId: "teacher-math", questionPaperRef: "qp-x" } });
  assert.equal(subj.status, 201);
  const bn = await handle({ method: "GET", path: `/api/institution-exams/${id}/screen`, actor: admin });
  assert.ok(bn.body.html.includes("খসড়া") && bn.body.html.includes("গণিত"));
  assert.ok(bn.body.html.includes("44px") && !bn.body.html.includes("qp-x"));
  assert.ok(bn.body.html.includes("&lt;b&gt;"));
  const en = screenForExam(svc.getExam(admin, id), "en");
  assert.ok(en.includes("Draft") && en.includes("Mathematics"));
  assert.ok(screenForExams([], "bn").includes("এখনো কোনো পরীক্ষা নেই"));
  assert.equal((await handle({ method: "DELETE", path: `/api/institution-exams/${id}`, actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/institution-exams/nope", actor: admin })).status, 404);
});

test("264 above full marks, absent+score, other teacher, admin cannot mark", () => {
  const ctx = build();
  toMarking(ctx);
  assert.equal(code(() => ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 101 }] })), "MARK_ABOVE_FULL");
  assert.equal(code(() => ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, absent: true, score: 5 }] })), "VALIDATION");
  assert.equal(code(() => ctx.svc.submitMarks(teacherBan, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 5 }] })), "FORBIDDEN");
  assert.equal(code(() => ctx.svc.submitMarks(admin, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 5 }] })), "FORBIDDEN");
  assert.equal(ctx.svc.counts(admin).marks, 0); // nothing partial
});

test("264 batch atomicity, duplicate entry, idempotent resubmit, reasoned change", () => {
  const ctx = build();
  toMarking(ctx);
  assert.equal(code(() => ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 50 },
    { candidateId: ctx.c2.id, subjectId: ctx.math.id, score: 500 }] })), "MARK_ABOVE_FULL");
  assert.equal(ctx.svc.counts(admin).marks, 0);
  const payload = { idempotencyKey: "batch-1", entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 50 }] };
  ctx.svc.submitMarks(teacherMath, ctx.exam.id, payload);
  const again = ctx.svc.submitMarks(teacherMath, ctx.exam.id, payload);
  assert.equal(again.duplicate, true);
  assert.equal(ctx.svc.counts(admin).markHistory, 1);
  // Same value without key: duplicate counted, no new history.
  const same = ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 50 }] });
  assert.deepEqual([same.written, same.duplicates], [0, 1]);
  // Change needs a reason; with one, history keeps previous value.
  assert.equal(code(() => ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 55 }] })), "REASON_REQUIRED");
  ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 55, reason: "খাতা পুনঃগণনা" }] });
  const hist = ctx.svc.markHistory(admin, ctx.exam.id);
  assert.equal(hist.length, 2);
  assert.equal(hist[1].previousScore, 50);
  assert.equal(code(() => ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 1, reason: "ক" },
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 2, reason: "খ" }] })), "VALIDATION");
});

test("264 state locks: full-marks change, subject drop, completed immutable", () => {
  const ctx = build();
  ctx.svc.transition(admin, ctx.exam.id, { to: "running" });
  assert.equal(code(() => ctx.svc.updateSubject(admin, ctx.exam.id, ctx.math.id,
    { fullMarks: 50 })), "EXAM_LOCKED");
  assert.equal(code(() => ctx.svc.removeSubject(admin, ctx.exam.id, ctx.math.id)), "EXAM_LOCKED");
  assert.equal(code(() => ctx.svc.transition(admin, ctx.exam.id, { to: "completed" })),
    "INVALID_TRANSITION");
  ctx.svc.transition(admin, ctx.exam.id, { to: "marking" });
  const incomplete = (() => { try { ctx.svc.transition(admin, ctx.exam.id, { to: "completed" }); }
    catch (e) { return e; } })();
  assert.equal(incomplete.code, "INCOMPLETE_MARKS");
  assert.equal(incomplete.extra.missing, 4);
  for (const [t, s] of [[teacherMath, ctx.math], [teacherBan, ctx.ban]])
    ctx.svc.submitMarks(t, ctx.exam.id, { entries: [ctx.c1, ctx.c2].map((c) =>
      ({ candidateId: c.id, subjectId: s.id, score: 10 })) });
  ctx.svc.transition(admin, ctx.exam.id, { to: "completed" });
  assert.equal(code(() => ctx.svc.submitMarks(teacherMath, ctx.exam.id, { entries: [
    { candidateId: ctx.c1.id, subjectId: ctx.math.id, score: 11, reason: "x" }] })), "EXAM_LOCKED");
  assert.equal(code(() => ctx.svc.updateExam(admin, ctx.exam.id, { nameBn: "নতুন" })), "EXAM_LOCKED");
  assert.equal(code(() => ctx.svc.addCandidate(admin, ctx.exam.id, { studentId: "s9" })), "EXAM_LOCKED");
});

test("264 midway candidate, duplicate candidate/subject/name, empty start, evaluator gate", () => {
  const ctx = build();
  ctx.svc.transition(admin, ctx.exam.id, { to: "running" });
  const c3 = ctx.svc.addCandidate(admin, ctx.exam.id, { studentId: "s3", roll: "3" });
  assert.ok(c3.id);
  assert.equal(code(() => ctx.svc.addCandidate(admin, ctx.exam.id, { studentId: "s3" })),
    "DUPLICATE_CANDIDATE");
  const svc2 = new InstitutionExamService();
  const e2 = svc2.createExam(admin, { institutionId: "i", institutionType: "coaching",
    classId: "c", academicYear: 2026, nameBn: "মডেল", nameEn: "Model", examType: "model" });
  assert.equal(code(() => svc2.transition(admin, e2.id, { to: "running" })), "EMPTY_EXAM");
  svc2.addSubject(admin, e2.id, { subjectId: "m", nameBn: "গণিত", nameEn: "Math", fullMarks: 50 });
  assert.equal(code(() => svc2.addSubject(admin, e2.id,
    { subjectId: "m", nameBn: "গণিত", nameEn: "Math", fullMarks: 50 })), "DUPLICATE_SUBJECT");
  svc2.addCandidate(admin, e2.id, { studentId: "s1" });
  svc2.transition(admin, e2.id, { to: "running" });
  assert.equal(code(() => svc2.transition(admin, e2.id, { to: "marking" })), "EVALUATOR_MISSING");
  assert.equal(code(() => svc2.createExam(admin, { institutionId: "i", institutionType: "coaching",
    classId: "c", academicYear: 2026, nameBn: "অন্য", nameEn: "model", examType: "model" })),
    "DUPLICATE_NAME");
});

test("264 version conflict, audit-sink rollback, invalid inputs write nothing", () => {
  const ctx = build();
  assert.equal(code(() => ctx.svc.updateExam(admin, ctx.exam.id,
    { nameBn: "নতুন নাম", expectedVersion: 999 })), "VERSION_CONFLICT");
  const failing = new InstitutionExamService({ auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => failing.createExam(admin, { institutionId: "i",
    institutionType: "school", classId: "c", academicYear: 2026,
    nameBn: "ক", nameEn: "A", examType: "term" })), "AUDIT_UNAVAILABLE");
  assert.equal(failing.counts(admin).exams, 0);
  assert.equal(code(() => ctx.svc.addSubject(admin, ctx.exam.id,
    { subjectId: "x", nameBn: "ক", nameEn: "X", fullMarks: 0 })), "VALIDATION");
  assert.equal(code(() => ctx.svc.createExam(admin, { institutionId: "i",
    institutionType: " Hogwarts", classId: "c", academicYear: 2026,
    nameBn: "ক", nameEn: "A", examType: "term" })), "VALIDATION");
});

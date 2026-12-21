// Step 265: security — direct service/API attacks, screen bypassed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionExamService } from "../service.js";
import { createInstitutionExamRoutes } from "../routes.js";

const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const otherAdmin = { tenantId: "t2", userId: "admin2", role: "admin" };
const staff = { tenantId: "t1", userId: "staff1", role: "staff" };
const ops = { tenantId: "t1", userId: "ops1", role: "admin", isOps: true };
const teacherMath = { tenantId: "t1", userId: "teacher-math", role: "teacher" };
const outsiderTeacher = { tenantId: "t1", userId: "teacher-x", role: "teacher" };
const student2 = { tenantId: "t1", userId: "u-s2", role: "student", studentId: "s2" };
const strangerStudent = { tenantId: "t1", userId: "u-s9", role: "student", studentId: "s9" };
const guardianOther = { tenantId: "t1", userId: "u-g9", role: "guardian", childStudentIds: ["s9"] };

function build() {
  const svc = new InstitutionExamService();
  const exam = svc.createExam(admin, { institutionId: "inst1", institutionType: "school",
    classId: "class-10", academicYear: 2026, nameBn: "বার্ষিক", nameEn: "Annual",
    examType: "term" });
  const math = svc.addSubject(admin, exam.id, { subjectId: "math", nameBn: "গণিত",
    nameEn: "Mathematics", fullMarks: 100, evaluatorTeacherId: "teacher-math",
    questionPaperRef: "qp-top-secret" });
  const c1 = svc.addCandidate(admin, exam.id, { studentId: "s1", roll: "1" });
  const c2 = svc.addCandidate(admin, exam.id, { studentId: "s2", roll: "2" });
  svc.transition(admin, exam.id, { to: "running" });
  svc.transition(admin, exam.id, { to: "marking" });
  svc.submitMarks(teacherMath, exam.id, { entries: [
    { candidateId: c1.id, subjectId: math.id, score: 95 },
    { candidateId: c2.id, subjectId: math.id, score: 35 }] });
  svc.transition(admin, exam.id, { to: "completed" });
  return { svc, exam, math, c1, c2 };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("cross-tenant read/write/marks/audit all NOT_FOUND, list empty", () => {
  const { svc, exam, math, c1 } = build();
  assert.equal(code(() => svc.getExam(otherAdmin, exam.id)), "NOT_FOUND");
  assert.equal(code(() => svc.updateExam(otherAdmin, exam.id, { nameBn: "হ্যাক" })), "NOT_FOUND");
  assert.equal(code(() => svc.transition(otherAdmin, exam.id, { to: "running" })), "NOT_FOUND");
  assert.equal(code(() => svc.auditTrail(otherAdmin, exam.id)), "NOT_FOUND");
  assert.equal(code(() => svc.submitMarks(
    { tenantId: "t2", userId: "teacher-math", role: "teacher" }, exam.id,
    { entries: [{ candidateId: c1.id, subjectId: math.id, score: 1, reason: "x" }] })), "NOT_FOUND");
  assert.equal(svc.listExams(otherAdmin).length, 0);
  assert.equal(svc.counts(otherAdmin).exams, 0);
});

test("question-paper ref only for managers; never in other views/audit/errors", async () => {
  const { svc, exam } = build();
  assert.ok(JSON.stringify(svc.getExam(admin, exam.id)).includes("qp-top-secret"));
  for (const actor of [staff, ops, teacherMath, student2]) {
    assert.ok(!JSON.stringify(svc.getExam(actor, exam.id)).includes("qp-top-secret"), actor.role);
  }
  assert.ok(!JSON.stringify(svc.auditTrail(admin, exam.id)).includes("qp-top-secret"));
  const handle = createInstitutionExamRoutes(svc);
  const screen = await handle({ method: "GET",
    path: `/api/institution-exams/${exam.id}/screen`, actor: admin });
  assert.ok(!screen.body.html.includes("qp-top-secret"));
});

test("child data minimised: other student/guardian/stranger see nothing of s1", () => {
  const { svc, exam } = build();
  const own = svc.getExam(student2, exam.id);
  assert.deepEqual(own.candidates.map((c) => c.studentId), ["s2"]);
  assert.deepEqual(own.marks.map((m) => m.score), [35]);
  assert.ok(!JSON.stringify(own).includes('"score":95'));
  assert.equal(code(() => svc.getExam(strangerStudent, exam.id)), "NOT_FOUND");
  assert.equal(code(() => svc.getExam(guardianOther, exam.id)), "NOT_FOUND");
  assert.equal(svc.listExams(strangerStudent).length, 0);
  assert.equal(code(() => svc.getExam(outsiderTeacher, exam.id)), "NOT_FOUND");
});

test("role abuse: student/teacher/staff/ops cannot manage; ops read-only", () => {
  const { svc, exam } = build();
  for (const actor of [student2, teacherMath, staff, ops]) {
    assert.equal(code(() => svc.createExam(actor, { institutionId: "i",
      institutionType: "school", classId: "c", academicYear: 2026,
      nameBn: "ক", nameEn: "A", examType: "term" })), "FORBIDDEN", actor.role);
    assert.equal(code(() => svc.transition(actor, exam.id, { to: "running" })), "FORBIDDEN");
    assert.equal(code(() => svc.addCandidate(actor, exam.id, { studentId: "s7" })), "FORBIDDEN");
  }
  assert.ok(svc.getExam(ops, exam.id).id);
  assert.equal(code(() => svc.getExam(null, exam.id)), "UNAUTHENTICATED");
  assert.equal(code(() => svc.markHistory(student2, exam.id)), "FORBIDDEN");
  assert.equal(code(() => svc.auditTrail(teacherMath, exam.id)), "FORBIDDEN");
});

test("mass-assignment via API body cannot set status/tenant/role/score fields", async () => {
  const svc = new InstitutionExamService();
  const handle = createInstitutionExamRoutes(svc);
  const asStudent = await handle({ method: "POST", path: "/api/institution-exams",
    actor: student2, body: { institutionId: "i", institutionType: "school", classId: "c",
      academicYear: 2026, nameBn: "ক", nameEn: "A", examType: "term",
      role: "admin", tenantId: "t1", status: "completed" } });
  assert.equal(asStudent.status, 403);
  const created = await handle({ method: "POST", path: "/api/institution-exams", actor: admin,
    body: { institutionId: "i", institutionType: "school", classId: "c", academicYear: 2026,
      nameBn: "ক", nameEn: "A", examType: "term", status: "completed", version: 99 } });
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.version, 1);
});

test("mark tampering after completion and history/audit order are pinned", () => {
  const { svc, exam, math, c1 } = build();
  assert.equal(code(() => svc.submitMarks(teacherMath, exam.id, { entries: [
    { candidateId: c1.id, subjectId: math.id, score: 100, reason: "বাড়াতে চাই" }] })), "EXAM_LOCKED");
  const actions = svc.auditTrail(admin, exam.id).map((r) => r.action);
  assert.deepEqual(actions, ["exam.create", "subject.add", "candidate.add",
    "candidate.add", "exam.transition", "exam.transition", "marks.submit",
    "exam.transition"]);
  const hist = svc.markHistory(admin, exam.id);
  assert.equal(hist.length, 2);
  assert.ok(hist.every((h) => h.evaluatorTeacherId === "teacher-math"));
});

test("rate limit on mutations; idempotency key not leaked in views/audit", () => {
  let t = 1_000_000;
  const svc = new InstitutionExamService({ now: () => t });
  const exam = svc.createExam(admin, { institutionId: "i", institutionType: "school",
    classId: "c", academicYear: 2026, nameBn: "ক", nameEn: "A", examType: "term",
    idempotencyKey: "secret-key-1" });
  assert.ok(!JSON.stringify(svc.getExam(admin, exam.id)).includes("secret-key-1"));
  assert.ok(!JSON.stringify(svc.auditTrail(admin, exam.id)).includes("secret-key-1"));
  let limited = null;
  for (let i = 0; i < 200 && !limited; i++) {
    try {
      svc.addCandidate(admin, exam.id, { studentId: `sx${i}` });
    } catch (e) { limited = e.code; }
  }
  assert.equal(limited, "RATE_LIMITED");
  t += 61_000;
  assert.ok(svc.addCandidate(admin, exam.id, { studentId: "after-window" }).id);
});

test("name-as-id probing and unknown ids are NOT_FOUND, no candidate enumeration", () => {
  const { svc } = build();
  assert.equal(code(() => svc.getExam(admin, "Annual")), "NOT_FOUND");
  assert.equal(code(() => svc.getExam(student2, "s1")), "NOT_FOUND");
});

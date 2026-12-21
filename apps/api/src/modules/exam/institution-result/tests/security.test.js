// Step 270: Security — attacks run directly at service/API level,
// bypassing screens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionResultService } from "../service.js";
import { createInstitutionResultRoutes } from "../routes.js";

const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const admin2 = { tenantId: "t1", userId: "admin2", role: "admin" };
const staff = { tenantId: "t1", userId: "staff1", role: "staff" };
const teacher = { tenantId: "t1", userId: "teacher1", role: "teacher" };
const student1 = { tenantId: "t1", userId: "u-s1", role: "student", studentId: "s1" };
const student2 = { tenantId: "t1", userId: "u-s2", role: "student", studentId: "s2" };
const guardianOther = { tenantId: "t1", userId: "u-g9", role: "guardian", childStudentIds: ["s9"] };
const ops = { tenantId: "t1", userId: "ops1", role: "staff", isOps: true };
const otherTenant = { tenantId: "t2", userId: "admin1", role: "admin" };

const subjects = [
  { subjectId: "math", nameBn: "গণিত", nameEn: "Mathematics", fullMarks: 100, passMarks: 33 },
  { subjectId: "bangla", nameBn: "বাংলা", nameEn: "Bangla", fullMarks: 100, passMarks: 33 },
];
function build(publish = true) {
  const svc = new InstitutionResultService();
  const sheet = svc.createSheet(admin, {
    institutionId: "inst1", institutionType: "school", classId: "class-10",
    academicYear: 2026, examId: "exam-1", nameBn: "ফল", nameEn: "Result", subjects,
    candidates: [
      { studentId: "s1", marks: [{ subjectId: "math", score: 88 },
        { subjectId: "bangla", score: 91 }] },
      { studentId: "s2", marks: [{ subjectId: "math", score: 41 },
        { subjectId: "bangla", score: 44 }] },
    ],
  });
  if (publish) svc.publish(admin2, sheet.id);
  return { svc, sheet };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("270 pre-publish leak + other student's result are blocked", () => {
  const { svc, sheet } = build(false);
  assert.equal(code(() => svc.getSheet(student1, sheet.id)), "NOT_FOUND");
  assert.deepEqual(svc.listSheets(student1), []);
  svc.publish(admin2, sheet.id);
  const ownSheet = svc.getSheet(student1, sheet.id);
  // Structured check (a substring scan false-positives on UUIDs).
  assert.equal(ownSheet.entries.length, 1);
  assert.equal(ownSheet.entries[0].studentId, "s1");
  assert.ok(ownSheet.entries[0].subjects.every((s) => s.score !== 41));
  assert.equal(svc.getSheet(student2, sheet.id).entries[0].studentId, "s2");
  assert.equal(code(() => svc.getSheet(guardianOther, sheet.id)), "NOT_FOUND");
  assert.deepEqual(svc.listSheets(guardianOther), []);
  // Probing by a guessed/name id finds nothing.
  assert.equal(code(() => svc.getSheet(student1, "exam-1")), "NOT_FOUND");
});

test("270 merit manipulation: computed fields and rank cannot be injected", async () => {
  const svc = new InstitutionResultService();
  const handle = createInstitutionResultRoutes(svc);
  const r = await handle({ method: "POST", path: "/api/institution-results",
    actor: admin, body: {
      institutionId: "inst1", institutionType: "school", classId: "class-10",
      academicYear: 2026, examId: "exam-1", nameBn: "ফল", nameEn: "Result",
      subjects, status: "published",
      candidates: [{ studentId: "s1", total: 200, rank: 1, gpa: 5,
        status: "passed",
        marks: [{ subjectId: "math", score: 10, grade: "A+" },
          { subjectId: "bangla", score: 10 }] }],
    } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.status, "draft");
  assert.deepEqual([r.body.data.entries[0].total, r.body.data.entries[0].rank,
    r.body.data.entries[0].status], [20, null, "failed"]);
});

test("270 cross-tenant read/publish/correct/audit all NOT_FOUND", () => {
  const { svc, sheet } = build(false);
  assert.equal(code(() => svc.getSheet(otherTenant, sheet.id)), "NOT_FOUND");
  assert.equal(code(() => svc.publish(otherTenant, sheet.id)), "NOT_FOUND");
  assert.equal(code(() => svc.requestCorrection(otherTenant, sheet.id,
    { reason: "x", changes: [{ studentId: "s1", subjectId: "math", score: 100 }] })),
    "NOT_FOUND");
  assert.equal(code(() => svc.auditTrail(otherTenant, sheet.id)), "NOT_FOUND");
  assert.deepEqual(svc.listSheets(otherTenant), []);
  assert.equal(svc.getSheet(admin, sheet.id).status, "draft");
});

test("270 role abuse: staff/teacher/student/ops cannot mutate; teacher sees no rows", () => {
  const { svc, sheet } = build(false);
  for (const actor of [staff, teacher, student1, ops]) {
    assert.equal(code(() => svc.publish(actor, sheet.id)), "FORBIDDEN");
    assert.equal(code(() => svc.withdraw(actor, sheet.id, { reason: "x" })), "FORBIDDEN");
    assert.equal(code(() => svc.requestCorrection(actor, sheet.id,
      { reason: "x", changes: [{ studentId: "s1", subjectId: "math", score: 100 }] })),
      "FORBIDDEN");
  }
  assert.equal(code(() => svc.createSheet(student1, {})), "FORBIDDEN");
  assert.equal(code(() => svc.getSheet(null, sheet.id)), "UNAUTHENTICATED");
  const teacherView = svc.getSheet(teacher, sheet.id);
  assert.deepEqual(teacherView.entries, []);
  assert.equal(teacherView.summary.candidates, 2);
  assert.ok(!JSON.stringify(teacherView).includes('"s1"'));
  // Staff reads the board but cannot see revisions/audit; ops reads only.
  assert.equal(svc.getSheet(staff, sheet.id).entries.length, 2);
  assert.equal(code(() => svc.revisions(staff, sheet.id)), "FORBIDDEN");
  assert.equal(code(() => svc.auditTrail(staff, sheet.id)), "FORBIDDEN");
  assert.equal(svc.auditTrail(ops, sheet.id).length, 1);
});

test("270 tamper detection: edited entry fails verify; audit order intact", () => {
  const { svc, sheet } = build();
  assert.equal(svc.verify(admin, sheet.id).ok, true);
  svc.state.sheets[0].revisions[0].entries[0].total = 200;
  assert.equal(svc.verify(admin, sheet.id).ok, false);
  const { svc: svc2, sheet: sheet2 } = build();
  const req = svc2.requestCorrection(admin, sheet2.id,
    { reason: "যোগে ভুল", changes: [{ studentId: "s2", subjectId: "math", score: 42 }] });
  svc2.decideCorrection(admin2, sheet2.id, req.correctionId, true);
  assert.deepEqual(svc2.auditTrail(admin, sheet2.id).map((r) => r.action),
    ["result.create", "result.publish", "result.correction.request",
     "result.correction.apply", "result.correction.approve"]);
  assert.equal(svc2.verify(admin, sheet2.id).ok, true);
});

test("270 idempotency, version conflict and audit-sink rollback", () => {
  const svc = new InstitutionResultService();
  const input = { institutionId: "inst1", institutionType: "school",
    classId: "class-10", academicYear: 2026, examId: "exam-1",
    nameBn: "ফল", nameEn: "Result", subjects, idempotencyKey: "k1",
    candidates: [{ studentId: "s1", marks: [{ subjectId: "math", score: 50 },
      { subjectId: "bangla", score: 50 }] }] };
  const first = svc.createSheet(admin, input);
  const again = svc.createSheet(admin, input);
  assert.equal(again.duplicate, true);
  assert.equal(again.id, first.id);
  assert.equal(svc.counts(admin).sheets, 1);
  assert.equal(code(() => svc.createSheet(admin,
    { ...input, examId: "exam-2" })), "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => svc.publish(admin2, first.id, { expectedVersion: 99 })),
    "VERSION_CONFLICT");
  const broken = new InstitutionResultService({
    auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => broken.createSheet(admin,
    { ...input, idempotencyKey: undefined })), "AUDIT_UNAVAILABLE");
  assert.equal(broken.state.sheets.length, 0);
});

test("270 rate limit on mutations", () => {
  let t = 1_000_000;
  const svc = new InstitutionResultService({ now: () => t });
  const { sheet } = (() => {
    const s = svc.createSheet(admin, { institutionId: "inst1",
      institutionType: "school", classId: "class-10", academicYear: 2026,
      examId: "exam-1", nameBn: "ফল", nameEn: "Result", subjects,
      candidates: [{ studentId: "s1", marks: [{ subjectId: "math", score: 50 },
        { subjectId: "bangla", score: 50 }] }] });
    return { sheet: s };
  })();
  let limited = null;
  for (let i = 0; i < 200 && !limited; i++) {
    try {
      svc.requestCorrection(admin, sheet.id, { reason: "পরীক্ষা",
        changes: [{ studentId: "s1", subjectId: "math", score: i % 2 ? 50 : 51 }] });
    } catch (e) { limited = e.code; }
  }
  assert.equal(limited, "RATE_LIMITED");
  t += 61_000;
  const r = svc.requestCorrection(admin, sheet.id, { reason: "আবার",
    changes: [{ studentId: "s1", subjectId: "math", score: 52 }] });
  assert.equal(r.applied, true);
});

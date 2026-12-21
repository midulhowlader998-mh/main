// Step 225 Security: attacks run directly at service/API level,
// bypassing any screen hiding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SubjectService } from "../service.js";
import { createSubjectRoutes } from "../routes.js";

const admin = { accountId: "admin-1", tenantId: "t1", role: "admin" };
const base = { tenantId: "t1", actor: admin, institutionId: "inst-1",
  institutionType: "school", code: "ban-101", nameBn: "বাংলা",
  nameEn: "Bangla" };
const throws = (fn, code) =>
  assert.throws(fn, (e) => e.code === code, `expected ${code}`);

function seeded() {
  const s = new SubjectService();
  const sub = s.createSubject(base);
  const link = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-6", nature: "optional",
    choiceGroup: "fourth" });
  return { s, sub, link };
}

test("225: cross-tenant read/write/assign/choose/audit all NOT_FOUND", () => {
  const { s, sub, link } = seeded();
  const foreign = { accountId: "admin-9", tenantId: "t2", role: "admin" };
  throws(() => s.getSubject({ tenantId: "t2", actor: foreign,
    subjectId: sub.id }), "NOT_FOUND");
  throws(() => s.getSubject({ tenantId: "t1", actor: foreign,
    subjectId: sub.id }), "NOT_FOUND"); // claiming victim tenant
  throws(() => s.updateSubject({ tenantId: "t2", actor: foreign,
    subjectId: sub.id, nameEn: "Hacked" }), "NOT_FOUND");
  throws(() => s.deactivateSubject({ tenantId: "t2", actor: foreign,
    subjectId: sub.id, acknowledgeUse: true }), "NOT_FOUND");
  throws(() => s.assignTeacher({ tenantId: "t2", actor: foreign,
    classSubjectId: link.id, teacherId: "teacher-9" }), "NOT_FOUND");
  throws(() => s.chooseOptional({ tenantId: "t2", actor: foreign,
    classSubjectId: link.id, studentId: "student-9" }), "NOT_FOUND");
  throws(() => s.auditForSubject({ tenantId: "t2", actor: foreign,
    subjectId: sub.id }), "NOT_FOUND");
  assert.equal(s.listSubjects({ tenantId: "t2", actor: foreign,
    institutionId: "inst-1" }).total, 0);
  assert.equal(s.getSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id }).status, "active");
});

test("225: non-managers cannot create/edit/deactivate/assign/link", () => {
  const { s, sub, link } = seeded();
  for (const role of ["teacher", "student", "guardian", "staff",
      "viewer"]) {
    const actor = { accountId: `${role}-1`, tenantId: "t1", role };
    throws(() => s.createSubject({ ...base, actor, code: "x-1",
      nameBn: "অন্য", nameEn: "Other" }), "FORBIDDEN");
    throws(() => s.updateSubject({ tenantId: "t1", actor,
      subjectId: sub.id, nameEn: "Hacked" }), "FORBIDDEN");
    throws(() => s.deactivateSubject({ tenantId: "t1", actor,
      subjectId: sub.id, acknowledgeUse: true }), "FORBIDDEN");
    throws(() => s.linkClassSubject({ tenantId: "t1", actor,
      subjectId: sub.id, classId: "class-7" }), "FORBIDDEN");
    throws(() => s.assignTeacher({ tenantId: "t1", actor,
      classSubjectId: link.id, teacherId: "teacher-1" }), "FORBIDDEN");
    // Marks-structure change without permission is refused too.
    throws(() => s.updateClassSubject({ tenantId: "t1", actor,
      classSubjectId: link.id,
      marksStructure: { fullMarks: 10 } }), "FORBIDDEN");
  }
  throws(() => s.createSubject({ ...base, actor: null }),
    "UNAUTHENTICATED");
});

test("225: mass-assignment and role escalation in body are dropped", async () => {
  const s = new SubjectService();
  const handle = createSubjectRoutes(s);
  const student = { accountId: "student-1", tenantId: "t1",
    role: "student" };
  const denied = await handle({ method: "POST",
    path: "/api/academic/subjects", tenantId: "t1", actor: student,
    body: { institutionId: "inst-1", institutionType: "school",
      code: "ban-101", nameBn: "বাংলা", nameEn: "Bangla",
      role: "admin", isOps: true } });
  assert.equal(denied.status, 403);
  const created = await handle({ method: "POST",
    path: "/api/academic/subjects", tenantId: "t1", actor: admin,
    body: { institutionId: "inst-1", institutionType: "school",
      code: "ban-101", nameBn: "বাংলা", nameEn: "Bangla",
      status: "inactive", version: 99, ordinal: 99,
      createdBy: "someone-else", tenantId: "evil" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "active");
  assert.equal(created.body.data.version, 1);
  assert.equal(created.body.data.ordinal, 1);
  assert.equal(created.body.data.createdBy, "admin-1");
  assert.equal(created.body.data.tenantId, "t1");
});

test("225: subject list leaks no internal structure to non-managers", () => {
  const { s, link } = seeded();
  const student = { accountId: "student-1", tenantId: "t1",
    role: "student" };
  const item = s.listSubjects({ tenantId: "t1", actor: student,
    institutionId: "inst-1" }).items[0];
  for (const field of ["tenantId", "createdBy", "version",
      "deactivationReason", "institutionId"])
    assert.equal(item[field], undefined, field);
  const linkView = s.listClassSubjects({ tenantId: "t1", actor: student,
    classId: "class-6" }).items[0];
  for (const field of ["tenantId", "createdBy", "version",
      "activeChoices"])
    assert.equal(linkView[field], undefined, field);
  assert.equal(linkView.id, link.id);
});

test("225: marks guard refuses inactive subject and ended link", () => {
  const { s, sub, link } = seeded();
  assert.equal(s.assertMarksAllowed({ tenantId: "t1", actor: admin,
    classSubjectId: link.id }).subjectId, sub.id);
  s.deactivateSubject({ tenantId: "t1", actor: admin, subjectId: sub.id,
    acknowledgeUse: true });
  throws(() => s.assertMarksAllowed({ tenantId: "t1", actor: admin,
    classSubjectId: link.id }), "SUBJECT_INACTIVE");
  s.reactivateSubject({ tenantId: "t1", actor: admin, subjectId: sub.id });
  s.unlinkClassSubject({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, acknowledgeUse: true });
  throws(() => s.assertMarksAllowed({ tenantId: "t1", actor: admin,
    classSubjectId: link.id }), "SUBJECT_INACTIVE");
});

test("225: code guessing finds nothing; search input is literal", () => {
  const { s } = seeded();
  throws(() => s.getSubject({ tenantId: "t1", actor: admin,
    subjectId: "ban-101" }), "NOT_FOUND");
  assert.equal(s.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", query: "%' OR '1'='1" }).total, 0);
  throws(() => s.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", query: "x".repeat(101) }), "VALIDATION");
});

test("225: ops reads but never mutates", () => {
  const { s, sub } = seeded();
  const ops = { accountId: "ops-1", tenantId: "t1", role: "admin",
    isOps: true };
  assert.equal(s.getSubject({ tenantId: "t1", actor: ops,
    subjectId: sub.id }).code, "ban-101");
  throws(() => s.createSubject({ ...base, actor: ops, code: "x-1",
    nameBn: "অন্য", nameEn: "Other" }), "FORBIDDEN");
  throws(() => s.deactivateSubject({ tenantId: "t1", actor: ops,
    subjectId: sub.id, acknowledgeUse: true }), "FORBIDDEN");
});

test("225: child data — choice roster and other students stay private", () => {
  const { s, link } = seeded();
  const student1 = { accountId: "student-1", tenantId: "t1",
    role: "student" };
  const student2 = { accountId: "student-2", tenantId: "t1",
    role: "student" };
  const choice = s.chooseOptional({ tenantId: "t1", actor: student1,
    classSubjectId: link.id });
  // Student 2 sees no roster rows; student 1 sees only their own.
  assert.equal(s.listChoices({ tenantId: "t1", actor: student2,
    classSubjectId: link.id }).length, 0);
  assert.equal(s.listChoices({ tenantId: "t1", actor: student1,
    classSubjectId: link.id }).length, 1);
  // Student 2 cannot drop or view student 1's subjects/choice.
  throws(() => s.dropChoice({ tenantId: "t1", actor: student2,
    classSubjectId: link.id, choiceId: choice.id }), "FORBIDDEN");
  throws(() => s.studentSubjects({ tenantId: "t1", actor: student2,
    classId: "class-6", studentId: "student-1" }), "FORBIDDEN");
  // A teacher not assigned to the subject gets no roster either.
  const outsider = { accountId: "teacher-9", tenantId: "t1",
    role: "teacher" };
  assert.equal(s.listChoices({ tenantId: "t1", actor: outsider,
    classSubjectId: link.id }).length, 0);
  // Guardian without a proven link cannot act for the child.
  throws(() => s.chooseOptional({ tenantId: "t1",
    actor: { accountId: "guardian-1", tenantId: "t1", role: "guardian" },
    classSubjectId: link.id, studentId: "student-2" }), "FORBIDDEN");
});

test("225: ending another link's assignment/choice is NOT_FOUND", () => {
  const { s, sub, link } = seeded();
  const other = s.createSubject({ ...base, code: "eng-102",
    nameBn: "ইংরেজি", nameEn: "English" });
  const otherLink = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: other.id, classId: "class-6", nature: "optional" });
  const assignment = s.assignTeacher({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, teacherId: "teacher-1" });
  throws(() => s.endTeacherAssignment({ tenantId: "t1", actor: admin,
    classSubjectId: otherLink.id, assignmentId: assignment.id }),
    "NOT_FOUND");
  assert.equal(s.listSubjectTeachers({ tenantId: "t1", actor: admin,
    classSubjectId: link.id }).length, 1);
  assert.equal(sub.code, "ban-101");
});

test("225: audit records who/what; keys never leak; rate limit holds", () => {
  let clock = new Date("2026-12-21T00:00:00Z");
  const s = new SubjectService({ now: () => clock });
  const sub = s.createSubject({ ...base, idempotencyKey: "secret-key-1" });
  s.linkClassSubject({ tenantId: "t1", actor: admin, subjectId: sub.id,
    classId: "class-6" });
  const audit = s.auditForSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id });
  assert.deepEqual(audit.map((a) => a.action),
    ["subject.create", "class_subject.link"]);
  assert.equal(JSON.stringify(audit).includes("secret-key-1"), false);
  throws(() => s.auditForSubject({ tenantId: "t1",
    actor: { accountId: "teacher-1", tenantId: "t1", role: "teacher" },
    subjectId: sub.id }), "FORBIDDEN");
  // 120 mutations/minute per actor, then RATE_LIMITED; window passes.
  const limited = new SubjectService({ now: () => clock });
  for (let i = 0; i < 120; i += 1)
    limited.createSubject({ ...base, code: `s-${i}`,
      nameBn: `বিষয় ${i}`, nameEn: `Subject ${i}` });
  throws(() => limited.createSubject({ ...base, code: "s-121",
    nameBn: "বিষয় ১২১", nameEn: "Subject 121" }), "RATE_LIMITED");
  clock = new Date(clock.getTime() + 61_000);
  assert.equal(limited.createSubject({ ...base, code: "s-121",
    nameBn: "বিষয় ১২১", nameEn: "Subject 121" }).code, "s-121");
});

// Steps 221-224 QA: design rules, core flow, screen/API, edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SubjectService, INSTITUTION_TYPES } from "../service.js";
import { createSubjectRoutes } from "../routes.js";
import { screenForSubjects } from "../screen.js";

const admin = { accountId: "admin-1", tenantId: "t1", role: "admin" };
const teacher = { accountId: "teacher-1", tenantId: "t1", role: "teacher" };
const student = { accountId: "student-1", tenantId: "t1", role: "student" };
const base = { tenantId: "t1", actor: admin, institutionId: "inst-1",
  institutionType: "school", category: "language", code: "ban-101",
  nameBn: "বাংলা", nameEn: "Bangla" };
const throws = (fn, code) =>
  assert.throws(fn, (e) => e.code === code, `expected ${code}`);

// ---- 222 core flow ------------------------------------------------------
test("222: every institution type keeps its own subject catalog", () => {
  const s = new SubjectService();
  let n = 0;
  for (const type of INSTITUTION_TYPES) {
    n += 1;
    const sub = s.createSubject({ ...base, institutionId: `inst-${type}`,
      institutionType: type, code: `sub-${n}`,
      nameBn: `বিষয় ${n}`, nameEn: `Subject ${n}` });
    assert.equal(sub.status, "active");
    assert.equal(sub.ordinal, 1);
  }
  assert.equal(n, 10);
  throws(() => s.createSubject({ ...base, institutionType: "shop" }),
    "VALIDATION");
});

test("222: create, read back, list order, search bn/en/code", () => {
  const s = new SubjectService();
  const a = s.createSubject(base);
  const b = s.createSubject({ ...base, code: "eng-102",
    nameBn: "ইংরেজি", nameEn: "English" });
  assert.equal(s.getSubject({ tenantId: "t1", actor: admin,
    subjectId: a.id }).nameBn, "বাংলা");
  const list = s.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" });
  assert.deepEqual(list.items.map((x) => x.code), ["ban-101", "eng-102"]);
  assert.equal(s.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", query: "ইংরেজি" }).total, 1);
  assert.equal(s.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", query: "ENGLISH" }).total, 1);
  assert.equal(s.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", query: "ban-" }).items[0].id, a.id);
  assert.equal(b.ordinal, 2);
});

test("222: same subject links many classes; nature/marks per class", () => {
  const s = new SubjectService();
  const math = s.createSubject({ ...base, code: "math-109",
    category: "mathematics", nameBn: "গণিত", nameEn: "Mathematics" });
  const l6 = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: math.id, classId: "class-6" });
  const l9 = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: math.id, classId: "class-9", nature: "optional",
    choiceGroup: "fourth", creditHours: 3,
    marksStructure: { fullMarks: 100, passMarks: 33, components: [
      { key: "written", nameBn: "লিখিত", nameEn: "Written", marks: 70 },
      { key: "mcq", nameBn: "বহুনির্বাচনি", nameEn: "MCQ", marks: 30 } ] } });
  assert.equal(l6.nature, "compulsory");
  assert.equal(l6.marksStructure.fullMarks, 100); // default foundation
  assert.equal(l9.nature, "optional");
  assert.equal(l9.marksStructure.components.length, 2);
  // Re-linking the same subject to the same class returns the same row.
  const again = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: math.id, classId: "class-6" });
  assert.equal(again.id, l6.id);
  assert.equal(again.duplicate, true);
  assert.equal(s.getSubject({ tenantId: "t1", actor: admin,
    subjectId: math.id }).activeClassLinks, 2);
  // Class without subjects: honest empty list, not an error.
  assert.equal(s.listClassSubjects({ tenantId: "t1", actor: admin,
    classId: "class-empty" }).total, 0);
});

test("222: teacher assignment, teacher view, end + reassign history", () => {
  const s = new SubjectService();
  const sub = s.createSubject(base);
  const link = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-6" });
  // Subject without a teacher is a valid, visible state (0 teachers).
  assert.equal(link.activeTeachers, 0);
  const a1 = s.assignTeacher({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, teacherId: "teacher-1" });
  const dup = s.assignTeacher({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, teacherId: "teacher-1" });
  assert.equal(dup.id, a1.id);
  assert.equal(dup.duplicate, true);
  assert.equal(s.teacherSubjects({ tenantId: "t1", actor: teacher })
    .total, 1);
  s.endTeacherAssignment({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, assignmentId: a1.id, reason: "বদলি" });
  assert.equal(s.teacherSubjects({ tenantId: "t1", actor: teacher })
    .total, 0);
  s.assignTeacher({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, teacherId: "teacher-1" });
  assert.equal(s.listSubjectTeachers({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, includeEnded: true }).length, 2);
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).activeTeacherAssignments, 1);
});

test("222: optional choice, group rule, student view, drop + rechoose", () => {
  const s = new SubjectService();
  const ban = s.createSubject(base);
  const agri = s.createSubject({ ...base, code: "agri-134",
    category: "vocational", nameBn: "কৃষি শিক্ষা", nameEn: "Agriculture" });
  const ict = s.createSubject({ ...base, code: "ict-154",
    category: "technical", nameBn: "তথ্য প্রযুক্তি", nameEn: "ICT" });
  const lBan = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: ban.id, classId: "class-9" });
  const lAgri = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: agri.id, classId: "class-9", nature: "optional",
    choiceGroup: "fourth" });
  const lIct = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: ict.id, classId: "class-9", nature: "optional",
    choiceGroup: "fourth" });
  // Compulsory needs no choice; double choice returns the same row;
  // a second subject from the same group conflicts.
  throws(() => s.chooseOptional({ tenantId: "t1", actor: student,
    classSubjectId: lBan.id }), "NOT_OPTIONAL");
  const c1 = s.chooseOptional({ tenantId: "t1", actor: student,
    classSubjectId: lAgri.id });
  assert.equal(s.chooseOptional({ tenantId: "t1", actor: student,
    classSubjectId: lAgri.id }).duplicate, true);
  throws(() => s.chooseOptional({ tenantId: "t1", actor: student,
    classSubjectId: lIct.id }), "OPTIONAL_GROUP_CONFLICT");
  // Student view: compulsory + chosen optional, not the unchosen one.
  const view = s.studentSubjects({ tenantId: "t1", actor: student,
    classId: "class-9" });
  assert.deepEqual(view.items.map((x) => x.code), ["ban-101", "agri-134"]);
  s.dropChoice({ tenantId: "t1", actor: student,
    classSubjectId: lAgri.id, choiceId: c1.id });
  s.chooseOptional({ tenantId: "t1", actor: student,
    classSubjectId: lIct.id });
  assert.deepEqual(s.studentSubjects({ tenantId: "t1", actor: student,
    classId: "class-9" }).items.map((x) => x.code),
    ["ban-101", "ict-154"]);
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).activeChoices, 1);
});

test("222: full-permutation reorder for subjects and class links", () => {
  const s = new SubjectService();
  const a = s.createSubject(base);
  const b = s.createSubject({ ...base, code: "eng-102",
    nameBn: "ইংরেজি", nameEn: "English" });
  const reordered = s.reorderSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", orderedIds: [b.id, a.id] });
  assert.deepEqual(reordered.map((x) => x.code), ["eng-102", "ban-101"]);
  const l1 = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: a.id, classId: "class-6" });
  const l2 = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: b.id, classId: "class-6" });
  const links = s.reorderClassSubjects({ tenantId: "t1", actor: admin,
    classId: "class-6", orderedIds: [l2.id, l1.id] });
  assert.deepEqual(links.map((x) => x.ordinal), [1, 2]);
});

// ---- 223 screen/API ------------------------------------------------------
test("223: API create/list/patch/link/assign/choose, fake fields dropped", async () => {
  const s = new SubjectService();
  const handle = createSubjectRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/academic/subjects", tenantId: "t1", actor: admin,
    body: { institutionId: "inst-1", institutionType: "school",
      code: "ban-101", nameBn: "বাংলা", nameEn: "Bangla",
      status: "inactive", tenantId: "evil", role: "owner",
      ordinal: 99 } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "active");
  assert.equal(created.body.data.ordinal, 1);
  const id = created.body.data.id;
  const list = await handle({ method: "GET",
    path: "/api/academic/subjects", tenantId: "t1", actor: admin,
    query: { institutionId: "inst-1" } });
  assert.equal(list.status, 200);
  assert.match(list.body.screen, /বাংলা/);
  assert.match(list.body.screen, /সক্রিয়/);
  assert.match(list.body.screen, /min-height:44px/);
  const en = await handle({ method: "GET",
    path: "/api/academic/subjects", tenantId: "t1", actor: admin,
    query: { institutionId: "inst-1", locale: "en" } });
  assert.match(en.body.screen, /Bangla/);
  assert.match(en.body.screen, /Active/);
  const patched = await handle({ method: "PATCH",
    path: `/api/academic/subjects/${id}`, tenantId: "t1", actor: admin,
    body: { nameEn: "Bangla Language" } });
  assert.equal(patched.body.data.nameEn, "Bangla Language");
  const link = await handle({ method: "POST",
    path: "/api/academic/class-subjects", tenantId: "t1", actor: admin,
    body: { subjectId: id, classId: "class-6", nature: "compulsory" } });
  assert.equal(link.status, 201);
  const assigned = await handle({ method: "POST",
    path: `/api/academic/class-subjects/${link.body.data.id}/teachers`,
    tenantId: "t1", actor: admin, body: { teacherId: "teacher-1" } });
  assert.equal(assigned.status, 201);
  const mine = await handle({ method: "GET",
    path: "/api/academic/teacher-subjects", tenantId: "t1",
    actor: teacher });
  assert.equal(mine.body.data.total, 1);
  assert.match(mine.body.screen, /আবশ্যিক/);
  assert.match(mine.body.screen, /পূর্ণমান 100/);
  const audit = await handle({ method: "GET",
    path: `/api/academic/subjects/${id}/audit`, tenantId: "t1",
    actor: admin });
  assert.deepEqual(audit.body.data.map((x) => x.action),
    ["subject.create", "subject.update", "class_subject.link",
      "subject_teacher.assign"]);
  assert.equal((await handle({ method: "DELETE",
    path: `/api/academic/subjects/${id}`, tenantId: "t1", actor: admin }))
    .status, 405); // no hard-delete path
  assert.equal((await handle({ method: "GET", path: "/api/academic/nope",
    tenantId: "t1", actor: admin })).status, 404);
});

test("223: empty screen is honest; names are HTML-escaped", () => {
  assert.match(screenForSubjects([], "bn"), /এখনো কোনো বিষয় নেই/);
  assert.match(screenForSubjects([], "en"), /No subjects yet/);
  const html = screenForSubjects([{ id: "x1", code: "a-1",
    nameBn: "<script>alert(1)</script>", nameEn: "X",
    status: "active" }], "bn");
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test("223: role-scoped reads — student catalog, no teacher roster", () => {
  const s = new SubjectService();
  const sub = s.createSubject(base);
  const link = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-6" });
  s.assignTeacher({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, teacherId: "teacher-1" });
  // Student sees the catalog but no internal fields, no teacher list.
  const seen = s.listSubjects({ tenantId: "t1", actor: student,
    institutionId: "inst-1" }).items[0];
  assert.equal(seen.code, "ban-101");
  assert.equal(seen.tenantId, undefined);
  assert.equal(seen.createdBy, undefined);
  throws(() => s.listSubjectTeachers({ tenantId: "t1", actor: student,
    classSubjectId: link.id }), "FORBIDDEN");
  // Another teacher cannot read this teacher's subjects.
  throws(() => s.teacherSubjects({ tenantId: "t1",
    actor: { accountId: "teacher-2", tenantId: "t1", role: "teacher" },
    teacherId: "teacher-1" }), "FORBIDDEN");
});

// ---- 224 edge cases -------------------------------------------------------
test("224: invalid input writes nothing (whitespace, Bangla code, marks)", () => {
  const s = new SubjectService();
  throws(() => s.createSubject({ ...base, nameBn: "   " }), "VALIDATION");
  throws(() => s.createSubject({ ...base, nameEn: "x".repeat(121) }),
    "VALIDATION");
  throws(() => s.createSubject({ ...base, code: "বাংলা-১০১" }),
    "VALIDATION");
  throws(() => s.createSubject({ ...base, code: "BAN 101" }),
    "VALIDATION");
  throws(() => s.createSubject({ ...base, category: "magic" }),
    "VALIDATION");
  assert.equal(s.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).total, 0);
  // Excess whitespace is normalised, not stored.
  const sub = s.createSubject({ ...base, nameBn: "  বাংলা   সাহিত্য " });
  assert.equal(sub.nameBn, "বাংলা সাহিত্য");
  // Marks structure must add up.
  throws(() => s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-6",
    marksStructure: { fullMarks: 100, components: [
      { key: "written", nameBn: "লিখিত", nameEn: "Written",
        marks: 60 } ] } }), "MARKS_STRUCTURE_INVALID");
  throws(() => s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-6",
    marksStructure: { fullMarks: 50, passMarks: 60 } }),
    "MARKS_STRUCTURE_INVALID");
  assert.equal(s.listClassSubjects({ tenantId: "t1", actor: admin,
    classId: "class-6" }).total, 0);
});

test("224: duplicate code/name blocked; other institution/tenant fine", () => {
  const s = new SubjectService();
  s.createSubject(base);
  throws(() => s.createSubject({ ...base, nameBn: "অন্য",
    nameEn: "Other" }), "DUPLICATE_CODE");
  throws(() => s.createSubject({ ...base, code: "ban-102",
    nameEn: "Other" }), "DUPLICATE_NAME");
  throws(() => s.createSubject({ ...base, code: "ban-103",
    nameBn: "অন্য", nameEn: " bangla " }), "DUPLICATE_NAME");
  const otherInst = s.createSubject({ ...base, institutionId: "inst-2" });
  assert.equal(otherInst.code, "ban-101");
  const otherTenant = s.createSubject({ ...base, tenantId: "t2",
    actor: { accountId: "admin-9", tenantId: "t2", role: "admin" } });
  assert.equal(otherTenant.code, "ban-101");
});

test("224: idempotent create/link; different payload conflicts", () => {
  const s = new SubjectService();
  const a = s.createSubject({ ...base, idempotencyKey: "k-1" });
  const b = s.createSubject({ ...base, idempotencyKey: "k-1" });
  assert.equal(b.id, a.id);
  assert.equal(b.duplicate, true);
  throws(() => s.createSubject({ ...base, code: "eng-102",
    nameBn: "ইংরেজি", nameEn: "English", idempotencyKey: "k-1" }),
    "IDEMPOTENCY_CONFLICT");
  const l1 = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: a.id, classId: "class-6", idempotencyKey: "k-2" });
  assert.equal(s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: a.id, classId: "class-6", idempotencyKey: "k-2" }).id,
    l1.id);
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).subjects, 1);
});

test("224: reorder conflicts leave order untouched", () => {
  const s = new SubjectService();
  const a = s.createSubject(base);
  const b = s.createSubject({ ...base, code: "eng-102",
    nameBn: "ইংরেজি", nameEn: "English" });
  for (const bad of [[a.id], [a.id, a.id], [a.id, "outside-1"],
      [a.id, b.id, "extra-1"]])
    throws(() => s.reorderSubjects({ tenantId: "t1", actor: admin,
      institutionId: "inst-1", orderedIds: bad }), "ORDER_CONFLICT");
  assert.deepEqual(s.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).items.map((x) => x.code),
    ["ban-101", "eng-102"]);
});

test("224: used subject deactivates only with acknowledgement; no delete", () => {
  const s = new SubjectService();
  const sub = s.createSubject(base);
  const link = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-6" });
  throws(() => s.deactivateSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id }), "SUBJECT_IN_USE");
  const off = s.deactivateSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, acknowledgeUse: true, reason: "পাঠ্যক্রম বদল" });
  assert.equal(off.status, "inactive");
  // History stays: admin still reads subject + link; student view hides it.
  assert.equal(s.listClassSubjects({ tenantId: "t1", actor: admin,
    classId: "class-6" }).total, 1);
  assert.equal(s.studentSubjects({ tenantId: "t1", actor: student,
    classId: "class-6" }).total, 0);
  // No new activity on the inactive subject.
  throws(() => s.assignTeacher({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, teacherId: "teacher-1" }),
    "SUBJECT_INACTIVE");
  throws(() => s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-7" }), "SUBJECT_INACTIVE");
  throws(() => s.assertMarksAllowed({ tenantId: "t1", actor: admin,
    classSubjectId: link.id }), "SUBJECT_INACTIVE");
  const back = s.reactivateSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id });
  assert.equal(back.status, "active");
  assert.equal(s.assertMarksAllowed({ tenantId: "t1", actor: admin,
    classSubjectId: link.id }).marksStructure.fullMarks, 100);
});

test("224: structure locks — code after link, marks/nature after choice", () => {
  const s = new SubjectService();
  const sub = s.createSubject({ ...base, code: "agri-134",
    nameBn: "কৃষি শিক্ষা", nameEn: "Agriculture" });
  const link = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-9", nature: "optional" });
  throws(() => s.updateSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, code: "agri-135" }), "STRUCTURE_LOCKED");
  // Before any choice, marks structure may still change.
  s.updateClassSubject({ tenantId: "t1", actor: admin,
    classSubjectId: link.id,
    marksStructure: { fullMarks: 50, passMarks: 17 } });
  s.chooseOptional({ tenantId: "t1", actor: student,
    classSubjectId: link.id });
  throws(() => s.updateClassSubject({ tenantId: "t1", actor: admin,
    classSubjectId: link.id,
    marksStructure: { fullMarks: 100 } }), "STRUCTURE_LOCKED");
  throws(() => s.updateClassSubject({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, nature: "compulsory" }),
    "STRUCTURE_LOCKED");
  // A link never moves class; unlink + relink is the path.
  throws(() => s.updateClassSubject({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, classId: "class-10" }),
    "STRUCTURE_LOCKED");
  // Name stays editable (display only).
  assert.equal(s.updateSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, nameEn: "Agriculture Studies" }).nameEn,
    "Agriculture Studies");
});

test("224: unlink with teachers/choices needs acknowledgement", () => {
  const s = new SubjectService();
  const sub = s.createSubject({ ...base, code: "ict-154",
    nameBn: "তথ্য প্রযুক্তি", nameEn: "ICT" });
  const link = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-9", nature: "optional" });
  s.assignTeacher({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, teacherId: "teacher-1" });
  throws(() => s.unlinkClassSubject({ tenantId: "t1", actor: admin,
    classSubjectId: link.id }), "SUBJECT_IN_USE");
  const ended = s.unlinkClassSubject({ tenantId: "t1", actor: admin,
    classSubjectId: link.id, acknowledgeUse: true });
  assert.equal(ended.status, "ended");
  throws(() => s.chooseOptional({ tenantId: "t1", actor: student,
    classSubjectId: link.id }), "SUBJECT_INACTIVE");
  const back = s.reactivateClassSubject({ tenantId: "t1", actor: admin,
    classSubjectId: link.id });
  assert.equal(back.status, "active");
});

test("224: version conflict and audit-sink failure roll back fully", () => {
  const s = new SubjectService();
  const sub = s.createSubject(base);
  throws(() => s.updateSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, nameEn: "X", expectedVersion: 99 }),
    "VERSION_CONFLICT");
  const failing = new SubjectService({
    auditSink: () => { throw new Error("sink down"); } });
  throws(() => failing.createSubject(base), "AUDIT_UNAVAILABLE");
  assert.equal(failing.listSubjects({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).total, 0);
  assert.equal(failing.audit.length, 0);
});

test("224: class/enrollment/guardian ports are enforced when wired", () => {
  const s = new SubjectService({
    classDirectory: (id) => id === "class-6"
      ? { tenantId: "t1", institutionId: "inst-1", status: "active" }
      : id === "class-old"
        ? { tenantId: "t1", institutionId: "inst-1", status: "inactive" }
        : null,
    enrollmentDirectory: (studentId, classId) =>
      studentId === "student-1" && classId === "class-6",
    guardianDirectory: (g, st) => g === "guardian-1" && st === "student-1",
  });
  const sub = s.createSubject({ ...base, code: "agri-134",
    nameBn: "কৃষি শিক্ষা", nameEn: "Agriculture" });
  throws(() => s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-other-inst" }), "NOT_FOUND");
  throws(() => s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-old" }), "CLASS_INACTIVE");
  const link = s.linkClassSubject({ tenantId: "t1", actor: admin,
    subjectId: sub.id, classId: "class-6", nature: "optional" });
  throws(() => s.chooseOptional({ tenantId: "t1",
    actor: { accountId: "student-2", tenantId: "t1", role: "student" },
    classSubjectId: link.id }), "NOT_ENROLLED");
  const guardian = { accountId: "guardian-1", tenantId: "t1",
    role: "guardian" };
  const choice = s.chooseOptional({ tenantId: "t1", actor: guardian,
    classSubjectId: link.id, studentId: "student-1" });
  assert.equal(choice.studentId, "student-1");
  throws(() => s.chooseOptional({ tenantId: "t1",
    actor: { accountId: "guardian-2", tenantId: "t1", role: "guardian" },
    classSubjectId: link.id, studentId: "student-1" }), "FORBIDDEN");
});

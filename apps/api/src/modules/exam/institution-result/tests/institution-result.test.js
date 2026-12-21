// Steps 267-269: main flow, screen/API, edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionResultService } from "../service.js";
import { createInstitutionResultRoutes } from "../routes.js";
import { screenForSheet, screenForSheets } from "../screen.js";

const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const admin2 = { tenantId: "t1", userId: "admin2", role: "admin" };
const student1 = { tenantId: "t1", userId: "u-s1", role: "student", studentId: "s1" };
const guardian1 = { tenantId: "t1", userId: "u-g1", role: "guardian", childStudentIds: ["s1"] };

const subjects = [
  { subjectId: "math", nameBn: "গণিত", nameEn: "Mathematics", fullMarks: 100, passMarks: 33 },
  { subjectId: "bangla", nameBn: "বাংলা", nameEn: "Bangla", fullMarks: 100, passMarks: 33 },
];
const cand = (studentId, math, bangla) => ({
  studentId, roll: studentId.slice(1),
  marks: [
    math === "absent" ? { subjectId: "math", absent: true }
      : { subjectId: "math", score: math, sourceMarkId: `mk-${studentId}-math` },
    { subjectId: "bangla", score: bangla },
  ],
});
function build(svc = new InstitutionResultService()) {
  const sheet = svc.createSheet(admin, {
    institutionId: "inst1", institutionType: "school", classId: "class-10",
    academicYear: 2026, examId: "exam-1",
    nameBn: "অর্ধবার্ষিক ফল", nameEn: "Half-yearly Result", subjects,
    candidates: [cand("s1", 88.5, 91), cand("s2", 80, 80), cand("s3", 80, 80),
      cand("s4", 70, 60), cand("s5", "absent", 40), cand("s6", 32, 90)],
  });
  return { svc, sheet };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const entry = (sheet, id) => sheet.entries.find((e) => e.studentId === id);

test("267 main flow: compute, merit with ties, four-eyes publish, own card", () => {
  const { svc, sheet } = build();
  assert.equal(sheet.status, "draft");
  assert.deepEqual(
    [entry(sheet, "s1").total, entry(sheet, "s1").percentage,
     entry(sheet, "s1").gpa, entry(sheet, "s1").rank],
    [179.5, 89.75, 5, 1]);
  // Boundary 80% is A+ (inclusive); tied totals share rank 2, next is 4.
  assert.equal(entry(sheet, "s2").subjects[0].grade, "A+");
  assert.deepEqual([entry(sheet, "s2").rank, entry(sheet, "s3").rank,
    entry(sheet, "s4").rank], [2, 2, 4]);
  assert.deepEqual([entry(sheet, "s4").total, entry(sheet, "s4").gpa], [130, 3.75]);
  // Absent: no fabricated total/GPA/rank. Failed: total kept, GPA/rank null.
  assert.deepEqual([entry(sheet, "s5").status, entry(sheet, "s5").total,
    entry(sheet, "s5").gpa, entry(sheet, "s5").rank], ["absent", null, null, null]);
  assert.deepEqual([entry(sheet, "s6").status, entry(sheet, "s6").total,
    entry(sheet, "s6").gpa, entry(sheet, "s6").rank], ["failed", 122, null, null]);
  assert.deepEqual(sheet.summary,
    { candidates: 6, passed: 4, failed: 1, absent: 1, passRatePercentage: 66.67 });
  assert.deepEqual(sheet.merit.map((m) => m.studentId), ["s1", "s2", "s3", "s4"]);
  // Before publish the student cannot even see the sheet exists.
  assert.equal(code(() => svc.getSheet(student1, sheet.id)), "NOT_FOUND");
  assert.deepEqual(svc.listSheets(student1), []);
  // Four-eyes: creator cannot publish; a second manager can.
  assert.equal(code(() => svc.publish(admin, sheet.id)), "PUBLISHER_MUST_DIFFER");
  const published = svc.publish(admin2, sheet.id);
  assert.equal(published.status, "published");
  const own = svc.getSheet(student1, sheet.id);
  assert.deepEqual(own.entries.map((e) => e.studentId), ["s1"]);
  assert.equal(own.entries[0].rank, 1);
  assert.equal(own.merit, undefined);
  assert.deepEqual(svc.getSheet(guardian1, sheet.id).entries.map((e) => e.studentId), ["s1"]);
  assert.deepEqual(svc.counts(admin),
    { sheets: 1, entries: 6, revisions: 1, corrections: 0, audit: 2 });
  assert.equal(svc.verify(admin, sheet.id).ok, true);
});

test("268 API + screen: whitelist, bn/en card, honest empty, no hard delete", async () => {
  const svc = new InstitutionResultService();
  const handle = createInstitutionResultRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/institution-results",
    actor: admin, body: {
      institutionId: "inst1", institutionType: "madrasa", classId: "class-9",
      academicYear: 2026, examId: "exam-9", nameBn: "বার্ষিক <ফল>",
      nameEn: "Annual Result", subjects, status: "published", tenantId: "tX",
      candidates: [{ studentId: "s1", total: 200, rank: 1, gpa: 5,
        marks: [{ subjectId: "math", score: 50 }, { subjectId: "bangla", score: 50 }] }],
    } });
  assert.equal(created.status, 201);
  // Forged status/tenant/computed fields are dropped: draft, real total.
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.entries[0].total, 100);
  const id = created.body.data.id;
  const bn = await handle({ method: "GET",
    path: `/api/institution-results/${id}/screen`, actor: admin });
  assert.match(bn.body.html, /খসড়া/);
  assert.match(bn.body.html, /গণিত: 50 \(B\)/);
  assert.match(bn.body.html, /&lt;ফল&gt;/);
  assert.match(bn.body.html, /min-height:44px/);
  const en = screenForSheet(svc.getSheet(admin, id), "en");
  assert.match(en, /Draft/);
  assert.match(en, /Mathematics: 50 \(B\)/);
  assert.match(screenForSheets([], "bn"), /এখনো কোনো ফল-পত্র নেই/);
  assert.equal((await handle({ method: "DELETE",
    path: `/api/institution-results/${id}`, actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/institution-results/nope", actor: admin })).status, 404);
});

test("269 edge: boundary grades and pass marks", () => {
  const svc = new InstitutionResultService();
  const sheet = svc.createSheet(admin, {
    institutionId: "inst1", institutionType: "college", classId: "class-11",
    academicYear: 2026, examId: "exam-b", nameBn: "ফল", nameEn: "Result", subjects,
    candidates: [cand("s1", 79.99, 33), cand("s2", 32.99, 100)],
  });
  assert.equal(entry(sheet, "s1").subjects[0].grade, "A");
  assert.deepEqual([entry(sheet, "s1").subjects[1].grade,
    entry(sheet, "s1").status], ["D", "passed"]);
  assert.equal(entry(sheet, "s2").status, "failed");
});

test("269 edge: incomplete/above-full/absent+score write nothing", () => {
  const svc = new InstitutionResultService();
  const base = { institutionId: "inst1", institutionType: "school",
    classId: "class-10", academicYear: 2026, examId: "exam-1",
    nameBn: "ফল", nameEn: "Result", subjects };
  let err;
  try {
    svc.createSheet(admin, { ...base, candidates: [
      { studentId: "s1", marks: [{ subjectId: "math", score: 50 }] },
      { studentId: "s2", marks: [] }] });
  } catch (e) { err = e; }
  assert.equal(err.code, "INCOMPLETE_MARKS");
  assert.equal(err.extra.missing, 3);
  assert.equal(code(() => svc.createSheet(admin,
    { ...base, candidates: [cand("s1", 100.01, 50)] })), "MARK_ABOVE_FULL");
  assert.equal(code(() => svc.createSheet(admin, { ...base, candidates: [
    { studentId: "s1", marks: [{ subjectId: "math", absent: true, score: 0 },
      { subjectId: "bangla", score: 50 }] }] })), "VALIDATION");
  assert.equal(code(() => svc.createSheet(admin,
    { ...base, candidates: [cand("s1", 50, 50), cand("s1", 60, 60)] })), "VALIDATION");
  assert.deepEqual(svc.counts(admin),
    { sheets: 0, entries: 0, revisions: 0, corrections: 0, audit: 0 });
});

test("269 edge: grade-rule snapshot — later rules never rewrite old result", () => {
  const { svc, sheet } = build();
  const strict = svc.createSheet(admin, {
    institutionId: "inst1", institutionType: "school", classId: "class-10",
    academicYear: 2026, examId: "exam-2", nameBn: "ফল ২", nameEn: "Result 2",
    subjects,
    gradeBands: [{ minPercentage: 90, grade: "A+", gradePoint: 4 },
      { minPercentage: 50, grade: "B", gradePoint: 3 },
      { minPercentage: 0, grade: "F", gradePoint: 0 }],
    candidates: [cand("s1", 88.5, 91)],
  });
  assert.equal(entry(strict, "s1").subjects[0].grade, "B");
  assert.equal(entry(svc.getSheet(admin, sheet.id), "s1").subjects[0].grade, "A+");
  // Invalid bands: no 0 coverage, duplicate grade, rising points.
  const base = { institutionId: "inst1", institutionType: "school",
    classId: "class-10", academicYear: 2026, nameBn: "ফল", nameEn: "Result",
    subjects, candidates: [cand("s1", 50, 50)] };
  assert.equal(code(() => svc.createSheet(admin, { ...base, examId: "e3",
    gradeBands: [{ minPercentage: 50, grade: "B", gradePoint: 3 }] })), "VALIDATION");
  assert.equal(code(() => svc.createSheet(admin, { ...base, examId: "e4",
    gradeBands: [{ minPercentage: 50, grade: "B", gradePoint: 3 },
      { minPercentage: 0, grade: "b", gradePoint: 0 }] })), "VALIDATION");
  assert.equal(code(() => svc.createSheet(admin, { ...base, examId: "e5",
    gradeBands: [{ minPercentage: 50, grade: "B", gradePoint: 3 },
      { minPercentage: 0, grade: "F", gradePoint: 4 }] })), "VALIDATION");
  assert.equal(code(() => svc.createSheet(admin,
    { ...base, examId: "exam-1" })), "DUPLICATE_SHEET");
});

test("269 edge: draft correction flips pass/fail, old revision preserved", () => {
  const { svc, sheet } = build();
  assert.equal(code(() => svc.requestCorrection(admin, sheet.id,
    { changes: [{ studentId: "s6", subjectId: "math", score: 33 }] })),
    "REASON_REQUIRED");
  assert.equal(code(() => svc.requestCorrection(admin, sheet.id,
    { reason: "খাতা পুনঃগণনা", changes: [{ studentId: "s6", subjectId: "math", score: 32 }] })),
    "VALIDATION"); // no-op
  const r = svc.requestCorrection(admin, sheet.id,
    { reason: "খাতা পুনঃগণনা: ১ নম্বর বাদ পড়েছিল",
      changes: [{ studentId: "s6", subjectId: "math", score: 33 }] });
  assert.equal(r.applied, true);
  assert.equal(r.sheet.revision, 2);
  assert.equal(entry(r.sheet, "s6").status, "passed");
  assert.equal(entry(r.sheet, "s6").rank, 5);
  const revs = svc.revisions(admin, sheet.id);
  assert.equal(revs.length, 2);
  assert.equal(entry({ entries: revs[0].entries }, "s6").status, "failed");
  assert.notEqual(revs[0].hash, revs[1].hash);
  assert.equal(svc.verify(admin, sheet.id).ok, true);
});

test("269 edge: published correction is two-step; withdraw hides, republish restores", () => {
  const { svc, sheet } = build();
  svc.publish(admin2, sheet.id);
  const req = svc.requestCorrection(admin, sheet.id,
    { reason: "যোগে ভুল", changes: [{ studentId: "s4", subjectId: "math", score: 75 }] });
  assert.equal(req.applied, false);
  // Pending correction changes nothing visible yet; second one is blocked.
  assert.equal(entry(svc.getSheet(admin, sheet.id), "s4").total, 130);
  assert.equal(code(() => svc.requestCorrection(admin2, sheet.id,
    { reason: "আরেকটি", changes: [{ studentId: "s4", subjectId: "bangla", score: 61 }] })),
    "CORRECTION_PENDING");
  assert.equal(code(() => svc.decideCorrection(admin, sheet.id, req.correctionId, true)),
    "APPROVER_MUST_DIFFER");
  const done = svc.decideCorrection(admin2, sheet.id, req.correctionId, true);
  assert.equal(done.applied, true);
  assert.equal(entry(done.sheet, "s4").total, 135);
  assert.equal(done.sheet.revision, 2);
  // Withdraw needs a reason and hides the card again; republish restores.
  assert.equal(code(() => svc.withdraw(admin, sheet.id, {})), "REASON_REQUIRED");
  svc.withdraw(admin, sheet.id, { reason: "ভুল ক্লাসের ফল" });
  assert.equal(code(() => svc.getSheet(student1, sheet.id)), "NOT_FOUND");
  assert.equal(code(() => svc.requestCorrection(admin, sheet.id,
    { reason: "x", changes: [{ studentId: "s4", subjectId: "math", score: 76 }] })),
    "SHEET_LOCKED");
  svc.publish(admin2, sheet.id);
  assert.equal(svc.getSheet(student1, sheet.id).entries[0].studentId, "s1");
  assert.equal(code(() => svc.publish(admin2, sheet.id)), "INVALID_TRANSITION");
});

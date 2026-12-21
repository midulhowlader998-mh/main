import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ProgressReportService, createProgressReportRoutes,
  buildProgressReportScreenModel, screenForProgressReport,
  buildProgressReportCreateModel, PROGRESS_REPORT_ROUTES,
} from "../index.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };

function bound(overrides = {}) {
  return new ProgressReportService({
    progressSource: { listForLearner: async () => [
      { courseId: "c1", titleBn: "গণিত", titleEn: "Math",
        lessonsTotal: 10, lessonsCompleted: 7,
        learnerName: "গোপন নাম", contact: "secret@example.com" },
      { courseId: "c2", titleBn: "বাংলা", titleEn: "Bangla",
        lessonsTotal: 10, lessonsCompleted: 3 },
    ] },
    assessmentSource: { listForLearner: async () => [
      { assessmentId: "a1", titleBn: "পরীক্ষা ১", titleEn: "Exam 1",
        score: 18, maxScore: 20, status: "released", grade: "A+" },
      { assessmentId: "a2", score: 5, maxScore: 10, status: "released" },
      { assessmentId: "a3", score: 9, maxScore: 10, status: "pending" },
    ] },
    mistakeSource: { summaryForLearner: async () => ({
      openCount: 4, learnedCount: 6,
      byTopic: [{ topicId: "tp1", titleBn: "ভগ্নাংশ", titleEn: "Fractions",
                  openCount: 4 }],
    }) },
    guardianLinks: { isVerifiedGuardian: async (t, g, l) =>
      g === "guardian-1" && l === "learner-1" },
    teacherScope: {
      listClasses: async (t, id) => id === "teacher-1" ? ["class-1"] : [],
      listLearners: async () =>
        ["learner-1", "learner-2", "learner-3", "learner-4", "learner-5"],
      isTeacherOfLearner: async (t, id, l) =>
        id === "teacher-1" && l === "learner-1",
    },
    classRoster: { listLearners: async () =>
      ["learner-1", "learner-2", "learner-3", "learner-4", "learner-5"] },
    institutionScope: { listLearners: async () =>
      ["learner-1", "learner-2", "learner-3", "learner-4", "learner-5",
       "learner-6"] },
    ...overrides,
  });
}
const section = (r, source) => r.sections.find((s) => s.source === source);

test("learner own report: every number counted from recorded rows", async () => {
  const svc = bound();
  const r = await svc.createReport(learner, {});
  assert.equal(r.status, "complete");
  assert.equal(r.snapshot, true);
  const p = section(r, "progress");
  assert.equal(p.lessonsCompleted, 10);
  assert.equal(p.lessonsTotal, 20);
  assert.equal(p.percent, 50);
  assert.equal(p.courseCount, 2);
  const a = section(r, "assessment");
  assert.equal(a.releasedCount, 2);
  assert.equal(a.pendingCount, 1); // pending never in the score
  assert.equal(a.totalScore, 23);
  assert.equal(a.totalMaxScore, 30);
  assert.equal(a.percent, 76.7);
  const m = section(r, "mistakes");
  assert.equal(m.openCount, 4);
  assert.equal(m.learnedCount, 6);
  // No invented/emitted grade, no child personal fields.
  const json = JSON.stringify(r);
  assert.ok(!json.includes("A+"));
  assert.ok(!json.includes("গোপন নাম"));
  assert.ok(!json.includes("secret@example.com"));
  assert.ok(!("grade" in a.items[0]));
});

test("snapshot is frozen: later source changes never alter it", async () => {
  let completed = 7;
  const svc = bound({ progressSource: { listForLearner: async () => [
    { courseId: "c1", lessonsTotal: 10, lessonsCompleted: completed }] } });
  const r = await svc.createReport(learner, {});
  completed = 10;
  const again = await svc.getReport(learner, r.id);
  assert.equal(section(again, "progress").lessonsCompleted, 7);
  again.sections[0].lessonsCompleted = 999; // mutating the clone
  const third = await svc.getReport(learner, r.id);
  assert.equal(section(third, "progress").lessonsCompleted, 7);
});

test("partial data: unbound section blocked with null, rest counted", async () => {
  const svc = bound({ mistakeSource: null });
  const r = await svc.createReport(learner, {});
  assert.equal(r.status, "partial");
  const m = section(r, "mistakes");
  assert.equal(m.status, "blocked");
  assert.equal(m.openCount, null);
  assert.equal(section(r, "progress").lessonsCompleted, 10);
});

test("all sources unbound: honest 503, no empty report stored", async () => {
  const svc = new ProgressReportService({});
  await assert.rejects(svc.createReport(learner, {}),
    (e) => e.code === "REPORT_DATA_UNAVAILABLE" && e.status === 503);
  assert.equal(svc.reports.size, 0);
});

test("bound but empty sources: honest zeros, not blocked", async () => {
  const svc = bound({
    progressSource: { listForLearner: async () => [] },
    assessmentSource: { listForLearner: async () => [] },
    mistakeSource: { summaryForLearner: async () =>
      ({ openCount: 0, learnedCount: 0, byTopic: [] }) },
  });
  const r = await svc.createReport(learner, {});
  assert.equal(r.status, "complete");
  for (const s of r.sections) assert.equal(s.status, "empty");
  assert.equal(section(r, "progress").lessonsCompleted, 0);
  assert.equal(section(r, "progress").percent, null);
});

test("malformed and foreign rows are skipped, degraded is labelled", async () => {
  const svc = bound({ progressSource: { listForLearner: async () => [
    { courseId: "c1", lessonsTotal: 10, lessonsCompleted: 7 },
    { courseId: "c2", lessonsTotal: 5, lessonsCompleted: 9 },
    { courseId: "c3", lessonsTotal: 10, lessonsCompleted: 10,
      learnerId: "learner-9" },
    { courseId: "c4", lessonsTotal: 10, lessonsCompleted: 10,
      tenantId: "other-tenant" },
    { courseId: "c1", lessonsTotal: 10, lessonsCompleted: 10 },
  ] } });
  const r = await svc.createReport(learner, {});
  const p = section(r, "progress");
  assert.equal(p.lessonsCompleted, 7);
  assert.equal(p.skippedSourceRows, 4);
  assert.equal(r.degraded, true);
});

test("guardian: verified link only, unbound verification is 503", async () => {
  const svc = bound();
  const r = await svc.createReport(guardian, { learnerId: "learner-1" });
  assert.equal(r.learnerId, "learner-1");
  await assert.rejects(
    svc.createReport(guardian, { learnerId: "learner-2" }),
    (e) => e.code === "FORBIDDEN");
  const unbound = bound({ guardianLinks: null });
  await assert.rejects(
    unbound.createReport(guardian, { learnerId: "learner-1" }),
    (e) => e.code === "GUARDIAN_LINK_UNAVAILABLE" && e.status === 503);
});

test("teacher class aggregate: own scope, summed, no learner ids", async () => {
  const svc = bound();
  const r = await svc.createReport(teacher,
    { subjectType: "class", classId: "class-1" });
  assert.equal(r.learnerCount, 5);
  assert.equal(section(r, "progress").lessonsCompleted, 50);
  assert.equal(section(r, "assessment").totalScore, 115);
  assert.equal(section(r, "mistakes").openCount, 20);
  const json = JSON.stringify(r);
  assert.ok(!json.includes("learner-2"));
  assert.equal(section(r, "progress").courses.length, 0);
  assert.equal(section(r, "assessment").items.length, 0);
  // Topic cell covers all 5 learners, so it is shown with its count.
  assert.equal(section(r, "mistakes").byTopic[0].affectedLearners, 5);
});

test("small class aggregate is suppressed with null numbers", async () => {
  const svc = bound({ teacherScope: {
    listClasses: async () => ["class-1"],
    listLearners: async () => ["learner-1", "learner-2", "learner-3"],
    isTeacherOfLearner: async () => false,
  } });
  const r = await svc.createReport(teacher,
    { subjectType: "class", classId: "class-1" });
  assert.equal(r.learnerCount, null);
  for (const s of r.sections) assert.equal(s.status, "suppressed");
  assert.equal(section(r, "progress").lessonsCompleted, null);
  assert.equal(section(r, "assessment").percent, null);
});

test("admin institution aggregate; learner cannot build aggregates", async () => {
  const svc = bound();
  const r = await svc.createReport(admin, { subjectType: "institution" });
  assert.equal(r.learnerCount, 6);
  await assert.rejects(
    svc.createReport(learner, { subjectType: "institution" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(
    svc.createReport(learner, { subjectType: "class", classId: "class-1" }),
    (e) => e.code === "FORBIDDEN");
});

test("heavy scope is refused honestly with the counted size", async () => {
  const many = Array.from({ length: 201 }, (_, i) => `learner-${i}`);
  const svc = bound({ institutionScope: { listLearners: async () => many } });
  await assert.rejects(
    svc.createReport(admin, { subjectType: "institution" }),
    (e) => e.code === "REPORT_TOO_LARGE" && e.extra.learnerCount === 201);
  assert.equal(svc.reports.size, 0);
});

test("recipients: each must be authorized or nothing is stored", async () => {
  const svc = bound();
  const r = await svc.createReport(learner, { recipients: [
    { userId: "guardian-1", role: "guardian" },
    { userId: "teacher-1", role: "teacher" },
  ] });
  assert.equal(r.recipients.length, 2);
  const seen = await svc.getReport(guardian, r.id);
  assert.equal(seen.id, r.id);
  await assert.rejects(svc.createReport(learner, { recipients: [
    { userId: "guardian-9", role: "guardian" }] }),
    (e) => e.code === "RECIPIENT_NOT_AUTHORIZED");
  await assert.rejects(svc.createReport(learner, { recipients: [
    { userId: "learner-2", role: "learner" }] }),
    (e) => e.code === "RECIPIENT_NOT_AUTHORIZED");
  assert.equal(svc.reports.size, 1);
});

test("export: unbound PDF port is honest 503 with no file", async () => {
  const svc = bound();
  const r = await svc.createReport(learner, {});
  assert.equal(r.export.available, false);
  await assert.rejects(svc.exportReport(learner, r.id, { format: "pdf" }),
    (e) => e.code === "EXPORT_UNAVAILABLE" && e.status === 503);
  assert.equal(svc.exports.length, 1);
  assert.equal(svc.exports[0].status, "failed");
  assert.equal(svc.exports[0].fileRef, null);
});

test("export: bound port, idempotent retry, mid-export failure", async () => {
  let calls = 0;
  const svc = bound({ fileExporter: { exportReport: async ({ format }) => {
    calls += 1;
    return { fileRef: `files/report-1.${format}`,
             contentType: "application/pdf" };
  } } });
  const r = await svc.createReport(learner, {});
  assert.equal(r.export.available, true);
  const e1 = await svc.exportReport(learner, r.id,
    { format: "pdf", idempotencyKey: "exp-1" });
  const e2 = await svc.exportReport(learner, r.id,
    { format: "pdf", idempotencyKey: "exp-1" });
  assert.equal(e1.status, "ready");
  assert.equal(e1.fileRef, "files/report-1.pdf");
  assert.equal(e2.id, e1.id);
  assert.equal(calls, 1);
  await assert.rejects(svc.exportReport(learner, r.id, { format: "docx" }),
    (e) => e.code === "VALIDATION");

  const failing = bound({ fileExporter: { exportReport: async () => {
    throw new Error("renderer down");
  } } });
  const r2 = await failing.createReport(learner, {});
  await assert.rejects(failing.exportReport(learner, r2.id, {}),
    (e) => e.code === "EXPORT_UNAVAILABLE");
  assert.equal(failing.exports[0].fileRef, null);

  const malformed = bound({ fileExporter: { exportReport: async () =>
    ({ fileRef: "javascript:alert(1)" }) } });
  const r3 = await malformed.createReport(learner, {});
  await assert.rejects(malformed.exportReport(learner, r3.id, {}),
    (e) => e.code === "EXPORT_UNAVAILABLE");
});

test("idempotent create returns the same snapshot once", async () => {
  const svc = bound();
  const r1 = await svc.createReport(learner, { idempotencyKey: "req-1" });
  const r2 = await svc.createReport(learner, { idempotencyKey: "req-1" });
  assert.equal(r2.id, r1.id);
  assert.equal(svc.reports.size, 1);
});

test("period validation and locale validation", async () => {
  const svc = bound();
  await assert.rejects(svc.createReport(learner,
    { periodStart: "2026-02-01", periodEnd: "2026-01-01" }),
    (e) => e.code === "VALIDATION");
  await assert.rejects(svc.createReport(learner, { locale: "fr" }),
    (e) => e.code === "VALIDATION");
  const r = await svc.createReport(learner,
    { periodStart: "2026-01-01", periodEnd: "2026-01-31", locale: "en" });
  assert.equal(r.periodStart, "2026-01-01");
  assert.equal(r.locale, "en");
});

test("routes: spec paths, whitelist drops counts/grades/tenant claims", async () => {
  assert.deepEqual([...PROGRESS_REPORT_ROUTES], [
    "POST /api/reports/progress",
    "GET /api/reports/progress/{id}",
    "GET /api/reports/progress/{id}/export",
  ]);
  const handle = createProgressReportRoutes(bound());
  const created = await handle({ method: "POST",
    path: "/api/reports/progress", actor: learner,
    body: { tenantId: "other", role: "institution_admin",
            lessonsCompleted: 999, percent: 100, grade: "A+" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.tenantId, "t1");
  assert.equal(section(created.body.data, "progress").lessonsCompleted, 10);
  const id = created.body.data.id;
  const got = await handle({ method: "GET",
    path: `/api/reports/progress/${id}`, actor: learner, query: {} });
  assert.equal(got.status, 200);
  const exp = await handle({ method: "GET",
    path: `/api/reports/progress/${id}/export`, actor: learner,
    query: { format: "pdf" } });
  assert.equal(exp.status, 503);
  assert.equal(exp.body.error.code, "EXPORT_UNAVAILABLE");
  assert.ok(exp.body.error.message.bn.length > 0);
  assert.ok(exp.body.error.message.en.length > 0);
  const patch = await handle({ method: "PATCH",
    path: `/api/reports/progress/${id}`, actor: learner,
    body: { lessonsCompleted: 999 } });
  assert.equal(patch.status, 405);
  const missing = await handle({ method: "GET",
    path: "/api/reports/progress/nope", actor: learner, query: {} });
  assert.equal(missing.status, 404);
});

test("screen bn/en: source labels, honest states, escaping, export words", async () => {
  const svc = bound({ mistakeSource: null });
  const r = await svc.createReport(learner, {});
  const bn = screenForProgressReport(r, "bn");
  assert.ok(bn.includes("অগ্রগতি প্রতিবেদন"));
  assert.ok(bn.includes("উৎস"));
  assert.ok(bn.includes("তথ্য এখন পাওয়া যাচ্ছে না"));
  assert.ok(bn.includes("রপ্তানি সেবা এখন পাওয়া যাচ্ছে না"));
  assert.ok(bn.includes("min-height:44px") || bn.includes("44px") ||
            bn.includes("flex-wrap:wrap"));
  const en = screenForProgressReport(r, "en");
  assert.ok(en.includes("Progress report"));
  assert.ok(en.includes("Export is unavailable"));
  const model = buildProgressReportScreenModel(r, "bn");
  assert.equal(model.state, "partial");
  assert.equal(model.export.available, false);
  const create = buildProgressReportCreateModel("en");
  assert.equal(create.subjects.length, 3);
  // Escaping: a hostile course title cannot inject markup.
  const hostile = bound({ progressSource: { listForLearner: async () => [
    { courseId: "c1", titleBn: "<script>alert(1)</script>",
      lessonsTotal: 1, lessonsCompleted: 1 }] } });
  const hr = await hostile.createReport(learner, {});
  assert.ok(!screenForProgressReport(hr, "bn").includes("<script>"));
});

test("migration: RLS forced, suppression and export checks, down drops", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_progress_report.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_progress_report.down.sql", import.meta.url), "utf8");
  for (const table of ["progress_report_reports",
      "progress_report_snapshots", "progress_report_exports",
      "progress_report_recipients", "progress_report_audit"]) {
    assert.ok(up.includes(`CREATE TABLE ${table}`), table);
    assert.ok(up.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`),
      table);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
  }
  assert.ok(up.includes("learner_count >= 5"));
  assert.ok(up.includes("status = 'failed' AND file_ref IS NULL"));
  assert.ok(!/CREATE POLICY/.test(up));
});

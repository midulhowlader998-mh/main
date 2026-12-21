import assert from "node:assert/strict";
import test from "node:test";
import {
  ProgressReportService, createProgressReportRoutes,
} from "../index.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const otherLearner = { tenantId: "t1", userId: "learner-2", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const otherTeacher = { tenantId: "t1", userId: "teacher-9", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const crossTenant = { tenantId: "t2", userId: "learner-1", role: "learner" };
const crossAdmin = { tenantId: "t2", userId: "admin-1", role: "institution_admin" };

function bound(overrides = {}) {
  return new ProgressReportService({
    progressSource: { listForLearner: async () => [
      { courseId: "c1", lessonsTotal: 10, lessonsCompleted: 7 }] },
    assessmentSource: { listForLearner: async () => [
      { assessmentId: "a1", score: 18, maxScore: 20, status: "released" }] },
    mistakeSource: { summaryForLearner: async () => ({
      openCount: 2, learnedCount: 3,
      byTopic: [{ topicId: "tp1", openCount: 2 }] }) },
    guardianLinks: { isVerifiedGuardian: async (t, g, l) =>
      g === "guardian-1" && l === "learner-1" },
    teacherScope: {
      listClasses: async (t, id) => id === "teacher-1" ? ["class-1"] : [],
      listLearners: async () =>
        ["learner-1", "learner-2", "learner-3", "learner-4", "learner-5"],
      isTeacherOfLearner: async (t, id, l) =>
        id === "teacher-1" && l === "learner-1",
    },
    ...overrides,
  });
}

test("other learner cannot create or read; missing looks identical", async () => {
  const svc = bound();
  const r = await svc.createReport(learner, {});
  await assert.rejects(
    svc.createReport(otherLearner, { learnerId: "learner-1" }),
    (e) => e.code === "FORBIDDEN");
  const denied = await svc.getReport(otherLearner, r.id).catch((e) => e);
  const missing = await svc.getReport(otherLearner, "no-such-id")
    .catch((e) => e);
  assert.equal(denied.code, "NOT_FOUND");
  assert.equal(denied.code, missing.code);
  assert.equal(denied.status, missing.status);
  assert.deepEqual(denied.messages, missing.messages);
});

test("tenant isolation: cross-tenant learner and admin get 404", async () => {
  const svc = bound();
  const r = await svc.createReport(learner, {});
  await assert.rejects(svc.getReport(crossTenant, r.id),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.getReport(crossAdmin, r.id),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.exportReport(crossAdmin, r.id, {}),
    (e) => e.code === "NOT_FOUND");
  // Same-tenant admin may read (institution scope).
  const seen = await svc.getReport(admin, r.id);
  assert.equal(seen.id, r.id);
});

test("teacher outside scope: class and learner both refused", async () => {
  const svc = bound();
  await assert.rejects(svc.createReport(otherTeacher,
    { subjectType: "class", classId: "class-1" }),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.createReport(teacher,
    { subjectType: "class", classId: "class-9" }),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(
    svc.createReport(teacher, { learnerId: "learner-2" }),
    (e) => e.code === "FORBIDDEN");
  const ok = await svc.createReport(teacher, { learnerId: "learner-1" });
  assert.equal(ok.learnerId, "learner-1");
});

test("guardian link revoked after creation stops reads", async () => {
  let linked = true;
  const svc = bound({ guardianLinks: {
    isVerifiedGuardian: async () => linked } });
  const r = await svc.createReport(learner, { recipients: [
    { userId: "guardian-1", role: "guardian" }] });
  assert.equal((await svc.getReport(guardian, r.id)).id, r.id);
  linked = false;
  await assert.rejects(svc.getReport(guardian, r.id),
    (e) => e.code === "NOT_FOUND");
});

test("number tampering: payload counts/grades never enter snapshot", async () => {
  const svc = bound();
  const handle = createProgressReportRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/reports/progress", actor: learner,
    body: { sections: [{ source: "progress", lessonsCompleted: 999 }],
            totalScore: 100, percent: 100, grade: "A+",
            recipients: [{ userId: "guardian-9", role: "guardian",
                           verified: true }] } });
  // Unverified recipient smuggled with a verified flag still fails.
  assert.equal(created.status, 422);
  assert.equal(created.body.error.code, "RECIPIENT_NOT_AUTHORIZED");
  assert.equal(svc.reports.size, 0);
  const clean = await handle({ method: "POST",
    path: "/api/reports/progress", actor: learner,
    body: { totalScore: 100, grade: "A+" } });
  const json = JSON.stringify(clean.body.data);
  assert.ok(!json.includes("A+"));
  assert.ok(json.includes('"totalScore":18'));
});

test("export link guessing and unauthorized export are 404", async () => {
  const svc = bound({ fileExporter: { exportReport: async () =>
    ({ fileRef: "files/x.pdf", contentType: "application/pdf" }) } });
  const r = await svc.createReport(learner, {});
  await assert.rejects(svc.exportReport(otherLearner, r.id, {}),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(
    svc.exportReport(learner, "00000000-0000-0000-0000-000000000000", {}),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.exports.length, 0);
});

test("aggregate recipient rules: learner/guardian never on aggregates", async () => {
  const svc = bound();
  await assert.rejects(svc.createReport(teacher, {
    subjectType: "class", classId: "class-1",
    recipients: [{ userId: "learner-1", role: "learner" }] }),
    (e) => e.code === "RECIPIENT_NOT_AUTHORIZED");
  await assert.rejects(svc.createReport(teacher, {
    subjectType: "class", classId: "class-1",
    recipients: [{ userId: "guardian-1", role: "guardian" }] }),
    (e) => e.code === "RECIPIENT_NOT_AUTHORIZED");
  await assert.rejects(svc.createReport(teacher, {
    subjectType: "class", classId: "class-1",
    recipients: [{ userId: "teacher-9", role: "teacher" }] }),
    (e) => e.code === "RECIPIENT_NOT_AUTHORIZED");
  assert.equal(svc.reports.size, 0);
});

test("small-group topic cells suppressed inside a shown aggregate", async () => {
  // 6 learners; only learner-1 has the topic open -> cell suppressed,
  // while section totals (group of 6) are shown.
  const svc = bound({
    teacherScope: {
      listClasses: async () => ["class-1"],
      listLearners: async () => ["learner-1", "learner-2", "learner-3",
        "learner-4", "learner-5", "learner-6"],
      isTeacherOfLearner: async () => false,
    },
    mistakeSource: { summaryForLearner: async (t, l) => ({
      openCount: l === "learner-1" ? 2 : 0, learnedCount: 1,
      byTopic: l === "learner-1" ? [{ topicId: "tp1", openCount: 2 }] : [],
    }) },
  });
  const r = await svc.createReport(teacher,
    { subjectType: "class", classId: "class-1" });
  const m = r.sections.find((s) => s.source === "mistakes");
  assert.equal(m.status, "ok");
  assert.equal(m.openCount, 2);
  assert.equal(m.byTopic.length, 0);
  assert.equal(m.suppressedAny, true);
});

test("unauthenticated, ops role, audit failure fail closed", async () => {
  const svc = bound();
  await assert.rejects(svc.createReport(null, {}),
    (e) => e.code === "UNAUTHENTICATED" && e.status === 401);
  await assert.rejects(svc.createReport(
    { tenantId: "t1", userId: "ops-1", role: "ops" }, {}),
    (e) => e.code === "FORBIDDEN");
  const audited = bound({ auditSink: () => { throw new Error("down"); } });
  await assert.rejects(audited.createReport(learner, {}),
    (e) => e.code === "AUDIT_UNAVAILABLE" && e.status === 503);
  assert.equal(audited.reports.size, 0);
});

test("rate limit stops report flooding", async () => {
  const svc = bound({ rateLimit: 3 });
  await svc.createReport(learner, {});
  await svc.createReport(learner, {});
  await svc.createReport(learner, {});
  await assert.rejects(svc.createReport(learner, {}),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
});

test("no secret-shaped or personal fields in any view", async () => {
  const svc = bound({
    progressSource: { listForLearner: async () => [
      { courseId: "c1", lessonsTotal: 10, lessonsCompleted: 7,
        learnerName: "X", email: "x@example.com", age: 12,
        deviceId: "dev-1", apiKey: "sk-secret" }] },
    fileExporter: { exportReport: async () =>
      ({ fileRef: "files/x.pdf", contentType: "application/pdf",
         secret: "sk-secret" }) },
  });
  const r = await svc.createReport(learner, {});
  const exp = await svc.exportReport(learner, r.id, {});
  const json = JSON.stringify([r, exp]);
  for (const bad of ["x@example.com", "dev-1", "sk-secret",
                     "learnerName", "deviceId", "apiKey"])
    assert.ok(!json.includes(bad), bad);
});

// Learning-progress security (step 305): every abuse attempt is a
// real service/route call; blocked = asserted refusal or unchanged
// state. Counted from the run, never estimated here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProgressService } from "../service.js";
import { createProgressRoutes } from "../routes.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const teacher2 = { tenantId: "t1", userId: "teacher-2", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const ops = { tenantId: "t1", userId: "ops-1", role: "ops", isOps: true };
const otherTenant = { tenantId: "t2", userId: "learner-1", role: "learner" };

const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function fixture(over = {}) {
  const course = {
    id: "course-1", titleBn: "ইংরেজি", titleEn: "English", editionNo: 1,
    chapters: [{ id: "ch-1", titleBn: "ভিত্তি", titleEn: "Basics", lessons: [
      { id: "l1", titleBn: "পরিচিতি", titleEn: "Intro", kind: "text", status: "active" },
      { id: "l2", titleBn: "কুইজ", titleEn: "Quiz", kind: "exercise", status: "active", passScore: 60 },
    ] }],
  };
  return new ProgressService({
    structure: { getCourse: async (t, id) =>
      t === "t1" && id === "course-1" ? structuredClone(course) : null },
    enrollments: {
      getEnrollment: async (t, c, l) =>
        t === "t1" && c === "course-1" && ["learner-1", "learner-2"].includes(l)
          ? { status: "active" } : null,
      listForLearner: async (t, l) =>
        t === "t1" ? [{ courseId: "course-1", status: "active" }] : [],
      listForCourse: async () => [
        { learnerId: "learner-1", status: "active" },
        { learnerId: "learner-2", status: "active" }],
    },
    guardianLinks: { isVerifiedGuardian: async (t, g, l) =>
      t === "t1" && g === "guardian-1" && l === "learner-1" },
    teacherScope: {
      canViewLearner: async (t, te, l) => t === "t1" && te === "teacher-1" && l === "learner-1",
      listLearners: async (t, te) => (t === "t1" && te === "teacher-1") ? ["learner-1"] : [],
    },
    completionVerifier: { verify: async ({ evidenceRef }) => evidenceRef === "proof-1" },
    ...over,
  });
}

test("305: other learner's identity cannot read or write progress", async () => {
  const svc = fixture();
  assert.equal(await acode(() => svc.getCourseProgress(learner2, "course-1",
    { learnerId: "learner-1" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.getLearnerProgress(learner2, "learner-1")), "FORBIDDEN");
  assert.equal(await acode(() => svc.recordEvent(learner2, {
    courseId: "course-1", lessonId: "l1", type: "lesson_started", learnerId: "learner-1" })),
    "FORBIDDEN");
  const handle = createProgressRoutes(svc);
  const r = await handle({ method: "GET", path: "/api/learning/progress/learners/learner-1",
    actor: learner2 });
  assert.equal(r.status, 403);
  assert.equal(JSON.stringify(r.body).includes("percent"), false);
});

test("305: fake completion cannot raise verified/certificate percent", async () => {
  const svc = fixture();
  // Instant completion with no start and no evidence.
  assert.equal(await acode(() => svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_completed" })), "EVENT_SEQUENCE");
  // Forged evidence.
  assert.equal(await acode(() => svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_completed", evidenceRef: "forged" })),
    "EVENT_NOT_VERIFIED");
  // Payload percent/verified/completed claims are dropped by routes.
  const handle = createProgressRoutes(svc);
  await handle({ method: "POST", path: "/api/learning/progress/events", actor: learner,
    body: { courseId: "course-1", lessonId: "l1", type: "lesson_started" } });
  const r = await handle({ method: "POST", path: "/api/learning/progress/events", actor: learner,
    body: { courseId: "course-1", lessonId: "l1", type: "lesson_completed",
      percent: 100, verified: true, completedLessons: 99, verifiedPercent: 100 } });
  assert.equal(r.body.data.percent, 50);
  assert.equal(r.body.data.verified, false);
  assert.equal(r.body.data.verifiedPercent, 0);
  // Exercise score below pass mark, and a fabricated perfect score
  // still only counts as self-reported (unverified).
  assert.equal(await acode(() => svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l2", type: "exercise_completed", score: 10 })),
    "EXERCISE_NOT_PASSED");
  const ex = await svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l2", type: "exercise_completed", score: 100 });
  assert.equal(ex.percent, 100);
  assert.equal(ex.verifiedPercent, 0);
});

test("305: cross-tenant course and enrollment data are invisible", async () => {
  const svc = fixture();
  assert.equal(await acode(() => svc.getCourseProgress(otherTenant, "course-1")), "NOT_FOUND");
  assert.equal(await acode(() => svc.recordEvent(otherTenant, {
    courseId: "course-1", lessonId: "l1", type: "lesson_started" })), "NOT_FOUND");
  const mine = await svc.getMyProgress(otherTenant);
  assert.equal(mine.empty, true);
  assert.equal(await acode(() => svc.getCourseSummary(
    { tenantId: "t2", userId: "admin-1", role: "institution_admin" }, "course-1")), "NOT_FOUND");
});

test("305: guardian unlinked child, teacher out of class, admin individual, ops", async () => {
  const svc = fixture();
  assert.equal(await acode(() => svc.getLearnerProgress(guardian, "learner-2")), "FORBIDDEN");
  assert.equal(await acode(() => svc.recordEvent(guardian, {
    courseId: "course-1", lessonId: "l1", type: "lesson_started" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.getCourseProgress(teacher2, "course-1",
    { learnerId: "learner-1" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.recordEvent(teacher2, {
    courseId: "course-1", lessonId: "l1", type: "lesson_completed", learnerId: "learner-1" })),
    "FORBIDDEN");
  assert.equal(await acode(() => svc.getLearnerProgress(admin, "learner-1")), "FORBIDDEN");
  assert.equal(await acode(() => svc.getCourseProgress(ops, "course-1",
    { learnerId: "learner-1" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.getCourseSummary(ops, "course-1")), "FORBIDDEN");
  assert.equal(await acode(() => svc.getMyProgress(teacher)), "FORBIDDEN");
});

test("305: teacher marking inside own class is verified; outside is refused", async () => {
  const svc = fixture();
  const r = await svc.recordEvent(teacher, {
    courseId: "course-1", lessonId: "l1", type: "lesson_completed", learnerId: "learner-1" });
  assert.equal(r.verified, true);
  assert.equal(r.verifiedPercent, 50);
});

test("305: no evidence, contact, age or other-learner data in any view", async () => {
  const svc = fixture();
  await svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_completed", evidenceRef: "proof-1" });
  const view = await svc.getCourseProgress(learner, "course-1");
  const json = JSON.stringify(view);
  for (const leak of ["proof-1", "evidence", "learner-2", "email", "phone", "age", "device"])
    assert.equal(json.includes(leak), false, leak);
  const agg = await svc.getCourseSummary(admin, "course-1");
  assert.equal(JSON.stringify(agg).includes("learner-"), false);
  const auditJson = JSON.stringify(svc.state.audit);
  assert.equal(auditJson.includes("proof-1"), false);
});

test("305: role/tenant spoofing in payload and query has no effect", async () => {
  const svc = fixture();
  const handle = createProgressRoutes(svc);
  const r = await handle({ method: "GET", path: "/api/learning/progress/courses/course-1",
    actor: learner2, query: { learnerId: "learner-1", role: "teacher", tenantId: "t1" } });
  assert.equal(r.status, 403);
  const w = await handle({ method: "POST", path: "/api/learning/progress/events",
    actor: learner2, body: { courseId: "course-1", lessonId: "l1", type: "lesson_completed",
      learnerId: "learner-1", role: "teacher" } });
  assert.equal(w.status, 403);
  assert.equal(svc.counts(learner).events, 0);
});

test("305: unbound ports fail closed for guardian, teacher, structure, enrollment", async () => {
  const svc = fixture({ guardianLinks: null, teacherScope: null });
  assert.equal(await acode(() => svc.getLearnerProgress(guardian, "learner-1")),
    "GUARDIAN_LINK_UNAVAILABLE");
  assert.equal(await acode(() => svc.getCourseSummary(teacher, "course-1")),
    "TEACHER_SCOPE_UNAVAILABLE");
  const bare = new ProgressService();
  assert.equal(await acode(() => bare.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_started" })), "STRUCTURE_UNAVAILABLE");
});

test("305: repeated completion flood still counts once and stays bounded", async () => {
  const svc = fixture();
  await svc.recordEvent(learner, { courseId: "course-1", lessonId: "l1", type: "lesson_started" });
  for (let i = 0; i < 20; i += 1) {
    const r = await svc.recordEvent(learner, {
      courseId: "course-1", lessonId: "l1", type: "lesson_completed" });
    assert.equal(r.percent, 50);
  }
  const view = await svc.getCourseProgress(learner, "course-1");
  assert.ok(view.percent >= 0 && view.percent <= 100);
  assert.equal(view.completedLessons, 1);
});

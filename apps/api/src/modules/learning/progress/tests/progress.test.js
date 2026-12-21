// Learning-progress QA (steps 301-304): main flow, screen/API match,
// edge cases. Counts come from the test run, never estimated here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProgressService } from "../service.js";
import { createProgressRoutes, PROGRESS_ROUTES } from "../routes.js";
import { screenForCourseProgress, screenForMyProgress } from "../screen.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };

const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function fixture(over = {}) {
  const courses = new Map([
    ["t1:course-1", {
      id: "course-1", titleBn: "ইংরেজি", titleEn: "English", editionNo: 1,
      chapters: [
        { id: "ch-1", titleBn: "ভিত্তি", titleEn: "Basics", lessons: [
          { id: "l1", titleBn: "পরিচিতি", titleEn: "Intro", kind: "text", status: "active" },
          { id: "l2", titleBn: "অভিবাদন", titleEn: "Greetings", kind: "video", status: "active" },
        ] },
        { id: "ch-2", titleBn: "অনুশীলন", titleEn: "Practice", lessons: [
          { id: "l3", titleBn: "কুইজ", titleEn: "Quiz", kind: "exercise", status: "active", passScore: 60 },
          { id: "l4", titleBn: "কথোপকথন", titleEn: "Conversation", kind: "text", status: "active" },
        ] },
      ],
    }],
    ["t1:course-empty", {
      id: "course-empty", titleBn: "খালি", titleEn: "Empty", editionNo: 1, chapters: [],
    }],
  ]);
  const enrollments = new Map([
    ["t1:course-1:learner-1", "active"],
    ["t1:course-1:learner-2", "active"],
    ["t1:course-empty:learner-1", "active"],
  ]);
  const svc = new ProgressService({
    structure: { getCourse: async (t, id) => structuredClone(courses.get(`${t}:${id}`) ?? null) },
    enrollments: {
      getEnrollment: async (t, c, l) => {
        const s = enrollments.get(`${t}:${c}:${l}`);
        return s ? { status: s } : null;
      },
      listForLearner: async (t, l) => [...enrollments.entries()]
        .filter(([k]) => k.startsWith(`${t}:`) && k.endsWith(`:${l}`))
        .map(([k, status]) => ({ courseId: k.split(":")[1], status })),
      listForCourse: async (t, c) => [...enrollments.entries()]
        .filter(([k]) => k.startsWith(`${t}:${c}:`))
        .map(([k, status]) => ({ learnerId: k.split(":")[2], status })),
    },
    guardianLinks: {
      isVerifiedGuardian: async (t, g, l) => t === "t1" && g === "guardian-1" && l === "learner-1",
    },
    teacherScope: {
      canViewLearner: async (t, te, l, c) =>
        t === "t1" && te === "teacher-1" && l === "learner-1" && (c === null || c === "course-1"),
      listLearners: async (t, te, c) =>
        (t === "t1" && te === "teacher-1" && c === "course-1") ? ["learner-1"] : [],
    },
    ...over,
  });
  return { svc, courses, enrollments };
}

async function complete(svc, actor, lessonId, extra = {}) {
  await svc.recordEvent(actor, { courseId: "course-1", lessonId, type: "lesson_started" });
  return svc.recordEvent(actor, { courseId: "course-1", lessonId, type: "lesson_completed", ...extra });
}

test("302: events -> recalculated percent, chapter and course agree", async () => {
  const { svc } = fixture();
  const r1 = await complete(svc, learner, "l1");
  assert.equal(r1.percent, 25);
  assert.equal(r1.completedLessons, 1);
  assert.equal(r1.totalLessons, 4);
  const view = await svc.getCourseProgress(learner, "course-1");
  assert.equal(view.percent, 25);
  assert.equal(view.chapters[0].percent, 50);
  assert.equal(view.chapters[1].percent, 0);
  assert.equal(view.chapters[0].lessons[0].state, "completed");
  const mine = await svc.getMyProgress(learner);
  assert.equal(mine.courseCount, 2);
  assert.equal(mine.percent, 25); // 1 of 4; empty course adds 0/0
  assert.equal(svc.counts(learner).events, 2);
});

test("302: empty course and no enrollment are honest zero/empty states", async () => {
  const { svc } = fixture();
  const view = await svc.getCourseProgress(learner, "course-empty");
  assert.equal(view.empty, true);
  assert.equal(view.percent, 0);
  assert.equal(view.totalLessons, 0);
  const fresh = { tenantId: "t1", userId: "learner-9", role: "learner" };
  const mine = await svc.getMyProgress(fresh);
  assert.equal(mine.empty, true);
  assert.equal(mine.percent, 0);
});

test("304: duplicate completion and duplicate idempotency key count once", async () => {
  const { svc } = fixture();
  await svc.recordEvent(learner, { courseId: "course-1", lessonId: "l1", type: "lesson_started" });
  const first = await svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_completed", idempotencyKey: "k1" });
  const again = await svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_completed", idempotencyKey: "k1" });
  assert.equal(again.duplicate, true);
  assert.equal(again.percent, first.percent);
  const noKey = await svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_completed" });
  assert.equal(noKey.duplicate, true);
  assert.equal(noKey.percent, 25);
  assert.equal(await acode(() => svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l2", type: "lesson_completed", idempotencyKey: "k1" })),
    "IDEMPOTENCY_CONFLICT");
});

test("304: new lesson lowers percent; removed lesson leaves denominator, history kept", async () => {
  const { svc, courses } = fixture();
  await complete(svc, learner, "l1");
  await complete(svc, learner, "l2");
  assert.equal((await svc.getCourseProgress(learner, "course-1")).percent, 50);
  const course = courses.get("t1:course-1");
  course.chapters[1].lessons.push(
    { id: "l5", titleBn: "নতুন", titleEn: "New", kind: "text", status: "active" });
  let view = await svc.getCourseProgress(learner, "course-1");
  assert.equal(view.totalLessons, 5);
  assert.equal(view.percent, 40);
  course.chapters[0].lessons[0].status = "removed"; // l1 completed, then removed
  view = await svc.getCourseProgress(learner, "course-1");
  assert.equal(view.totalLessons, 4);
  assert.equal(view.completedLessons, 1);
  assert.equal(view.percent, 25);
  assert.equal(view.removedLessonsWithHistory, 1);
  assert.equal(await acode(() => svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l1", type: "lesson_started" })), "LESSON_REMOVED");
});

test("304: partial progress never completes; reopen uncompletes, history kept", async () => {
  const { svc } = fixture();
  await svc.recordEvent(learner, { courseId: "course-1", lessonId: "l2", type: "lesson_started" });
  const partial = await svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l2", type: "lesson_progress", percent: 80 });
  assert.equal(partial.percent, 0);
  assert.equal(await acode(() => svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l2", type: "lesson_progress", percent: 100 })), "VALIDATION");
  let view = await svc.getCourseProgress(learner, "course-1");
  assert.equal(view.inProgressLessons, 1);
  assert.equal(view.chapters[0].lessons[1].partialPercent, 80);
  await svc.recordEvent(learner, { courseId: "course-1", lessonId: "l2", type: "lesson_completed" });
  assert.equal((await svc.getCourseProgress(learner, "course-1")).percent, 25);
  await svc.recordEvent(learner, { courseId: "course-1", lessonId: "l2", type: "lesson_reopened" });
  view = await svc.getCourseProgress(learner, "course-1");
  assert.equal(view.percent, 0);
  assert.equal(view.chapters[0].lessons[1].state, "in_progress");
  assert.equal(svc.counts(learner).events, 4);
});

test("304: exercise below pass mark is not completion; at/above is", async () => {
  const { svc } = fixture();
  assert.equal(await acode(() => svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l3", type: "exercise_completed", score: 59 })),
    "EXERCISE_NOT_PASSED");
  assert.equal((await svc.getCourseProgress(learner, "course-1")).percent, 0);
  const ok = await svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l3", type: "exercise_completed", score: 60 });
  assert.equal(ok.percent, 25);
});

test("302: self-reported completion needs a start; verified needs evidence check", async () => {
  const { svc } = fixture({
    completionVerifier: { verify: async ({ evidenceRef }) => evidenceRef === "proof-1" },
  });
  assert.equal(await acode(() => svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l1", type: "lesson_completed" })), "EVENT_SEQUENCE");
  assert.equal(await acode(() => svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l1", type: "lesson_completed", evidenceRef: "forged" })),
    "EVENT_NOT_VERIFIED");
  const verified = await svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l1", type: "lesson_completed", evidenceRef: "proof-1" });
  assert.equal(verified.verified, true);
  assert.equal(verified.verifiedPercent, 25);
  const self = await complete(svc, learner, "l2");
  assert.equal(self.percent, 50);
  assert.equal(self.verifiedPercent, 25); // self-report never raises verified
});

test("303: roles — learner own, guardian linked child, teacher own class, admin aggregate", async () => {
  const { svc } = fixture();
  await complete(svc, learner, "l1");
  assert.equal((await svc.getLearnerProgress(guardian, "learner-1")).percent, 25);
  assert.equal(await acode(() => svc.getLearnerProgress(guardian, "learner-2")), "FORBIDDEN");
  assert.equal((await svc.getCourseProgress(teacher, "course-1", { learnerId: "learner-1" })).percent, 25);
  assert.equal(await acode(() =>
    svc.getCourseProgress(teacher, "course-1", { learnerId: "learner-2" })), "FORBIDDEN");
  const summary = await svc.getCourseSummary(teacher, "course-1");
  assert.equal(summary.learnerCount, 1);
  assert.equal(summary.learners[0].percent, 25);
  const agg = await svc.getCourseSummary(admin, "course-1");
  assert.equal(agg.scope, "institution_aggregate");
  assert.equal(agg.learnerCount, 2);
  assert.equal(agg.averagePercent, 13); // (25 + 0) / 2 rounded
  assert.equal(JSON.stringify(agg).includes("learner-1"), false);
  assert.equal(await acode(() => svc.getLearnerProgress(admin, "learner-1")), "FORBIDDEN");
  assert.equal(await acode(() => svc.getCourseSummary(learner, "course-1")), "FORBIDDEN");
});

test("303: unbound guardian/teacher ports are honest blocked, not success", async () => {
  const { svc } = fixture({ guardianLinks: null, teacherScope: null });
  assert.equal(await acode(() => svc.getLearnerProgress(guardian, "learner-1")),
    "GUARDIAN_LINK_UNAVAILABLE");
  assert.equal(await acode(() =>
    svc.getCourseProgress(teacher, "course-1", { learnerId: "learner-1" })),
    "TEACHER_SCOPE_UNAVAILABLE");
  const bare = new ProgressService();
  assert.equal(await acode(() => bare.getMyProgress(learner)), "ENROLLMENT_UNAVAILABLE");
  assert.equal(await acode(() => bare.getCourseProgress(learner, "course-1")), "STRUCTURE_UNAVAILABLE");
});

test("303: routes match screens in bn and en; payload claims dropped", async () => {
  const { svc } = fixture();
  const handle = createProgressRoutes(svc);
  assert.equal(PROGRESS_ROUTES.length, 6);
  let r = await handle({ method: "POST", path: "/api/learning/progress/events", actor: learner,
    body: { courseId: "course-1", lessonId: "l1", type: "lesson_started",
      tenantId: "t2", role: "institution_admin", percent: 100, verified: true } });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", path: "/api/learning/progress/events", actor: learner,
    body: { courseId: "course-1", lessonId: "l1", type: "lesson_completed", percent: 100 } });
  assert.equal(r.body.data.percent, 25);
  assert.equal(r.body.data.verified, false);
  r = await handle({ method: "GET", path: "/api/learning/progress/me", actor: learner, query: {} });
  assert.equal(r.body.data.percent, 25);
  r = await handle({ method: "GET", path: "/api/learning/progress/me", actor: learner,
    query: { format: "screen", locale: "bn" } });
  assert.ok(r.body.html.includes("আমার অগ্রগতি"));
  assert.ok(r.body.html.includes("25%"));
  r = await handle({ method: "GET", path: "/api/learning/progress/courses/course-1",
    actor: learner, query: { format: "screen", locale: "en" } });
  assert.ok(r.body.html.includes("English"));
  assert.ok(r.body.html.includes("Completed"));
  assert.ok(r.body.html.includes("✓"));
  r = await handle({ method: "GET", path: "/api/learning/progress/events", actor: learner });
  assert.equal(r.status, 405);
  r = await handle({ method: "GET", path: "/api/learning/progress/nope", actor: learner });
  assert.equal(r.status, 404);
  assert.ok(r.body.error.message.bn.length > 0);
  assert.ok(r.body.error.message.en.length > 0);
});

test("303: screen empty/blocked states and escaping", async () => {
  const { svc } = fixture();
  const mine = await svc.getMyProgress({ tenantId: "t1", userId: "learner-9", role: "learner" });
  assert.ok(screenForMyProgress(mine, "bn").includes("এখনো কোনো কোর্সে ভর্তি নেই"));
  assert.ok(screenForMyProgress(null, "en").includes("cannot be shown"));
  const view = await svc.getCourseProgress(learner, "course-empty");
  assert.ok(screenForCourseProgress(view, "en").includes("no lessons yet"));
  const evil = { ...view, empty: false, percent: 0, titleBn: "<script>x</script>",
    titleEn: "<script>x</script>", chapters: [] };
  assert.equal(screenForCourseProgress(evil, "en").includes("<script>"), false);
});

test("304: recalculate stores snapshot matching events; failure marks job failed", async () => {
  const { svc, courses } = fixture();
  await complete(svc, learner, "l1");
  const r = await svc.recalculate(learner, "course-1");
  assert.equal(r.status, "done");
  assert.equal(r.progress.percent, 25);
  assert.equal(svc.counts(learner).jobs, 1);
  courses.delete("t1:course-1");
  assert.equal(await acode(() => svc.recalculate(learner, "course-1")), "NOT_FOUND");
  assert.equal(svc.counts(learner).jobs, 2);
  assert.equal(svc.state.jobs[1].status, "failed");
});

test("304: audit sink failure rolls the event back; dropped enrollment refused", async () => {
  const { svc, enrollments } = fixture({
    auditSink: () => { throw new Error("down"); },
  });
  assert.equal(await acode(() => svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l1", type: "lesson_started" })), "AUDIT_UNAVAILABLE");
  assert.equal(svc.counts(learner).events, 0);
  const ok = fixture();
  ok.enrollments.set("t1:course-1:learner-1", "dropped");
  assert.equal(await acode(() => ok.svc.recordEvent(learner,
    { courseId: "course-1", lessonId: "l1", type: "lesson_started" })), "NOT_ENROLLED");
  assert.equal(enrollments.get("t1:course-1:learner-1"), "active");
});

test("304: future occurredAt and invalid inputs refused in bn/en shape", async () => {
  const { svc } = fixture();
  const future = new Date(Date.now() + 60 * 60_000).toISOString();
  assert.equal(await acode(() => svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_started", occurredAt: future })),
    "VALIDATION");
  assert.equal(await acode(() => svc.recordEvent(learner, {
    courseId: "course-1", lessonId: "l1", type: "lesson_done" })), "VALIDATION");
  assert.equal(await acode(() => svc.recordEvent(null, {})), "UNAUTHENTICATED");
  assert.equal(await acode(() => svc.getCourseProgress(learner2, "course-1",
    { learnerId: "learner-1" })), "FORBIDDEN");
});

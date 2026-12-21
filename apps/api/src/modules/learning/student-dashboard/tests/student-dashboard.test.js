// QA suite (steps 346-349): main flow, screen/API agreement,
// empty / all-completed / partial states, bn/en.
import { test } from "node:test";
import assert from "node:assert/strict";
import { StudentDashboardService, recommendNext } from "../service.js";
import { createStudentDashboardRoutes } from "../routes.js";
import {
  screenForCourses, screenForDashboard, screenForNext,
} from "../screen.js";

const learner = { id: "learner-1", tenantId: "tenant-1", role: "student" };
const course = (over = {}) => ({
  courseId: "course-a", title: { bn: "গণিত", en: "Maths" },
  status: "active", totalLessons: 10, completedLessons: 4,
  nextLesson: { lessonId: "lesson-5", title: { bn: "ভগ্নাংশ", en: "Fractions" }, position: 5 },
  lastActivityAt: "2026-12-20T10:00:00Z", ...over,
});
const fullPorts = (rows = [course()]) => ({
  enrollments: { listForLearner: async () => rows },
  progress: { getSummary: async () => ({ completedLessons: 4, totalLessons: 10 }) },
  streak: { getSummary: async () => ({ currentStreak: 3, bestStreak: 9 }) },
  mistakes: { getSummary: async () => ({ openCount: 2, dueReviewCount: 1 }) },
  languagePath: { getSummary: async () => (
    { languageCode: "en", level: "A2", completedUnits: 6, totalUnits: 20 }) },
});

test("dashboard numbers come only from bound ports", async () => {
  const svc = new StudentDashboardService(fullPorts([
    course(),
    course({ courseId: "course-b", title: "English", totalLessons: 5,
             completedLessons: 5, status: "active", nextLesson: null }),
  ]));
  const v = await svc.getDashboard(learner);
  assert.equal(v.state, "ready");
  assert.deepEqual(v.summary, {
    enrolledCourses: 2, activeCourses: 1, completedCourses: 1,
    pausedCourses: 0, completedLessons: 9, totalLessons: 15,
  });
  assert.equal(v.courses[0].percent, 40);
  assert.equal(v.courses[1].status, "completed"); // counts win
  assert.equal(v.partial, false);
  assert.ok(v.widgets.every((w) => w.state === "ready"));
  assert.equal(v.next.courseId, "course-a");
  assert.equal(v.next.lesson.lessonId, "lesson-5");
  assert.equal(v.next.reason, "continue_course");
});

test("new learner: honest empty state with a start path", async () => {
  const svc = new StudentDashboardService(fullPorts([]));
  const v = await svc.getDashboard(learner);
  assert.equal(v.state, "empty");
  assert.equal(v.next.state, "no_courses");
  assert.equal(v.summary.enrolledCourses, 0);
  assert.match(screenForDashboard(v, "bn"), /এখনো কোনো কোর্সে ভর্তি নেই/);
  assert.match(screenForDashboard(v, "en"), /Not enrolled/);
});

test("all completed: never suggested as a restart", async () => {
  const svc = new StudentDashboardService(fullPorts([
    course({ completedLessons: 10, nextLesson: null }),
  ]));
  const v = await svc.getDashboard(learner);
  assert.equal(v.state, "all_completed");
  assert.equal(v.next.state, "all_completed");
  assert.equal(v.next.lesson, null);
  assert.match(screenForNext(v.next, "en"), /All courses completed/);
});

test("completed claim with lessons remaining is not completed", async () => {
  const svc = new StudentDashboardService(fullPorts([
    course({ status: "completed" }),
  ]));
  const v = await svc.getDashboard(learner);
  assert.equal(v.courses[0].status, "active");
  assert.equal(v.next.state, "ready");
});

test("recommender prefers in-progress, then most recent, then id", () => {
  const mk = (id, done, at) => ({
    courseId: id, status: "active", completedLessons: done,
    totalLessons: 10, lastActivityAt: at,
    title: { bn: id, en: id },
    nextLesson: { lessonId: `${id}-next`, title: { bn: "x", en: "x" } },
  });
  assert.equal(recommendNext([mk("b", 0, "2026-12-20"), mk("a", 2, "2026-12-01")]).courseId, "a");
  assert.equal(recommendNext([mk("b", 2, "2026-12-20"), mk("a", 2, "2026-12-01")]).courseId, "b");
  assert.equal(recommendNext([mk("b", 0, null), mk("a", 0, null)]).courseId, "a");
  assert.equal(recommendNext([mk("a", 0, null)]).reason, "start_course");
});

test("active course without a next lesson: honest blocked card", async () => {
  const svc = new StudentDashboardService(fullPorts([
    course({ nextLesson: null }),
  ]));
  const v = await svc.getDashboard(learner);
  assert.equal(v.next.state, "blocked");
  assert.equal(v.next.reason, "no_next_lesson_available");
  assert.match(screenForNext(v.next, "bn"), /ঠিক করা যাচ্ছে না/);
});

test("completed next-lesson claim is never suggested", async () => {
  const svc = new StudentDashboardService(fullPorts([
    course({ nextLesson: { lessonId: "l1", title: "Done", completed: true } }),
  ]));
  const v = await svc.getDashboard(learner);
  assert.equal(v.courses[0].nextLesson, null);
  assert.equal(v.next.state, "blocked");
});

test("unbound core port: honest 503, not a fake empty dashboard", async () => {
  const svc = new StudentDashboardService({});
  await assert.rejects(() => svc.getDashboard(learner),
    (e) => e.code === "SOURCE_UNAVAILABLE" && e.status === 503);
  const failing = new StudentDashboardService({
    enrollments: { listForLearner: async () => { throw new Error("down"); } },
  });
  await assert.rejects(() => failing.getDashboard(learner),
    (e) => e.code === "SOURCE_UNAVAILABLE");
});

test("partial load: one widget down, rest honest, no stale numbers", async () => {
  const ports = fullPorts();
  ports.streak = { getSummary: async () => { throw new Error("down"); } };
  delete ports.mistakes; // unbound
  ports.languagePath = { getSummary: async () => null }; // empty
  const svc = new StudentDashboardService(ports);
  const v = await svc.getDashboard(learner);
  assert.equal(v.partial, true);
  const by = Object.fromEntries(v.widgets.map((w) => [w.key, w]));
  assert.equal(by.progress.state, "ready");
  assert.deepEqual([by.streak.state, by.streak.data], ["blocked", null]);
  assert.equal(by.streak.reason, "source_failed");
  assert.equal(by.mistakes.reason, "source_unavailable");
  assert.equal(by.languagePath.state, "empty");
  const html = screenForDashboard(v, "bn");
  assert.match(html, /কিছু কার্ড এখন লোড হয়নি/);
  assert.doesNotMatch(html, /বর্তমান ধারা \d/);
});

test("invalid widget data is blocked, never repaired", async () => {
  const ports = fullPorts();
  ports.progress = { getSummary: async () => ({ completedLessons: 99, totalLessons: 10 }) };
  ports.streak = { getSummary: async () => ({ currentStreak: "3", bestStreak: 9 }) };
  const svc = new StudentDashboardService(ports);
  const v = await svc.getDashboard(learner);
  const by = Object.fromEntries(v.widgets.map((w) => [w.key, w]));
  assert.equal(by.progress.reason, "invalid_source_data");
  assert.equal(by.streak.reason, "invalid_source_data");
  assert.equal(v.partial, true);
});

test("bad enrollment rows dropped and counted, duplicates deduped", async () => {
  const svc = new StudentDashboardService(fullPorts([
    course(),
    course(), // duplicate courseId
    course({ courseId: "bad-1", completedLessons: 99 }),
    course({ courseId: "bad-2", title: "" }),
    course({ courseId: "bad-3", totalLessons: -1 }),
    null,
  ]));
  const v = await svc.getDashboard(learner);
  assert.equal(v.courses.length, 1);
  assert.equal(v.droppedRows, 5);
  assert.equal(v.partial, true);
});

test("zero-lesson course: percent is null, not invented", async () => {
  const svc = new StudentDashboardService(fullPorts([
    course({ totalLessons: 0, completedLessons: 0, nextLesson: null }),
  ]));
  const v = await svc.getDashboard(learner);
  assert.equal(v.courses[0].percent, null);
  assert.doesNotMatch(screenForCourses(v, "en"), /%/);
});

test("routes: three GET paths, screen agrees with API numbers", async () => {
  const handle = createStudentDashboardRoutes(
    new StudentDashboardService(fullPorts()));
  const api = await handle({ method: "GET", path: "/api/dashboard/student", actor: learner });
  assert.equal(api.status, 200);
  assert.equal(api.body.data.summary.completedLessons, 4);
  const screen = await handle({ method: "GET", path: "/api/dashboard/student",
    actor: learner, query: { format: "screen", locale: "en" } });
  assert.match(screen.body.html, /4\/10 lessons/);
  assert.match(screen.body.html, /Fractions/);
  const next = await handle({ method: "GET", path: "/api/dashboard/student/next", actor: learner });
  assert.equal(next.body.data.next.lesson.lessonId, "lesson-5");
  const courses = await handle({ method: "GET", path: "/api/dashboard/student/courses",
    actor: learner, query: { format: "screen", locale: "bn" } });
  assert.match(courses.body.html, /গণিত/);
  assert.equal((await handle({ method: "POST", path: "/api/dashboard/student", actor: learner })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/dashboard/other", actor: learner })).status, 404);
});

test("bn and en screens both render every card", async () => {
  const svc = new StudentDashboardService(fullPorts());
  const v = await svc.getDashboard(learner);
  for (const [locale, words] of [["bn", ["আমার ড্যাশবোর্ড", "পরের পাঠ", "ভুলের খাতা"]],
                                 ["en", ["My dashboard", "Next lesson", "Mistake notebook"]]]) {
    const html = screenForDashboard(v, locale);
    for (const w of words) assert.match(html, new RegExp(w));
  }
});

test("snapshot and suggestion recorded, never served as fresh", async () => {
  let rows = [course()];
  const svc = new StudentDashboardService({
    enrollments: { listForLearner: async () => rows },
  });
  await svc.getDashboard(learner);
  rows = [course({ completedLessons: 7 })];
  const v = await svc.getDashboard(learner);
  assert.equal(v.summary.completedLessons, 7); // recomputed
  assert.equal(svc.snapshots.size, 1);
  assert.equal(svc.suggestions.length, 2);
  assert.equal(svc.suggestions[1].lessonId, "lesson-5");
});

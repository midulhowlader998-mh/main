// Security suite (step 350): other-learner access, fake progress
// cards, ads in suggestions, tenant isolation, child safety.
import { test } from "node:test";
import assert from "node:assert/strict";
import { StudentDashboardService } from "../service.js";
import { createStudentDashboardRoutes } from "../routes.js";
import { screenForDashboard } from "../screen.js";

const learner = { id: "learner-1", tenantId: "tenant-1", role: "student" };
const rows = [{
  courseId: "course-a", title: { bn: "গণিত", en: "Maths" },
  status: "active", totalLessons: 10, completedLessons: 4,
  nextLesson: { lessonId: "lesson-5", title: "Fractions" },
}];
const svcWith = (extra = {}) => new StudentDashboardService({
  enrollments: { listForLearner: async () => rows }, ...extra,
});

test("learner cannot read another learner's dashboard", async () => {
  const svc = svcWith();
  await assert.rejects(
    () => svc.getDashboard(learner, { learnerId: "learner-2" }),
    (e) => e.code === "FORBIDDEN" && e.status === 403);
  const own = await svc.getDashboard(learner, { learnerId: "learner-1" });
  assert.equal(own.learnerId, "learner-1");
});

test("teacher/admin/ops never see the personal screen", async () => {
  const svc = svcWith();
  for (const role of ["teacher", "admin", "ops", "institution_admin"]) {
    await assert.rejects(
      () => svc.getDashboard(
        { id: "staff-1", tenantId: "tenant-1", role },
        { learnerId: "learner-1" }),
      (e) => e.code === "FORBIDDEN", role);
  }
});

test("unauthenticated and malformed actors refused", async () => {
  const svc = svcWith();
  for (const actor of [null, {}, { id: "x" },
                       { id: "a b", tenantId: "t", role: "student" }]) {
    await assert.rejects(() => svc.getDashboard(actor),
      (e) => e.code === "UNAUTHENTICATED");
  }
});

test("guardian: verified link gets summary form only", async () => {
  const svc = svcWith({
    mistakes: { getSummary: async () => ({ openCount: 5, dueReviewCount: 2 }) },
    guardianLinks: { isVerifiedGuardian: async (t, g, l) =>
      t === "tenant-1" && g === "guardian-1" && l === "learner-1" },
  });
  const guardian = { id: "guardian-1", tenantId: "tenant-1", role: "parent" };
  const v = await svc.getDashboard(guardian, { learnerId: "learner-1" });
  assert.equal(v.form, "guardian_summary");
  assert.equal(v.summary.completedLessons, 4);
  assert.equal(v.next.lesson, null); // no next-lesson detail
  const mistakes = v.widgets.find((w) => w.key === "mistakes");
  assert.deepEqual([mistakes.state, mistakes.data], ["blocked", null]);
  assert.equal(mistakes.reason, "not_in_summary_scope");
  await assert.rejects(
    () => svc.getDashboard(guardian, { learnerId: "learner-9" }),
    (e) => e.code === "FORBIDDEN");
});

test("guardian port unbound or failing: honest blocked, no data", async () => {
  const guardian = { id: "guardian-1", tenantId: "tenant-1", role: "guardian" };
  await assert.rejects(
    () => svcWith().getDashboard(guardian, { learnerId: "learner-1" }),
    (e) => e.code === "GUARDIAN_LINK_UNAVAILABLE" && e.status === 503);
  const failing = svcWith({
    guardianLinks: { isVerifiedGuardian: async () => { throw new Error("x"); } },
  });
  await assert.rejects(
    () => failing.getDashboard(guardian, { learnerId: "learner-1" }),
    (e) => e.code === "GUARDIAN_LINK_UNAVAILABLE");
  // A truthy non-true answer never verifies.
  const loose = svcWith({
    guardianLinks: { isVerifiedGuardian: async () => "yes" },
  });
  await assert.rejects(
    () => loose.getDashboard(guardian, { learnerId: "learner-1" }),
    (e) => e.code === "FORBIDDEN");
});

test("tenant isolation: ports only ever see the session tenant", async () => {
  const seen = [];
  const svc = new StudentDashboardService({
    enrollments: { listForLearner: async (t, l) => { seen.push([t, l]); return rows; } },
  });
  await svc.getDashboard(learner);
  assert.deepEqual(seen, [["tenant-1", "learner-1"]]);
  // Payload tenant/role claims are dropped by the route whitelist.
  const handle = createStudentDashboardRoutes(svc);
  const res = await handle({ method: "GET", path: "/api/dashboard/student",
    actor: learner,
    query: { tenantId: "tenant-2", role: "admin", completedLessons: 999 } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.summary.completedLessons, 4);
  assert.deepEqual(seen[1], ["tenant-1", "learner-1"]);
});

test("another learner's rows from a port are dropped, not shown", async () => {
  const svc = new StudentDashboardService({
    enrollments: { listForLearner: async () => [
      ...rows,
      { ...rows[0], courseId: "course-z", learnerId: "learner-2",
        title: "Secret course" },
    ] },
    streak: { getSummary: async () => (
      { learnerId: "learner-2", currentStreak: 99, bestStreak: 99 }) },
  });
  const v = await svc.getDashboard(learner);
  assert.equal(v.courses.length, 1);
  assert.equal(v.droppedRows, 1);
  const streak = v.widgets.find((w) => w.key === "streak");
  assert.equal(streak.state, "blocked");
  assert.doesNotMatch(JSON.stringify(v), /Secret course|99/);
});

test("ranking, classmates and sponsored fields never leak", async () => {
  const svc = new StudentDashboardService({
    enrollments: { listForLearner: async () => [{
      ...rows[0], rank: 1, classAverage: 88,
      sponsored: { courseId: "ad-1", title: "Buy now" },
      nextLesson: { lessonId: "lesson-5", title: "Fractions",
                    sponsoredBy: "ad-network" },
    }] },
    progress: { getSummary: async () => (
      { completedLessons: 4, totalLessons: 10, rank: 2,
        topLearners: ["learner-2"] }) },
  });
  const v = await svc.getDashboard(learner);
  const json = JSON.stringify(v);
  assert.doesNotMatch(json, /rank|classAverage|sponsored|ad-network|Buy now|learner-2/);
  assert.doesNotMatch(screenForDashboard(v, "en"), /rank|Buy now/i);
});

test("fake progress card via caller input is impossible", async () => {
  const handle = createStudentDashboardRoutes(svcWith());
  const res = await handle({ method: "GET", path: "/api/dashboard/student",
    actor: learner,
    query: { percent: 100, currentStreak: 365, nextLessonId: "fake" } });
  assert.equal(res.body.data.courses[0].percent, 40);
  assert.equal(res.body.data.next.lesson.lessonId, "lesson-5");
});

test("titles are escaped on screen (no stored XSS)", async () => {
  const svc = new StudentDashboardService({
    enrollments: { listForLearner: async () => [{
      ...rows[0], title: '<script>alert(1)</script>',
      nextLesson: { lessonId: "l1", title: '"><img src=x>' },
    }] },
  });
  const v = await svc.getDashboard(learner);
  const html = screenForDashboard(v, "en");
  assert.doesNotMatch(html, /<script>|<img/);
  assert.match(html, /&lt;script&gt;/);
});

test("audit hook: bound failure fails closed; success recorded", async () => {
  const logged = [];
  const ok = svcWith({ auditSink: async (r) => logged.push(r) });
  const v = await ok.getDashboard(learner);
  assert.equal(v.audit, "recorded");
  assert.equal(logged.length, 1);
  assert.equal(logged[0].action, "student_dashboard.read");
  assert.equal(logged[0].tenantId, "tenant-1");
  const broken = svcWith({
    auditSink: async () => { throw new Error("down"); } });
  await assert.rejects(() => broken.getDashboard(learner),
    (e) => e.code === "AUDIT_UNAVAILABLE" && e.status === 503);
  const unbound = await svcWith().getDashboard(learner);
  assert.equal(unbound.audit, "unbound");
});

test("child-data minimisation: no name/contact/age fields exist", async () => {
  const svc = new StudentDashboardService({
    enrollments: { listForLearner: async () => [{
      ...rows[0], learnerName: "A Child", email: "a@example.com",
      age: 12, photoUrl: "https://x/y.jpg" }] },
  });
  const v = await svc.getDashboard(learner);
  assert.doesNotMatch(JSON.stringify(v),
    /A Child|example\.com|photoUrl|"age"/);
});

test("rate limit stops dashboard scraping", async () => {
  const svc = svcWith();
  for (let i = 0; i < 240; i += 1) await svc.getDashboard(learner);
  await assert.rejects(() => svc.getDashboard(learner),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
});

test("error bodies carry bn/en and no row data", async () => {
  const handle = createStudentDashboardRoutes(new StudentDashboardService({}));
  const res = await handle({ method: "GET", path: "/api/dashboard/student",
    actor: learner, query: { format: "screen", locale: "bn" } });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, "SOURCE_UNAVAILABLE");
  assert.ok(res.body.error.message.bn && res.body.error.message.en);
  assert.match(res.body.html, /ড্যাশবোর্ড এখন দেখানো যাচ্ছে না/);
});

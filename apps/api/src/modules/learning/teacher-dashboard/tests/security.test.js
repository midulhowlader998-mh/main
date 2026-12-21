// Step 345: abuse attempts against the teacher dashboard — other
// teachers' classes, child personal data, mark-changing, tenant and
// role claims. Every attempt must be blocked.
import test from "node:test";
import assert from "node:assert/strict";
import { TeacherDashboardService } from "../service.js";
import { createTeacherDashboardRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };

function fixture(over = {}) {
  return new TeacherDashboardService({
    assignments: { listForTeacher: async (_t, id) =>
      id === "teacher-1"
        ? [{ classId: "c1", subjectId: "math", classTitleBn: "ষষ্ঠ",
             classTitleEn: "Six" }]
        : [] },
    roster: { countForClass: async () => ({ learnerCount: 30 }) },
    marking: { listPending: async () => [
      { id: "sub-1", classId: "c1", kind: "homework",
        learnerId: "learner-9", learnerName: "শিশুর নাম",
        guardianPhone: "01000000000", marks: 0 },
      { id: "sub-2", classId: "c-other", kind: "exam",
        learnerName: "অন্য শিশু" },
    ] },
    weakTopics: { listForClass: async () => [] },
    results: { summaryForClass: async () =>
      ({ assessedLearners: 20, averagePercent: 60 }) },
    upcoming: { listForTeacher: async () => [] },
    ...over,
  });
}

test("other teacher's class is invisible: 404, no existence leak", async () => {
  const s = fixture();
  await assert.rejects(() => s.getClass(teacher, "c-other"),
    (e) => e.code === "NOT_FOUND" && e.status === 404);
  await assert.rejects(() => s.getPending(teacher, { classId: "c-other" }),
    (e) => e.code === "NOT_FOUND");
  const v = await s.getDashboard(teacher);
  assert.ok(!JSON.stringify(v).includes("c-other"));
  assert.equal(v.cards.pendingCount, 1); // foreign pending row filtered
});

test("student, guardian, ops and anonymous cannot open the dashboard", async () => {
  const s = fixture();
  for (const role of ["student", "learner", "guardian", "parent", "ops"])
    await assert.rejects(
      () => s.getDashboard({ tenantId: "t1", userId: "u1", role }),
      (e) => e.code === "FORBIDDEN" && e.status === 403);
  await assert.rejects(() => s.getDashboard(null),
    (e) => e.code === "UNAUTHENTICATED");
  await assert.rejects(() => s.getDashboard({ role: "teacher" }),
    (e) => e.code === "VALIDATION");
});

test("admin aggregate only via its own bound port, else honest 503", async () => {
  const admin = { tenantId: "t1", userId: "admin-1",
    role: "institution_admin" };
  await assert.rejects(() => fixture().getDashboard(admin),
    (e) => e.code === "ADMIN_SCOPE_UNAVAILABLE" && e.status === 503);
  const s = fixture({ assignments: {
    listForTeacher: async () => [],
    listForTenant: async () => [
      { classId: "c1", subjectId: "math" },
      { classId: "c-other", subjectId: "math" }] } });
  const v = await s.getDashboard(admin);
  assert.equal(v.scope, "institution_aggregate");
  assert.equal(v.cards.classCount, 2);
});

test("child personal data from ports never reaches any view or screen", async () => {
  const s = fixture();
  const handle = createTeacherDashboardRoutes(s);
  for (const path of ["/api/dashboard/teacher",
                      "/api/dashboard/teacher/classes/c1",
                      "/api/dashboard/teacher/pending"]) {
    for (const query of [{}, { format: "screen" }]) {
      const r = await handle({ method: "GET", path, actor: teacher, query });
      const text = JSON.stringify(r.body);
      for (const secret of ["learner-9", "শিশুর নাম", "01000000000",
                            "অন্য শিশু", "guardianPhone"])
        assert.ok(!text.includes(secret), `${path} leaked ${secret}`);
    }
  }
});

test("no mark-changing or write route exists", async () => {
  const handle = createTeacherDashboardRoutes(fixture());
  for (const [method, path] of [
    ["POST", "/api/dashboard/teacher"],
    ["PUT", "/api/dashboard/teacher/classes/c1"],
    ["PATCH", "/api/dashboard/teacher/pending"],
    ["DELETE", "/api/dashboard/teacher/classes/c1"],
    ["POST", "/api/dashboard/teacher/pending/sub-1/mark"],
  ]) {
    const r = await handle({ method, path, actor: teacher,
      body: { marks: 100 } });
    assert.ok(r.status === 404 || r.status === 405, `${method} ${path}`);
  }
});

test("query claims for tenant/teacher/role/counts are dropped", async () => {
  const handle = createTeacherDashboardRoutes(fixture());
  const r = await handle({ method: "GET", path: "/api/dashboard/teacher",
    actor: teacher,
    query: { tenantId: "t2", teacherId: "teacher-2", role: "owner",
             classCount: 999, pendingCount: 0 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.cards.classCount, 1);
  assert.equal(r.body.data.cards.pendingCount, 1);
  assert.equal(r.body.data.scope, "own_classes");
});

test("tenant is passed to every port from the session only", async () => {
  const seen = [];
  const s = fixture({
    assignments: { listForTeacher: async (t) => {
      seen.push(t); return [{ classId: "c1", subjectId: "math" }]; } },
    roster: { countForClass: async (t) => {
      seen.push(t); return { learnerCount: 30 }; } },
    marking: { listPending: async (t) => { seen.push(t); return []; } },
    upcoming: { listForTeacher: async (t) => { seen.push(t); return []; } },
  });
  await s.getDashboard({ tenantId: "tenant-real", userId: "teacher-1",
    role: "teacher" });
  assert.ok(seen.length >= 4);
  assert.ok(seen.every((t) => t === "tenant-real"));
});

test("titles are escaped on screen; errors carry no row data", async () => {
  const s = fixture({ assignments: { listForTeacher: async () => [
    { classId: "c1", subjectId: "math",
      classTitleBn: "<script>alert(1)</script>",
      classTitleEn: "<b>Six</b>" }] } });
  const handle = createTeacherDashboardRoutes(s);
  const r = await handle({ method: "GET", path: "/api/dashboard/teacher",
    actor: teacher, query: { format: "screen" } });
  assert.ok(!r.body.html.includes("<script>"));
  assert.match(r.body.html, /&lt;script&gt;/);
  const err = await handle({ method: "GET",
    path: "/api/dashboard/teacher/classes/c-other", actor: teacher });
  assert.equal(err.status, 404);
  assert.ok(!JSON.stringify(err.body).includes("c-other"));
});

test("rate limit blocks flooding", async () => {
  const s = fixture();
  let limited = false;
  for (let i = 0; i < 300 && !limited; i++) {
    try { await s.getDashboard(teacher); }
    catch (e) { if (e.code === "RATE_LIMITED") limited = true; else throw e; }
  }
  assert.equal(limited, true);
});

/**
 * Wave 12 Dev2: exam HTTP routes — dotted gates declared, staff
 * author view vs student view (drafts + answer keys hidden), own
 * attempts only, marker forced from session, published-result gate.
 * Gate enforcement itself is proven over real HTTP in
 * server/tests/education-wiring.test.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ExamService, createExamRoutes } from "../index.js";

function setup() {
  const svc = new ExamService({ now: () => "2026-12-20T10:00:00.000Z" });
  return { svc, routes: createExamRoutes(svc) };
}
function handler(routes, method, pattern) {
  const route = routes.find((r) => r.method === method && r.path === pattern);
  assert.ok(route, `${method} ${pattern} exists`);
  return route;
}
const ctx = (over = {}) => ({
  accountId: "teacher-1", tenantId: "tenant-1", tenantRole: "manager",
  permissions: ["tenant.exam.read", "tenant.exam.attempt", "tenant.exam.manage"],
  params: {}, query: {}, body: {}, headers: {}, ...over,
});
const student = (id = "student-1", over = {}) => ctx({
  accountId: id, tenantRole: "member",
  permissions: ["tenant.exam.read", "tenant.exam.attempt"], ...over,
});

const EXAM = {
  title: "Physics", questions: [
    { id: "m1", type: "mcq", prompt: "2+2?", marks: 1,
      options: [{ id: "a", text: "4" }, { id: "b", text: "5" }],
      correctOptionIds: ["a"], explanation: "arithmetic" },
    { id: "cq1", type: "cq", prompt: "Explain", marks: 2, stimulus: "s",
      parts: [{ id: "ka", label: "ক", maxMarks: 2, rubric: "secret rubric" }] },
  ],
};

async function publishedExam(routes) {
  const made = await handler(routes, "POST", "/api/v1/exams")
    .handler(ctx({ body: { ...EXAM, tenantId: "victim", actorRole: "ops" } }));
  assert.equal(made.status, 201);
  assert.equal(made.body.tenantId, "tenant-1", "body tenantId ignored");
  await handler(routes, "POST", "/api/v1/exams/:id/publish")
    .handler(ctx({ params: { id: made.body.id } }));
  return made.body.id;
}

test("route table: 13 routes, only exam read/attempt/manage gates", () => {
  const { routes } = setup();
  assert.equal(routes.length, 13);
  for (const r of routes) {
    assert.match(r.permission, /^tenant\.exam\.(read|attempt|manage)$/,
      `${r.method} ${r.path}`);
  }
});

test("student view hides drafts and answer keys; staff see author view", async () => {
  const { routes } = setup();
  const made = await handler(routes, "POST", "/api/v1/exams")
    .handler(ctx({ body: EXAM }));
  const examId = made.body.id;
  assert.equal(made.body.questions[0].correctOptionIds[0], "a", "author create view");

  const studentList = await handler(routes, "GET", "/api/v1/exams").handler(student());
  assert.deepEqual(studentList.body.exams, [], "draft hidden from students");
  await assert.rejects(
    handler(routes, "GET", "/api/v1/exams/:id")
      .handler(student("student-1", { params: { id: examId }, query: { view: "author" } })),
    (err) => err.code === "NOT_FOUND", "draft + author-view claim still 404");

  await handler(routes, "POST", "/api/v1/exams/:id/publish")
    .handler(ctx({ params: { id: examId } }));
  const seen = await handler(routes, "GET", "/api/v1/exams/:id")
    .handler(student("student-1", { params: { id: examId }, query: { view: "author" } }));
  assert.equal(seen.status, 200);
  assert.ok(!JSON.stringify(seen.body).includes("correctOptionIds"), "no answer key");
  assert.ok(!JSON.stringify(seen.body).includes("secret rubric"), "no rubric");
  const staffSeen = await handler(routes, "GET", "/api/v1/exams/:id")
    .handler(ctx({ params: { id: examId } }));
  assert.ok(JSON.stringify(staffSeen.body).includes("correctOptionIds"));
});

test("attempt is own-only; submit spoofing and other-student reads fail", async () => {
  const { routes } = setup();
  const examId = await publishedExam(routes);
  const attempt = await handler(routes, "POST", "/api/v1/exams/:id/attempts")
    .handler(student("student-1", {
      params: { id: examId }, body: { studentId: "victim-9" },
    }));
  assert.equal(attempt.status, 201);
  assert.equal(attempt.body.studentId, "student-1", "body studentId ignored");
  const attemptId = attempt.body.id;

  await assert.rejects(
    handler(routes, "GET", "/api/v1/exams/attempts/:attemptId")
      .handler(student("student-2", { params: { attemptId } })),
    (err) => err.code === "NOT_FOUND" && err.status === 404);
  await assert.rejects(
    handler(routes, "POST", "/api/v1/exams/attempts/:attemptId/submit")
      .handler(student("student-2", { params: { attemptId }, body: { answers: [] } })),
    (err) => err.code === "NOT_FOUND");

  const submitted = await handler(routes, "POST", "/api/v1/exams/attempts/:attemptId/submit")
    .handler(student("student-1", {
      params: { attemptId },
      body: { answers: [
        { questionId: "m1", selectedOptionIds: ["a"] },
        { questionId: "cq1", partResponses: { ka: "because" } },
      ], idempotencyKey: "submit-1" },
    }));
  assert.equal(submitted.body.result.status, "pending_marking");
  assert.equal(submitted.body.result.total, null, "unmarked CQ never poses as final");

  // Result before publish: student refused, staff sees pending.
  await assert.rejects(
    handler(routes, "GET", "/api/v1/exams/attempts/:attemptId/result")
      .handler(student("student-1", { params: { attemptId } })),
    (err) => err.code === "RESULTS_NOT_PUBLISHED" && err.status === 422);
  const staffResult = await handler(routes, "GET", "/api/v1/exams/attempts/:attemptId/result")
    .handler(ctx({ params: { attemptId } }));
  assert.equal(staffResult.body.status, "pending_marking");

  // Marking forces markerId; a student marking via handler is
  // stopped by the gate in the server, and self-marking by service.
  const marked = await handler(routes, "POST", "/api/v1/exams/attempts/:attemptId/mark-cq")
    .handler(ctx({ params: { attemptId },
      body: { questionId: "cq1", partScores: { ka: 2 }, markerId: "spoofed" } }));
  assert.equal(marked.body.result.total, 3);
  assert.equal(marked.body.attempt.cqMarks.cq1.ka.markerId, "teacher-1");

  await handler(routes, "POST", "/api/v1/exams/:id/publish-results")
    .handler(ctx({ params: { id: examId } }));
  const own = await handler(routes, "GET", "/api/v1/exams/attempts/:attemptId/result")
    .handler(student("student-1", { params: { attemptId } }));
  assert.equal(own.body.total, 3);
  assert.equal(own.body.passed, true);
});

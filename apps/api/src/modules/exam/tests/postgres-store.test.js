import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresExamStore } from "../postgres-store.js";
import { ExamService } from "../service.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresExamStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const AT = "2026-12-20T10:00:00.000Z";
const mcq = {
  id: "q1", type: "mcq", prompt: "2+2?", marks: 1,
  options: [{ id: "a", text: "3" }, { id: "b", text: "4" }],
  correctOptionIds: ["b"], explanation: null,
};
const cq = {
  id: "q2", type: "cq", prompt: "Explain.", marks: 10, stimulus: null,
  parts: [{ id: "p1", label: "p1", maxMarks: 10, rubric: null }],
};
const exam = {
  tenantId: "ten_1", id: "exam_1", title: "Math", subject: null,
  startsAt: null, endsAt: null, passMark: 4, negativeMarkPerWrong: 0,
  graceMinutes: 0, maxAttempts: 1, questions: [mcq, cq], totalMarks: 11,
  status: "published", resultsPublished: false, resultsPublishedAt: null,
  createdAt: AT, publishedAt: AT, closedAt: null,
};
const attempt = {
  id: "attempt_1", tenantId: "ten_1", examId: "exam_1",
  studentId: "stu_1", attemptNo: 1, status: "submitted", startedAt: AT,
  submittedAt: AT,
  answers: {
    q1: { questionId: "q1", selectedOptionIds: ["b"] },
    q2: { questionId: "q2", partResponses: { p1: "because" } },
  },
  cqMarks: {}, markingHistory: [], idempotencyKey: "sub-1",
  submitFingerprint: "fp", version: 2,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresExamStore(null), TypeError);
  assert.throws(() => new PostgresExamStore({}), TypeError);
});

test("insertExam stores definitions with author position in tenant context", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO exam_exams" },
    { match: "INSERT INTO exam_questions" },
    { match: "INSERT INTO exam_questions" },
  ]);
  assert.deepEqual(await store.insertExam(exam), exam);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, ["ten_1"]);
  const q2 = calls.filter((c) => c.sql.includes("INSERT INTO exam_questions"))[1];
  assert.equal(q2.params[6], 1); // position
  assert.deepEqual(JSON.parse(q2.params[5]), cq);
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("one-open-attempt backstop maps to CONFLICT", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO exam_attempts",
      error: pgError("23505", "exam_attempts_one_open_idx") },
  ]);
  await assert.rejects(store.insertAttempt({ ...attempt, status: "in_progress" }),
    (err) => err.code === "CONFLICT" && /resume/.test(err.message));
});

test("submitAttempt flips conditionally and writes answers in one tx", async () => {
  const { store, calls } = fakeStore([
    { match: "UPDATE exam_attempts SET status = 'submitted'",
      rows: [{ id: "attempt_1" }] },
    { match: "INSERT INTO exam_answers" },
    { match: "INSERT INTO exam_answers" },
    { match: "UPDATE exam_attempts SET status = 'submitted'", rows: [] },
    { match: "SELECT status FROM exam_attempts", rows: [{ status: "submitted" }] },
  ]);
  assert.deepEqual(await store.submitAttempt(attempt), attempt);
  const flip = calls.find((c) => c.sql.includes("UPDATE exam_attempts"));
  assert.match(flip.sql, /status = 'in_progress'/);
  await assert.rejects(store.submitAttempt(attempt),
    (err) => err.code === "ALREADY_SUBMITTED");
});

test("appendCqMarking bumps version conditionally; stale marker writes nothing", async () => {
  const entry = {
    questionId: "q2", partId: "p1", score: 8, maxMarks: 10,
    markerId: "marker_1", comment: null, reason: null,
    previousScore: null, at: AT,
  };
  const { store, calls } = fakeStore([
    { match: "UPDATE exam_attempts SET version = version + 1",
      rows: [{ version: 3 }] },
    { match: "INSERT INTO exam_cq_marks" },
    { match: "INSERT INTO exam_marking_audit" },
    { match: "UPDATE exam_attempts SET version = version + 1", rows: [] },
    { match: "SELECT version FROM exam_attempts", rows: [{ version: 3 }] },
  ]);
  assert.deepEqual(await store.appendCqMarking({
    tenantId: "ten_1", attemptId: "attempt_1", expectedVersion: 2,
    entries: [entry],
  }), { attemptId: "attempt_1", version: 3 });
  await assert.rejects(store.appendCqMarking({
    tenantId: "ten_1", attemptId: "attempt_1", expectedVersion: 2,
    entries: [entry],
  }), (err) => err.code === "VERSION_CONFLICT");
  // Only the winning call wrote marks/audit.
  assert.equal(calls.filter((c) => c.sql.includes("INSERT INTO exam_cq_marks"))
    .length, 1);
});

test("hydrate: real service computes result; student view strips answer key", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM exam_exams WHERE tenant_id", rows: [{
      id: "exam_1", tenant_id: "ten_1", title: "Math", subject: null,
      status: "published", starts_at: null, ends_at: null,
      total_marks: "11", pass_mark: "4", negative_mark_per_wrong: "0",
      grace_minutes: "0", max_attempts: 1, results_published: true,
      results_published_at: new Date(AT), created_at: new Date(AT),
      published_at: new Date(AT), closed_at: null,
    }] },
    { match: "FROM exam_questions WHERE tenant_id", rows: [
      { exam_id: "exam_1", definition: mcq },
      { exam_id: "exam_1", definition: cq },
    ] },
    { match: "FROM exam_attempts WHERE tenant_id", rows: [{
      id: "attempt_1", tenant_id: "ten_1", exam_id: "exam_1",
      student_id: "stu_1", attempt_no: 1, status: "submitted",
      started_at: new Date(AT), submitted_at: new Date(AT),
      idempotency_key: "sub-1", submit_fingerprint: "fp", version: 3,
    }] },
    { match: "FROM exam_answers WHERE tenant_id", rows: [
      { attempt_id: "attempt_1", question_id: "q1",
        answer: { questionId: "q1", selectedOptionIds: ["b"] } },
      { attempt_id: "attempt_1", question_id: "q2",
        answer: { questionId: "q2", partResponses: { p1: "because" } } },
    ] },
    { match: "FROM exam_cq_marks WHERE tenant_id", rows: [{
      attempt_id: "attempt_1", question_id: "q2", part_id: "p1",
      score: "8", marker_id: "marker_1", comment: null,
      marked_at: new Date(AT),
    }] },
    { match: "FROM exam_marking_audit WHERE tenant_id", rows: [{
      attempt_id: "attempt_1", question_id: "q2", part_id: "p1",
      score: "8", previous_score: null, marker_id: "marker_1",
      comment: null, reason: null, created_at: new Date(AT),
    }] },
  ]);
  const examStore = await store.hydrate("ten_1");
  assert.equal(queue.length, 0);
  const service = new ExamService({ store: examStore });
  const result = service.getStudentResult("ten_1", "attempt_1",
    { studentId: "stu_1" });
  assert.equal(result.status, "complete");
  assert.equal(result.total, 9); // MCQ 1 + CQ 8, computed, not stored
  const studentView = service.getExam("ten_1", "exam_1", { view: "student" });
  assert.equal(JSON.stringify(studentView).includes("correctOptionIds"), false);
  assert.deepEqual(studentView.questions.map((q) => q.id), ["q1", "q2"]);
  // Cross-tenant attempt reads as absent.
  assert.throws(() => service.getResult("ten_2", "attempt_1"),
    (err) => err.code === "NOT_FOUND");
});

test("migration 0003 persists question position", () => {
  const up = readFileSync(new URL(
    "../migrations/0003_exam_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0003_exam_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /ADD COLUMN position INT/);
  assert.match(down, /DROP COLUMN position/);
});

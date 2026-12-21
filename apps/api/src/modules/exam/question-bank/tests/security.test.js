// Step 275: security probes, run directly against service/API —
// never through the screen's hiding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QuestionBankService } from "../service.js";
import { createQuestionBankRoutes } from "../routes.js";
import { screenForQuestion } from "../screen.js";

const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const adminT2 = { tenantId: "t2", userId: "admin2", role: "admin" };
const teacherA = { tenantId: "t1", userId: "teacher-a", role: "teacher" };
const teacherB = { tenantId: "t1", userId: "teacher-b", role: "teacher" };
const student = { tenantId: "t1", userId: "u-s1", role: "student" };
const guardian = { tenantId: "t1", userId: "u-g1", role: "guardian" };
const staff = { tenantId: "t1", userId: "staff1", role: "staff" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };

const SECRET_EXPL = "গোপন-ব্যাখ্যা-চাবি";
const mcq = (over = {}) => ({
  subjectId: "math", chapterId: "algebra-1",
  type: "mcq", difficulty: "medium",
  stemBn: "x + 2 = 5 হলে x কত?", stemEn: "If x + 2 = 5, what is x?",
  options: [
    { textBn: "২", textEn: "2" },
    { textBn: "৩", textEn: "3", isCorrect: true },
  ],
  explanationBn: SECRET_EXPL, explanationEn: SECRET_EXPL,
  source: { title: "অনুমতিপ্রাপ্ত বই", licenceType: "licensed",
    permissionRef: "perm-secret-1" },
  ...over,
});
function build() {
  const svc = new QuestionBankService();
  const draft = svc.createQuestion(teacherA, mcq({
    stemBn: "খসড়া প্রশ্ন?", stemEn: "Draft question?",
  }));
  const pub = svc.createQuestion(teacherA, mcq());
  svc.transition(teacherB, pub.id, { to: "reviewed", childLanguageChecked: true });
  svc.transition(admin, pub.id, { to: "publishable" });
  return { svc, draft, pub };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("275 answer key never reaches student/guardian/staff/ops anywhere", async () => {
  const { svc, pub } = build();
  for (const actor of [student, guardian, staff, ops]) {
    const view = svc.getQuestion(actor, pub.id);
    const json = JSON.stringify(view);
    assert.ok(!json.includes("isCorrect"), actor.role);
    assert.ok(!json.includes(SECRET_EXPL), actor.role);
    assert.ok(!json.includes("perm-secret-1"), actor.role);
    assert.ok(!json.includes("modelAnswer"), actor.role);
    const html = screenForQuestion(view, "bn") + screenForQuestion(view, "en");
    assert.ok(!html.includes(SECRET_EXPL), actor.role);
    assert.ok(!html.includes("সঠিক উত্তর"), actor.role);
    assert.ok(!html.includes("Correct answer"), actor.role);
    const list = JSON.stringify(svc.listQuestions(actor, {}));
    assert.ok(!list.includes(SECRET_EXPL), actor.role);
    assert.ok(!list.includes("isCorrect"), actor.role);
  }
  // Search is not an answer oracle: explanation text finds nothing.
  assert.equal(svc.listQuestions(student, { q: SECRET_EXPL }).total, 0);
  assert.equal(svc.listQuestions(teacherB, { q: SECRET_EXPL }).total, 0);
  // Audit detail and errors carry no key either.
  const audit = JSON.stringify(svc.auditTrail(admin, pub.id));
  assert.ok(!audit.includes(SECRET_EXPL));
  assert.ok(!audit.includes("perm-secret-1"));
  const handle = createQuestionBankRoutes(svc);
  const res = await handle({ method: "GET",
    path: `/api/question-bank/questions/${pub.id}`, actor: student });
  assert.ok(!JSON.stringify(res).includes(SECRET_EXPL));
});

test("275 unpublished questions are invisible to students and other teachers", () => {
  const { svc, draft } = build();
  for (const actor of [student, guardian, staff, teacherB])
    assert.equal(code(() => svc.getQuestion(actor, draft.id)), "NOT_FOUND",
      actor.role);
  assert.equal(svc.listQuestions(student, {}).total, 1);
  assert.equal(svc.listQuestions(teacherB, {}).total, 1);
  // The review queue is the one deliberate exception, teachers only.
  assert.equal(svc.reviewQueue(teacherB).length, 1);
  assert.equal(svc.reviewQueue(teacherA).length, 0);
  assert.equal(code(() => svc.reviewQueue(student)), "FORBIDDEN");
  assert.equal(code(() => svc.reviewQueue(ops)), "FORBIDDEN");
});

test("275 cross-tenant: read/edit/review/select/audit all NOT_FOUND", () => {
  const { svc, pub, draft } = build();
  assert.equal(code(() => svc.getQuestion(adminT2, pub.id)), "NOT_FOUND");
  assert.equal(code(() => svc.updateQuestion(adminT2, draft.id,
    { difficulty: "hard" })), "NOT_FOUND");
  assert.equal(code(() => svc.transition(adminT2, draft.id,
    { to: "reviewed", childLanguageChecked: true })), "NOT_FOUND");
  assert.equal(code(() => svc.selectForExam(adminT2, {
    examId: "exam-x", entries: [{ questionId: pub.id, position: 1 }],
  })), "NOT_FOUND");
  assert.equal(code(() => svc.auditTrail(adminT2, pub.id)), "NOT_FOUND");
  assert.equal(svc.listQuestions(adminT2, {}).total, 0);
  assert.equal(svc.counts(adminT2).questions, 0);
  // Same stem in another tenant is its own bank, not a duplicate.
  const other = svc.createQuestion(
    { tenantId: "t2", userId: "teacher-z", role: "teacher" }, mcq());
  assert.equal(other.status, "draft");
});

test("275 review bypass and role abuse are blocked", async () => {
  const { svc, draft, pub } = build();
  // Skip review, self-publish, publish as teacher: all blocked.
  assert.equal(code(() => svc.transition(admin, draft.id,
    { to: "publishable" })), "INVALID_TRANSITION");
  const own = svc.createQuestion(admin, mcq({
    stemBn: "প্রশাসকের প্রশ্ন?", stemEn: "Admin question?",
  }));
  svc.transition(teacherB, own.id, { to: "reviewed", childLanguageChecked: true });
  assert.equal(code(() => svc.transition(admin, own.id,
    { to: "publishable" })), "SELF_REVIEW");
  // Student/staff/ops cannot create, transition, select or list paper.
  for (const actor of [student, guardian, staff, ops]) {
    assert.equal(code(() => svc.createQuestion(actor, mcq({
      stemBn: "অন্য?", stemEn: "Other?",
    }))), "FORBIDDEN", actor.role);
    assert.equal(code(() => svc.transition(actor, draft.id,
      { to: "reviewed", childLanguageChecked: true })), "FORBIDDEN", actor.role);
    assert.equal(code(() => svc.selectForExam(actor, {
      examId: "exam-1", entries: [{ questionId: pub.id, position: 1 }],
    })), "FORBIDDEN", actor.role);
    assert.equal(code(() => svc.listSelections(actor, "exam-1")),
      "FORBIDDEN", actor.role);
  }
  assert.equal(code(() => svc.getQuestion(null, pub.id)), "UNAUTHENTICATED");
  // Another teacher cannot edit or retire someone else's draft.
  assert.equal(code(() => svc.updateQuestion(teacherB, draft.id,
    { difficulty: "hard" })), "NOT_FOUND");
  assert.equal(code(() => svc.transition(teacherB, pub.id,
    { to: "retired", reason: "x" })), "FORBIDDEN");
});

test("275 mass-assignment: body role/tenant/status/author are ignored", async () => {
  const svc = new QuestionBankService();
  const handle = createQuestionBankRoutes(svc);
  const asStudent = await handle({
    method: "POST", path: "/api/question-bank/questions", actor: student,
    body: { ...mcq(), role: "admin", tenantId: "t1", status: "publishable" },
  });
  assert.equal(asStudent.status, 403);
  const created = await handle({
    method: "POST", path: "/api/question-bank/questions", actor: teacherA,
    body: { ...mcq(), role: "admin", tenantId: "t2", status: "publishable",
      authorId: "admin1", version: 99, reviewedBy: "x", publishedBy: "y" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.authorId, "teacher-a");
  assert.equal(created.body.data.version, 1);
  assert.equal(svc.listQuestions(adminT2, {}).total, 0);
  // Query-string role/tenant cannot widen a student list either.
  const list = await handle({
    method: "GET", path: "/api/question-bank/questions", actor: student,
    query: { role: "admin", tenantId: "t2", status: "draft" },
  });
  assert.equal(list.body.data.total, 0);
});

test("275 exam paper leak: selections and history are staff-side only", () => {
  const { svc, pub } = build();
  svc.selectForExam(teacherA, {
    examId: "exam-1", entries: [{ questionId: pub.id, position: 1 }] });
  for (const actor of [student, guardian, staff, ops]) {
    assert.equal(code(() => svc.listSelections(actor, "exam-1")),
      "FORBIDDEN", actor.role);
    assert.equal(code(() => svc.history(actor, pub.id)), "FORBIDDEN",
      actor.role);
  }
  for (const actor of [student, guardian, staff])
    assert.equal(code(() => svc.auditTrail(actor, pub.id)), "FORBIDDEN",
      actor.role);
  // Ops may read audit (accountability) but it carries no answer key.
  assert.ok(!JSON.stringify(svc.auditTrail(ops, pub.id)).includes(SECRET_EXPL));
  // Knowing a question is selected is fine; which exam is not shown.
  const view = svc.getQuestion(student, pub.id);
  assert.equal(view.examSelectionCount, 1);
  assert.ok(!JSON.stringify(view).includes("exam-1"));
});

test("275 audit order is complete and history cannot be rewritten via API", async () => {
  const { svc, pub } = build();
  svc.selectForExam(admin, {
    examId: "exam-1", entries: [{ questionId: pub.id, position: 1 }] });
  const audit = svc.auditTrail(admin, pub.id);
  assert.deepEqual(audit.map((r) => r.action), [
    "question.create", "question.transition",
    "question.transition", "question.select",
  ]);
  assert.deepEqual(audit.map((r) => r.actorId),
    ["teacher-a", "teacher-b", "admin1", "admin1"]);
  const history = svc.history(admin, pub.id);
  assert.deepEqual(history.map((h) => [h.version, h.status]), [
    [1, "draft"], [2, "reviewed"], [3, "publishable"],
  ]);
  const handle = createQuestionBankRoutes(svc);
  for (const method of ["PATCH", "DELETE", "POST"]) {
    const res = await handle({ method,
      path: `/api/question-bank/questions/${pub.id}/audit`, actor: admin,
      body: { action: "question.create" } });
    assert.equal(res.status, 405, method);
  }
  // Returned rows are copies: mutating them changes nothing stored.
  audit[0].action = "tampered";
  assert.equal(svc.auditTrail(admin, pub.id)[0].action, "question.create");
});

test("275 rate limit on mutations; idempotency key never leaks", () => {
  let now = 1_000_000;
  const svc = new QuestionBankService({ now: () => now });
  const q = svc.createQuestion(teacherA,
    mcq({ idempotencyKey: "secret-key-1" }));
  assert.ok(!JSON.stringify(q).includes("secret-key-1"));
  assert.ok(!JSON.stringify(svc.auditTrail(admin, q.id))
    .includes("secret-key-1"));
  for (let i = 0; i < 119; i++)
    svc.updateQuestion(teacherA, q.id, { difficulty: i % 2 ? "easy" : "hard" });
  assert.equal(code(() => svc.updateQuestion(teacherA, q.id,
    { difficulty: "easy" })), "RATE_LIMITED");
  now += 61_000;
  assert.equal(svc.updateQuestion(teacherA, q.id,
    { difficulty: "easy" }).difficulty, "easy");
});

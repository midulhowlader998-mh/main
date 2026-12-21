// Steps 272-274: main flow, screen/API, edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QuestionBankService } from "../service.js";
import { createQuestionBankRoutes } from "../routes.js";
import { screenForQuestion, screenForQuestions } from "../screen.js";

const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const teacherA = { tenantId: "t1", userId: "teacher-a", role: "teacher" };
const teacherB = { tenantId: "t1", userId: "teacher-b", role: "teacher" };
const student = { tenantId: "t1", userId: "u-s1", role: "student", studentId: "s1" };
const guardian = { tenantId: "t1", userId: "u-g1", role: "guardian" };
const staff = { tenantId: "t1", userId: "staff1", role: "staff" };

const mcq = (over = {}) => ({
  subjectId: "math", chapterId: "algebra-1",
  subjectNameBn: "গণিত", subjectNameEn: "Mathematics",
  chapterNameBn: "বীজগণিত", chapterNameEn: "Algebra",
  type: "mcq", difficulty: "medium",
  stemBn: "x + 2 = 5 হলে x-এর মান কত?",
  stemEn: "If x + 2 = 5, what is x?",
  options: [
    { textBn: "২", textEn: "2" },
    { textBn: "৩", textEn: "3", isCorrect: true },
    { textBn: "৫", textEn: "5" },
    { textBn: "৭", textEn: "7" },
  ],
  explanationBn: "x = 5 − 2 = 3।",
  explanationEn: "x = 5 - 2 = 3.",
  defaultMarks: 1,
  source: { title: "নিজের তৈরি", licenceType: "own" },
  ...over,
});
function publishable(svc, over = {}) {
  const q = svc.createQuestion(teacherA, mcq(over));
  svc.transition(teacherB, q.id, { to: "reviewed", childLanguageChecked: true });
  return svc.transition(admin, q.id, { to: "publishable" });
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("272 main flow: draft→reviewed→publishable→exam selection, counted", () => {
  const svc = new QuestionBankService();
  const q1 = publishable(svc);
  const q2 = publishable(svc, {
    stemBn: "2 × 3 = কত?", stemEn: "What is 2 x 3?", difficulty: "easy",
    options: [
      { textBn: "৫", textEn: "5" },
      { textBn: "৬", textEn: "6", isCorrect: true },
    ],
    explanationBn: "2 × 3 = 6।", explanationEn: "2 x 3 = 6.",
    defaultMarks: 2,
  });
  assert.equal(q1.status, "publishable");
  assert.equal(q1.reviewedBy, "teacher-b");
  assert.equal(q1.publishedBy, "admin1");
  const sel = svc.selectForExam(teacherA, {
    examId: "exam-1",
    entries: [
      { questionId: q1.id, position: 1 },
      { questionId: q2.id, position: 2, marks: 5 },
    ],
  });
  assert.deepEqual([sel.selected, sel.totalMarks], [2, 6]);
  assert.deepEqual(svc.counts(admin), {
    questions: 2,
    byStatus: { draft: 0, reviewed: 0, publishable: 2, retired: 0 },
    reviewedOrBeyond: 2, withSource: 2, sourceRatio: 1,
    examSelections: 2, versions: 6, audit: 8,
  });
  // Student sees the publishable question, never the key.
  const own = svc.getQuestion(student, q1.id);
  assert.equal(own.options.length, 4);
  assert.ok(!("isCorrect" in own.options[1]));
  assert.ok(!JSON.stringify(own).includes("explanation"));
  assert.ok(!JSON.stringify(own).includes("teacher-a"));
  assert.equal(svc.getQuestion(guardian, q1.id).status, "publishable");
  assert.equal(svc.getQuestion(staff, q1.id).source.title, "নিজের তৈরি");
  // Search + filters find it by stem/subject, in both languages.
  assert.equal(svc.listQuestions(teacherB, { q: "বীজগণিত" }).total, 2);
  assert.equal(svc.listQuestions(student, { difficulty: "easy" }).total, 1);
  assert.equal(svc.listQuestions(student, { subjectId: "math", type: "mcq" }).total, 2);
});

test("272 types: true/false, short answer and creative with model answers", () => {
  const svc = new QuestionBankService();
  const tf = svc.createQuestion(teacherA, mcq({
    type: "true_false", stemBn: "০ একটি জোড় সংখ্যা।", stemEn: "0 is an even number.",
    options: [
      { textBn: "সত্য", textEn: "True", isCorrect: true },
      { textBn: "মিথ্যা", textEn: "False" },
    ],
  }));
  assert.equal(tf.options.filter((o) => o.isCorrect).length, 1);
  const short = svc.createQuestion(teacherA, mcq({
    type: "short_answer", options: undefined,
    stemBn: "মৌলিক সংখ্যা কাকে বলে?", stemEn: "What is a prime number?",
    modelAnswerBn: "১-এর বড় সংখ্যা যার ভাজক শুধু ১ ও নিজে।",
    modelAnswerEn: "A number greater than 1 divisible only by 1 and itself.",
  }));
  assert.equal(short.options.length, 0);
  assert.ok(short.modelAnswerBn.includes("মৌলিক") || short.modelAnswerBn.length > 0);
  const creative = svc.createQuestion(teacherA, mcq({
    type: "creative", options: undefined, difficulty: "hard",
    stemBn: "উদ্দীপক পড়ে (ক) ও (খ) অংশের উত্তর দাও।",
    stemEn: "Read the stimulus and answer parts (a) and (b).",
    modelAnswerBn: "নমুনা উত্তর।", modelAnswerEn: "Model answer.",
    defaultMarks: 10,
  }));
  assert.equal(creative.defaultMarks, 10);
  // MCQ with a model answer, short answer without one: both invalid.
  assert.equal(code(() => svc.createQuestion(teacherA,
    mcq({ stemBn: "অন্য প্রশ্ন?", stemEn: "Other?", modelAnswerEn: "x" }))), "VALIDATION");
  assert.equal(code(() => svc.createQuestion(teacherA, mcq({
    type: "short_answer", options: undefined,
    stemBn: "আরেকটি?", stemEn: "Another?",
  }))), "VALIDATION");
});

test("273 API + bn/en screens, empty state, escape, no question DELETE", async () => {
  const svc = new QuestionBankService();
  const handle = createQuestionBankRoutes(svc);
  const created = await handle({
    method: "POST", path: "/api/question-bank/questions", actor: teacherA,
    body: { ...mcq(), status: "publishable", tenantId: "t2", role: "admin",
      authorId: "someone-else" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.authorId, "teacher-a");
  const id = created.body.data.id;
  const queue = await handle({
    method: "GET", path: "/api/question-bank/review-queue", actor: teacherB });
  assert.equal(queue.body.data.length, 1);
  assert.equal(queue.body.data[0].options[1].isCorrect, true);
  await handle({ method: "POST",
    path: `/api/question-bank/questions/${id}/transition`, actor: teacherB,
    body: { to: "reviewed", childLanguageChecked: true } });
  await handle({ method: "POST",
    path: `/api/question-bank/questions/${id}/transition`, actor: admin,
    body: { to: "publishable" } });
  const bn = await handle({ method: "GET",
    path: `/api/question-bank/questions/${id}/screen`, actor: student });
  assert.ok(bn.body.html.includes("প্রকাশযোগ্য"));
  assert.ok(bn.body.html.includes("44px"));
  assert.ok(!bn.body.html.includes("সঠিক উত্তর"));
  assert.ok(!bn.body.html.includes("ব্যাখ্যা"));
  const en = await handle({ method: "GET",
    path: `/api/question-bank/questions/${id}/screen`, actor: teacherA,
    query: { locale: "en" } });
  assert.ok(en.body.html.includes("Publishable"));
  assert.ok(en.body.html.includes("Correct answer"));
  const empty = screenForQuestions({ total: 0, items: [] }, "bn");
  assert.ok(empty.includes("এখনো কোনো প্রশ্ন নেই"));
  const evil = svc.createQuestion(teacherA, mcq({
    stemBn: "<script>alert(1)</script> কত?", stemEn: "<b>bold</b>?",
  }));
  const html = screenForQuestion(svc.getQuestion(teacherA, evil.id), "bn");
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  const del = await handle({ method: "DELETE",
    path: `/api/question-bank/questions/${id}`, actor: admin });
  assert.equal(del.status, 405);
  const missing = await handle({ method: "GET",
    path: "/api/question-bank/questions/nope", actor: admin });
  assert.equal(missing.status, 404);
});

test("274 answer rules: none/multiple correct, duplicate option/question", () => {
  const svc = new QuestionBankService();
  assert.equal(code(() => svc.createQuestion(teacherA, mcq({
    options: [{ textEn: "a" }, { textEn: "b" }],
  }))), "NO_CORRECT_ANSWER");
  assert.equal(code(() => svc.createQuestion(teacherA, mcq({
    options: [
      { textEn: "a", isCorrect: true }, { textEn: "b", isCorrect: true }],
  }))), "MULTIPLE_CORRECT_ANSWERS");
  assert.equal(code(() => svc.createQuestion(teacherA, mcq({
    options: [{ textEn: "same", isCorrect: true }, { textEn: " Same " }],
  }))), "DUPLICATE_OPTION");
  assert.equal(svc.counts(admin).questions, 0);
  const q = svc.createQuestion(teacherA, mcq());
  // Same stem, different chapter and spacing/case: still a duplicate.
  assert.equal(code(() => svc.createQuestion(teacherB, mcq({
    chapterId: "other-chapter",
    stemBn: "  x + 2 = 5 হলে x-এর মান কত  ",
    stemEn: "IF X + 2 = 5, WHAT IS X",
  }))), "DUPLICATE_QUESTION");
  assert.equal(svc.counts(admin).questions, 1);
  // Option reorder in draft keeps ids and the key follows the option.
  const correctId = q.options.find((o) => o.isCorrect).id;
  const reordered = svc.updateQuestion(teacherA, q.id, {
    expectedVersion: q.version,
    options: [...q.options].reverse().map((o) => ({
      id: o.id, textBn: o.textBn, textEn: o.textEn, isCorrect: o.isCorrect,
    })),
  });
  assert.equal(reordered.options[0].position, 1);
  assert.equal(reordered.options.find((o) => o.isCorrect).id, correctId);
  assert.equal(reordered.options.find((o) => o.isCorrect).position, 3);
  // Chapter change on a draft is allowed and audited.
  const moved = svc.updateQuestion(teacherA, q.id, { chapterId: "algebra-2" });
  assert.equal(moved.chapterId, "algebra-2");
  assert.equal(moved.version, 3);
});

test("274 review/publish gates: self-review, explanation, source, licence, image", () => {
  const svc = new QuestionBankService();
  const noExpl = svc.createQuestion(teacherA,
    mcq({ explanationBn: null, explanationEn: null }));
  assert.equal(code(() => svc.transition(teacherB, noExpl.id,
    { to: "reviewed", childLanguageChecked: true })), "EXPLANATION_REQUIRED");
  const q = svc.createQuestion(teacherA, mcq({
    stemBn: "3 + 4 = কত?", stemEn: "What is 3 + 4?", source: undefined,
  }));
  assert.equal(code(() => svc.transition(teacherA, q.id,
    { to: "reviewed", childLanguageChecked: true })), "SELF_REVIEW");
  assert.equal(code(() => svc.transition(teacherB, q.id,
    { to: "reviewed" })), "CHILD_LANGUAGE_REVIEW_REQUIRED");
  assert.equal(code(() => svc.transition(teacherB, q.id,
    { to: "publishable" })), "INVALID_TRANSITION");
  svc.transition(teacherB, q.id, { to: "reviewed", childLanguageChecked: true });
  assert.equal(code(() => svc.transition(teacherB, q.id,
    { to: "publishable" })), "FORBIDDEN");
  assert.equal(code(() => svc.transition(admin, q.id,
    { to: "publishable" })), "SOURCE_REQUIRED");
  // Send back with reason, add a restricted source: still blocked.
  assert.equal(code(() => svc.transition(teacherB, q.id,
    { to: "draft" })), "REASON_REQUIRED");
  svc.transition(teacherB, q.id, { to: "draft", reason: "উৎস বসাতে হবে" });
  svc.updateQuestion(teacherA, q.id, {
    source: { title: "কোনো বই", licenceType: "restricted" } });
  svc.transition(teacherB, q.id, { to: "reviewed", childLanguageChecked: true });
  assert.equal(code(() => svc.transition(admin, q.id,
    { to: "publishable" })), "LICENCE_NOT_CLEARED");
  svc.transition(admin, q.id, { to: "draft", reason: "লাইসেন্স ঠিক করো" });
  svc.updateQuestion(teacherA, q.id, {
    source: { title: "অনুমতিপ্রাপ্ত বই", licenceType: "licensed" } });
  svc.transition(teacherB, q.id, { to: "reviewed", childLanguageChecked: true });
  assert.equal(code(() => svc.transition(admin, q.id,
    { to: "publishable" })), "LICENCE_NOT_CLEARED");
  svc.transition(admin, q.id, { to: "draft", reason: "অনুমতির প্রমাণ লাগবে" });
  svc.updateQuestion(teacherA, q.id, {
    source: { title: "অনুমতিপ্রাপ্ত বই", licenceType: "licensed",
      permissionRef: "perm-2026-1" } });
  svc.transition(teacherB, q.id, { to: "reviewed", childLanguageChecked: true });
  assert.equal(svc.transition(admin, q.id, { to: "publishable" }).status,
    "publishable");
  // Image-required question without an image cannot publish; the
  // screen says so honestly instead of showing a broken image.
  const img = svc.createQuestion(teacherA, mcq({
    stemBn: "চিত্রে কয়টি ত্রিভুজ?", stemEn: "How many triangles in the figure?",
    requiresImage: true, imageRef: null,
  }));
  assert.equal(img.imageMissing, true);
  assert.ok(screenForQuestion(img, "bn").includes("ছবি পাওয়া যাচ্ছে না"));
  svc.transition(teacherB, img.id, { to: "reviewed", childLanguageChecked: true });
  assert.equal(code(() => svc.transition(admin, img.id,
    { to: "publishable" })), "IMAGE_MISSING");
});

test("274 used question: edit/unpublish blocked, revise copy, retire keeps links", () => {
  const svc = new QuestionBankService();
  const q = publishable(svc);
  svc.selectForExam(admin, {
    examId: "exam-1", entries: [{ questionId: q.id, position: 1 }] });
  assert.equal(code(() => svc.updateQuestion(teacherA, q.id,
    { stemEn: "Changed?" })), "QUESTION_IN_USE");
  assert.equal(code(() => svc.transition(admin, q.id,
    { to: "draft", reason: "ভুল উত্তর" })), "QUESTION_IN_USE");
  // Wrong answer found: revised copy is a fresh draft; original and
  // its exam link are untouched.
  const copy = svc.reviseQuestion(teacherA, q.id, { reason: "সঠিক উত্তর ভুল ছিল" });
  assert.equal(copy.status, "draft");
  assert.equal(copy.supersedesId, q.id);
  assert.equal(svc.getQuestion(admin, q.id).examSelectionCount, 1);
  const fixed = svc.updateQuestion(teacherA, copy.id, {
    options: copy.options.map((o, i) => ({
      id: o.id, textBn: o.textBn, textEn: o.textEn, isCorrect: i === 0,
    })),
  });
  assert.equal(fixed.options[0].isCorrect, true);
  // Retiring the original keeps the selection history readable.
  svc.transition(admin, q.id, { to: "retired", reason: "ভুল প্রশ্ন" });
  const links = svc.listSelections(admin, "exam-1");
  assert.equal(links.length, 1);
  assert.equal(links[0].questionStatus, "retired");
  assert.equal(code(() => svc.selectForExam(admin, {
    examId: "exam-2", entries: [{ questionId: q.id, position: 1 }],
  })), "NOT_PUBLISHABLE");
  const history = svc.history(admin, copy.id);
  assert.deepEqual(history.map((h) => h.action),
    ["question.revise", "question.update"]);
});

test("274 selection edges: draft blocked, duplicates, batch atomic, idempotent", () => {
  const svc = new QuestionBankService();
  const draft = svc.createQuestion(teacherA, mcq());
  const pub = publishable(svc, {
    stemBn: "5 − 1 = কত?", stemEn: "What is 5 - 1?",
    options: [{ textEn: "4", isCorrect: true }, { textEn: "6" }],
    explanationBn: "5 − 1 = 4।", explanationEn: "5 - 1 = 4.",
  });
  assert.equal(code(() => svc.selectForExam(admin, {
    examId: "exam-1", entries: [{ questionId: draft.id, position: 1 }],
  })), "NOT_PUBLISHABLE");
  // One bad entry rejects the whole batch: nothing written.
  assert.equal(code(() => svc.selectForExam(admin, {
    examId: "exam-1",
    entries: [
      { questionId: pub.id, position: 1 },
      { questionId: draft.id, position: 2 },
    ],
  })), "NOT_PUBLISHABLE");
  assert.equal(svc.listSelections(admin, "exam-1").length, 0);
  const first = svc.selectForExam(admin, {
    examId: "exam-1", idempotencyKey: "sel-1",
    entries: [{ questionId: pub.id, position: 1 }],
  });
  const again = svc.selectForExam(admin, {
    examId: "exam-1", idempotencyKey: "sel-1",
    entries: [{ questionId: pub.id, position: 1 }],
  });
  assert.equal(again.duplicate, true);
  assert.equal(again.entries[0].id, first.entries[0].id);
  assert.equal(code(() => svc.selectForExam(admin, {
    examId: "exam-1", entries: [{ questionId: pub.id, position: 2 }],
  })), "DUPLICATE_SELECTION");
  const pub2 = publishable(svc, {
    stemBn: "6 ÷ 2 = কত?", stemEn: "What is 6 / 2?",
    options: [{ textEn: "3", isCorrect: true }, { textEn: "4" }],
    explanationBn: "6 ÷ 2 = 3।", explanationEn: "6 / 2 = 3.",
  });
  assert.equal(code(() => svc.selectForExam(admin, {
    examId: "exam-1", entries: [{ questionId: pub2.id, position: 1 }],
  })), "VALIDATION");
  // Double create with one key returns the same question.
  const c1 = svc.createQuestion(teacherA, mcq({
    stemBn: "7 + 1 = কত?", stemEn: "What is 7 + 1?",
    options: [{ textEn: "8", isCorrect: true }, { textEn: "9" }],
    idempotencyKey: "create-1",
  }));
  const c2 = svc.createQuestion(teacherA, mcq({
    stemBn: "7 + 1 = কত?", stemEn: "What is 7 + 1?",
    options: [{ textEn: "8", isCorrect: true }, { textEn: "9" }],
    idempotencyKey: "create-1",
  }));
  assert.equal(c2.duplicate, true);
  assert.equal(c2.id, c1.id);
});

test("274 version conflict, audit-sink rollback, big/math stem, pagination", () => {
  const svc = new QuestionBankService();
  const big = "∫₀^π sin(x) dx = ? ".repeat(100).trim();
  const q = svc.createQuestion(teacherA, mcq({
    stemBn: big, stemEn: big,
    options: [{ textEn: "2", isCorrect: true }, { textEn: "0" }],
  }));
  assert.ok(q.stemEn.length > 1500);
  assert.equal(code(() => svc.updateQuestion(teacherA, q.id,
    { expectedVersion: 99, difficulty: "hard" })), "VERSION_CONFLICT");
  const failing = new QuestionBankService({
    auditSink: () => { throw new Error("down"); },
  });
  assert.equal(code(() => failing.createQuestion(teacherA, mcq())),
    "AUDIT_UNAVAILABLE");
  assert.equal(failing.state.questions.length, 0);
  for (let i = 0; i < 3; i++)
    publishable(svc, {
      stemBn: `প্রশ্ন নম্বর ${i}?`, stemEn: `Question number ${i}?`,
      options: [{ textEn: "yes", isCorrect: true }, { textEn: "no" }],
      explanationBn: "ব্যাখ্যা।", explanationEn: "Explanation.",
    });
  const page = svc.listQuestions(student, { limit: 2, offset: 1 });
  assert.deepEqual([page.total, page.items.length], [3, 2]);
  assert.equal(code(() => svc.listQuestions(student, { limit: 500 })),
    "VALIDATION");
});

// Practice QA (steps 316-319): main flow, screen/API match, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PracticeSessionService } from "../service.js";
import { createPracticeRoutes, PRACTICE_ROUTES } from "../routes.js";
import {
  screenForPracticeFeedback, screenForPracticeHistory,
  screenForPracticeQuestion, screenForPracticeStart,
} from "../screen.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner", ageYears: 14 };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "student", ageYears: 15 };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };

const acode = async (fn) => {
  try { await fn(); } catch (e) { return e.code; } return null;
};

const mcq = (id, difficulty = 2, over = {}) => ({
  itemId: id, type: "mcq", difficulty,
  promptBn: `প্রশ্ন ${id}`, promptEn: `Question ${id}`,
  topicId: "fractions", topicBn: "ভগ্নাংশ", topicEn: "Fractions",
  options: [
    { id: "a", labelBn: "এক", labelEn: "One" },
    { id: "b", labelBn: "দুই", labelEn: "Two" },
  ],
  correctOptionId: "b",
  explanationBn: "কারণ দুই।", explanationEn: "Because two.",
  ...over,
});
const fill = (id, difficulty = 2) => ({
  itemId: id, type: "fill_blank", difficulty,
  promptBn: "২ + ৩ = ?", promptEn: "2 + 3 = ?",
  topicId: "addition", topicBn: "যোগ", topicEn: "Addition",
  acceptedAnswers: ["5"],
  explanationBn: "২ আর ৩ মিলে ৫।", explanationEn: "2 and 3 make 5.",
});
const matching = (id, difficulty = 2) => ({
  itemId: id, type: "matching", difficulty,
  promptBn: "মিল করুন", promptEn: "Match",
  topicId: "words", topicBn: "শব্দ", topicEn: "Words",
  pairs: [
    { leftId: "l1", leftBn: "বিড়াল", leftEn: "cat",
      rightId: "r1", rightBn: "প্রাণী", rightEn: "animal" },
    { leftId: "l2", leftBn: "আম", leftEn: "mango",
      rightId: "r2", rightBn: "ফল", rightEn: "fruit" },
  ],
  explanationBn: "বিড়াল প্রাণী, আম ফল।",
  explanationEn: "A cat is an animal, a mango is a fruit.",
});
const written = (id, difficulty = 2) => ({
  itemId: id, type: "written", difficulty,
  promptBn: "কেন আকাশ নীল, লিখুন।", promptEn: "Write why the sky is blue.",
  topicId: "science", topicBn: "বিজ্ঞান", topicEn: "Science",
  modelAnswer: "আলোর বিচ্ছুরণ।",
  explanationBn: "বায়ুমণ্ডল নীল আলো বেশি ছড়ায়।",
  explanationEn: "The atmosphere scatters blue light more.",
});

function makeSvc(items, over = {}) {
  return new PracticeSessionService({
    questionSource: {
      fetchSet: async ({ setRef }) => setRef === "missing" ? null : {
        titleBn: "ভগ্নাংশ অনুশীলন", titleEn: "Fractions practice",
        courseId: "course-1", lessonId: "lesson-1",
        childSuitability: "all_ages", items,
      },
    },
    ...over,
  });
}

test("317: correct, wrong-with-explanation, skip counted separately", async () => {
  const svc = makeSvc([mcq("q1"), mcq("q2"), mcq("q3")]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.equal(s.totalItems, 3);
  assert.equal(s.scorePercent, null); // nothing scored yet, no fake 0%
  assert.equal(s.nextItem.itemId, "q1");
  const r1 = await svc.submitAnswer(learner, s.id,
    { itemId: "q1", answer: "b" });
  assert.equal(r1.feedback.outcome, "correct");
  assert.match(r1.feedback.explanation.bn, /কারণ/);
  const r2 = await svc.submitAnswer(learner, s.id,
    { itemId: "q2", answer: "a" });
  assert.equal(r2.feedback.outcome, "wrong");
  assert.equal(r2.feedback.correctAnswer.optionId, "b");
  assert.ok(r2.feedback.explanation.en);
  const r3 = await svc.submitAnswer(learner, s.id,
    { itemId: "q3", skip: true });
  assert.equal(r3.feedback.outcome, "skipped");
  assert.equal(r3.session.status, "completed");
  assert.deepEqual(r3.session.counts,
    { correct: 1, wrong: 1, skipped: 1, pendingReview: 0 });
  // Skip is not wrong: 1 of 2 scored.
  assert.equal(r3.session.scorePercent, 50);
  assert.equal(r3.session.points, 1);
});

test("317: fill-blank folds Bengali digits; matching graded as a whole", async () => {
  const svc = makeSvc([fill("f1"), matching("m1")]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  const r1 = await svc.submitAnswer(learner, s.id,
    { itemId: "f1", answer: " ৫ " });
  assert.equal(r1.feedback.outcome, "correct");
  const r2 = await svc.submitAnswer(learner, s.id,
    { itemId: "m1", answer: { pairs: { l1: "r2", l2: "r1" } } });
  assert.equal(r2.feedback.outcome, "wrong");
  assert.equal(r2.feedback.correctAnswer.pairs.length, 2);
});

test("317: written without grader is pending_review, never scored", async () => {
  const svc = makeSvc([written("w1")]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  const r = await svc.submitAnswer(learner, s.id,
    { itemId: "w1", answer: "আলো ছড়ায় বলে।" });
  assert.equal(r.feedback.outcome, "pending_review");
  assert.equal(r.feedback.explanation, null); // withheld until review
  assert.equal(r.session.scorePercent, null);
  assert.equal(r.session.counts.pendingReview, 1);
  assert.equal(r.session.status, "completed");
});

test("317: written with a real grader verdict is scored from it", async () => {
  const svc = makeSvc([written("w1")], {
    writtenGrader: { grade: async () => ({ correct: true }) },
  });
  const s = await svc.startSession(learner, { setRef: "set-1" });
  const r = await svc.submitAnswer(learner, s.id,
    { itemId: "w1", answer: "বিচ্ছুরণের জন্য।" });
  assert.equal(r.feedback.outcome, "correct");
  assert.ok(r.feedback.explanation.bn);
  assert.equal(r.session.scorePercent, 100);
});

test("319: empty answer rejected; skip must be explicit", async () => {
  const svc = makeSvc([mcq("q1")]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.equal(await acode(() => svc.submitAnswer(learner, s.id,
    { itemId: "q1", answer: "  " })), "EMPTY_ANSWER");
  assert.equal(await acode(() => svc.submitAnswer(learner, s.id,
    { itemId: "q1" })), "EMPTY_ANSWER");
  assert.equal(await acode(() => svc.submitAnswer(learner, s.id,
    { itemId: "q1", skip: true, answer: "b" })), "VALIDATION");
  const h = await svc.history(learner, {});
  assert.equal(h.totals.answered, 0); // nothing recorded
});

test("319: repeated press replays; changed answer after feedback rejected", async () => {
  const svc = makeSvc([mcq("q1"), mcq("q2")]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  const r1 = await svc.submitAnswer(learner, s.id,
    { itemId: "q1", answer: "a", idempotencyKey: "k1" });
  const dup = await svc.submitAnswer(learner, s.id,
    { itemId: "q1", answer: "a", idempotencyKey: "k1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.feedback.outcome, r1.feedback.outcome);
  const dup2 = await svc.submitAnswer(learner, s.id,
    { itemId: "q1", answer: "a" });
  assert.equal(dup2.duplicate, true);
  assert.equal(await acode(() => svc.submitAnswer(learner, s.id,
    { itemId: "q1", answer: "b" })), "ALREADY_ANSWERED");
  assert.equal(await acode(() => svc.submitAnswer(learner, s.id,
    { itemId: "q2", answer: "b", idempotencyKey: "k1" })),
    "IDEMPOTENCY_CONFLICT");
  const h = await svc.history(learner, {});
  assert.equal(h.totals.answered, 1);
  assert.equal(h.totals.wrong, 1);
});

test("319: explanation-less and duplicate items excluded, counted", async () => {
  const svc = makeSvc([
    mcq("q1"),
    mcq("q2", 2, { explanationBn: "", explanationEn: "" }),
    mcq("q1"),
    mcq("q3", 2, { correctOptionId: "zzz" }),
  ]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.equal(s.totalItems, 1);
  assert.equal(s.excludedCount, 3);
  const empty = makeSvc([mcq("q9", 2, { explanationEn: null })]);
  assert.equal(await acode(() =>
    empty.startSession(learner, { setRef: "set-1" })),
    "NO_ELIGIBLE_QUESTIONS");
});

test("319: leaving mid-session resumes the same session", async () => {
  const svc = makeSvc([mcq("q1"), mcq("q2")]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  await svc.submitAnswer(learner, s.id, { itemId: "q1", answer: "b" });
  const again = await svc.startSession(learner, { setRef: "set-1" });
  assert.equal(again.id, s.id);
  assert.equal(again.resumed, true);
  assert.equal(again.answeredCount, 1);
  assert.equal(again.nextItem.itemId, "q2");
  const h = await svc.history(learner, {});
  assert.equal(h.sessions.length, 1);
  assert.equal(h.sessions[0].status, "in_progress");
});

test("317: difficulty adapts slowly, no item repeats", async () => {
  const svc = makeSvc([
    mcq("easy", 1), mcq("mid", 2), mcq("hard", 4), mcq("mid2", 2),
  ]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.equal(s.difficultyLevel, 2);
  assert.equal(s.nextItem.itemId, "mid"); // closest to level 2
  let r = await svc.submitAnswer(learner, s.id,
    { itemId: "mid", answer: "b" });
  assert.equal(r.session.difficultyLevel, 2); // one correct: no jump
  assert.equal(r.session.nextItem.itemId, "mid2");
  r = await svc.submitAnswer(learner, s.id,
    { itemId: "mid2", answer: "b" });
  assert.equal(r.session.difficultyLevel, 3); // two in a row: +1
  assert.equal(r.session.nextItem.itemId, "hard"); // closest to 3
  r = await svc.submitAnswer(learner, s.id,
    { itemId: "hard", answer: "a" });
  r = await svc.submitAnswer(learner, s.id,
    { itemId: "easy", answer: "a" });
  assert.equal(r.session.status, "completed");
  assert.equal(r.session.answeredCount, 4);
});

test("318: routes are exactly the three spec paths; payload claims dropped", async () => {
  assert.deepEqual([...PRACTICE_ROUTES], [
    "POST /api/learning/practice/sessions",
    "POST /api/learning/practice/sessions/{id}/answers",
    "GET /api/learning/practice/history",
  ]);
  const svc = makeSvc([mcq("q1")]);
  const handle = createPracticeRoutes(svc);
  const started = await handle({
    method: "POST", path: "/api/learning/practice/sessions",
    actor: learner,
    body: { setRef: "set-1", role: "institution_admin",
      tenantId: "other", scorePercent: 100 },
  });
  assert.equal(started.status, 201);
  const answered = await handle({
    method: "POST",
    path: `/api/learning/practice/sessions/${started.body.data.id}/answers`,
    actor: learner,
    body: { itemId: "q1", answer: "a", outcome: "correct",
      correctOptionId: "a", points: 999 },
  });
  assert.equal(answered.status, 200);
  assert.equal(answered.body.data.feedback.outcome, "wrong");
  assert.equal(answered.body.data.session.points, 0);
  const wrong = await handle({
    method: "DELETE", path: "/api/learning/practice/history",
    actor: learner });
  assert.equal(wrong.status, 405);
  const unknown = await handle({
    method: "GET", path: "/api/learning/practice/nope", actor: learner });
  assert.equal(unknown.status, 404);
});

test("318: screens match API counts in bn and en, empty state honest", async () => {
  const svc = makeSvc([mcq("q1"), mcq("q2")]);
  const emptyBn = screenForPracticeHistory(
    await svc.history(learner2, {}), "bn");
  assert.match(emptyBn, /এখনো কোনো অনুশীলন হয়নি/);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.match(screenForPracticeStart(s, "bn"), /ভগ্নাংশ অনুশীলন/);
  assert.match(screenForPracticeStart(s, "en"), /Fractions practice/);
  assert.match(screenForPracticeQuestion(s, "bn"), /প্রশ্ন q1/);
  const r = await svc.submitAnswer(learner, s.id,
    { itemId: "q1", answer: "a" });
  const fbBn = screenForPracticeFeedback(r, "bn");
  assert.match(fbBn, /ভুল/);
  assert.match(fbBn, /কারণ দুই/);
  assert.match(screenForPracticeFeedback(r, "en"), /Because two/);
  const h = await svc.history(learner, {});
  const histBn = screenForPracticeHistory(h, "bn");
  assert.match(histBn, /ভগ্নাংশ/);
  assert.match(histBn, /0%/); // same number the API sent
  assert.equal(h.totals.scorePercent, 0);
});

test("317: history weak topics from recorded answers only", async () => {
  const svc = makeSvc([mcq("q1"), fill("f1"), mcq("q2")]);
  const s = await svc.startSession(learner, { setRef: "set-1" });
  await svc.submitAnswer(learner, s.id, { itemId: "q1", answer: "a" });
  await svc.submitAnswer(learner, s.id, { itemId: "f1", answer: "5" });
  await svc.submitAnswer(learner, s.id, { itemId: "q2", skip: true });
  const h = await svc.history(learner, {});
  assert.equal(h.weakTopics[0].topicId, "fractions");
  assert.equal(h.weakTopics[0].accuracyPercent, 0);
  assert.equal(h.totals.answered, 3);
  assert.equal(h.totals.skipped, 1);
});

test("317: teacher/guardian/admin summaries are counts, gated by ports", async () => {
  const svc = makeSvc([mcq("q1")], {
    roster: { canViewLearner: async ({ teacherId, learnerId }) =>
      teacherId === "teacher-1" && learnerId === "learner-1" },
    guardianLinks: { isGuardianOf: async ({ learnerId }) =>
      learnerId === "learner-1" },
  });
  const s = await svc.startSession(learner, { setRef: "set-1" });
  await svc.submitAnswer(learner, s.id, { itemId: "q1", answer: "a" });
  const t = await svc.history(teacher, { learnerId: "learner-1" });
  assert.equal(t.weakTopics[0].topicId, "fractions");
  assert.equal(JSON.stringify(t).includes("correctOptionId"), false);
  const g = await svc.history(guardian, { learnerId: "learner-1" });
  assert.equal(g.totals.wrong, 1);
  const adm = await svc.history(admin, { learnerId: "learner-1" });
  assert.equal(adm.totals.answered, 1);
  assert.equal(await acode(() =>
    svc.history(teacher, { learnerId: "learner-2" })), "FORBIDDEN");
  assert.equal(await acode(() =>
    svc.history(guardian, { learnerId: "learner-2" })), "FORBIDDEN");
});

test("319: audit hook records outcomes; audit failure rolls back", async () => {
  const seen = [];
  const svc = makeSvc([mcq("q1")],
    { auditSink: (row) => seen.push(row) });
  const s = await svc.startSession(learner, { setRef: "set-1" });
  await svc.submitAnswer(learner, s.id, { itemId: "q1", answer: "b" });
  assert.deepEqual(seen.map((r) => r.action),
    ["session.started", "answer.recorded", "session.completed"]);
  assert.equal(JSON.stringify(seen).includes("কারণ"), false);
  const broken = makeSvc([mcq("q1")],
    { auditSink: () => { throw new Error("down"); } });
  assert.equal(await acode(() =>
    broken.startSession(learner, { setRef: "set-1" })),
    "AUDIT_UNAVAILABLE");
  const h = await broken.history(learner, {});
  assert.equal(h.sessions.length, 0);
});

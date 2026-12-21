// Mistake-notebook QA (steps 321-324): main flow, screen/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MistakeNotebookService } from "../service.js";
import { createMistakeNotebookRoutes } from "../routes.js";
import { screenForNotebook, screenForSummary } from "../screen.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T10:00:00Z");

const code = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function attempt(over = {}) {
  return { attemptId: "att-1", learnerId: "learner-1", courseId: "course-1",
    subjectId: "math", subjectTitleBn: "গণিত", subjectTitleEn: "Math",
    topicId: "fractions", topicTitleBn: "ভগ্নাংশ", topicTitleEn: "Fractions",
    questionId: "q-1", isCorrect: false, givenAnswer: "১/৪", correctAnswer: "1/2",
    explanationBn: "হর এক করে যোগ করুন।", explanationEn: "Use a common denominator.",
    category: "concept_gap", recordedAt: new Date(T0).toISOString(), ...over };
}
function makeSvc(rows, over = {}) {
  let clock = T0 + 2 * DAY; // first review already due
  const svc = new MistakeNotebookService({
    attempts: { listRecordedAttempts: async () => rows },
    guardianLinks: { isVerifiedGuardian: async (t, g, l) => l === "learner-1" },
    teacherScope: { listLearners: async () => ["learner-1", "learner-2", "learner-3"] },
    now: () => clock, ...over,
  });
  svc.setClock = (ms) => { clock = ms; };
  return svc;
}

test("collects a recorded mistake with explanation and how-to-fix", async () => {
  const svc = makeSvc([attempt()]);
  const nb = await svc.getMyNotebook(learner);
  assert.equal(nb.entries.length, 1);
  const e = nb.entries[0];
  assert.equal(e.status, "needs_practice");
  assert.equal(e.occurrenceCount, 1);
  assert.equal(e.explanationMissing, false);
  assert.equal(e.howToFix.kind, "source_explanation");
  assert.equal(e.due, true);
  assert.equal(nb.totalEntries, 1); assert.equal(nb.openCount, 1);
  assert.equal(nb.learnedCount, 0); assert.equal(nb.dueCount, 1);
});

test("empty notebook is an honest empty state when source is bound", async () => {
  const svc = makeSvc([]);
  const nb = await svc.getMyNotebook(learner);
  assert.equal(nb.entries.length, 0);
  assert.match(screenForNotebook(nb, "bn"), /এখনো কোনো ভুল জমা হয়নি/);
  assert.match(screenForNotebook(nb, "en"), /No mistakes recorded yet/);
});

test("unbound source is blocked, never claimed empty", async () => {
  const svc = new MistakeNotebookService({});
  assert.equal(await code(() => svc.getMyNotebook(learner)), "SOURCE_UNAVAILABLE");
});

test("same attempt collected twice counts once; variant folds into same entry", async () => {
  const rows = [attempt(),
    attempt({ attemptId: "att-2", questionId: "q-1b", variantOfQuestionId: "q-1",
      recordedAt: new Date(T0 + DAY).toISOString() })];
  const svc = makeSvc(rows);
  await svc.getMyNotebook(learner);
  const nb = await svc.getMyNotebook(learner); // re-collect: no double count
  assert.equal(nb.entries.length, 1);
  assert.equal(nb.entries[0].occurrenceCount, 2);
  assert.deepEqual(nb.entries[0].variantQuestionIds, ["q-1b"]);
});

test("malformed source rows are skipped and counted, not guessed", async () => {
  const svc = makeSvc([attempt(),
    attempt({ attemptId: "att-x", isCorrect: "yes" }),
    attempt({ attemptId: "att-y", learnerId: "learner-9" }),
    null, { attemptId: "att-z" }]);
  const nb = await svc.getMyNotebook(learner);
  assert.equal(nb.entries.length, 1);
  assert.equal(nb.skippedSourceRows, 4);
});

test("unknown category is honestly uncategorized", async () => {
  const svc = makeSvc([attempt({ category: "laziness" })]);
  const nb = await svc.getMyNotebook(learner);
  assert.equal(nb.entries[0].category, "uncategorized");
});

test("explanation-less mistake: marked missing, general guidance labelled", async () => {
  const svc = makeSvc([attempt({ explanationBn: undefined, explanationEn: undefined })]);
  const e = (await svc.getMyNotebook(learner)).entries[0];
  assert.equal(e.explanationMissing, true);
  assert.equal(e.howToFix.kind, "general_guidance");
  assert.match(e.howToFix.bn, /ব্যাখ্যা এখনো আসেনি/);
});

test("two scheduled correct reviews reach learned; early one does not count", async () => {
  const svc = makeSvc([attempt()]);
  svc.setClock(T0); // due at once on collection
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  const first = await svc.review(learner, id, { submittedAnswer: "1/2" });
  assert.equal(first.isCorrect, true);
  assert.equal(first.countedTowardLearned, true);
  assert.equal(first.status, "reviewing");
  const early = await svc.review(learner, id, { submittedAnswer: "1/2" });
  assert.equal(early.isCorrect, true);
  assert.equal(early.countedTowardLearned, false); // before next scheduled day
  assert.equal(early.status, "reviewing");
  svc.setClock(T0 + DAY);
  const second = await svc.review(learner, id, { submittedAnswer: "1/2" });
  assert.equal(second.countedTowardLearned, true);
  assert.equal(second.status, "learned");
  assert.equal(second.nextReviewAt, null);
});

test("bangla digits and spacing normalize in grading", async () => {
  const svc = makeSvc([attempt({ givenAnswer: "৫", correctAnswer: "42" })]);
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  const r = await svc.review(learner, id, { submittedAnswer: " ৪২ " });
  assert.equal(r.isCorrect, true);
  assert.equal(r.countedTowardLearned, true);
});

test("wrong review breaks the streak and reschedules honestly", async () => {
  const svc = makeSvc([attempt()]);
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  await svc.review(learner, id, { submittedAnswer: "1/2" }); // reviewing
  svc.setClock(T0 + 5 * DAY);
  const r = await svc.review(learner, id, { submittedAnswer: "1/3" });
  assert.equal(r.isCorrect, false);
  assert.equal(r.status, "needs_practice");
  assert.equal(r.entry.correctStreak, 0);
});

test("mistake after learned reopens with history kept", async () => {
  const rows = [attempt()];
  const svc = makeSvc(rows);
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  await svc.review(learner, id, { submittedAnswer: "1/2" });
  svc.setClock(T0 + 5 * DAY);
  await svc.review(learner, id, { submittedAnswer: "1/2" }); // learned
  rows.push(attempt({ attemptId: "att-9",
    recordedAt: new Date(T0 + 6 * DAY).toISOString() }));
  svc.setClock(T0 + 6 * DAY);
  const e = (await svc.getMyNotebook(learner)).entries[0];
  assert.equal(e.status, "needs_practice");
  assert.equal(e.reopenedCount, 1);
  assert.equal(e.occurrenceCount, 2);
  assert.equal(e.learnedAt, null);
});

test("recorded correct attempt counts as correction evidence on schedule", async () => {
  const rows = [attempt(),
    attempt({ attemptId: "att-c1", isCorrect: true, givenAnswer: "1/2",
      recordedAt: new Date(T0 + 3600_000).toISOString() }),
    attempt({ attemptId: "att-c2", isCorrect: true, givenAnswer: "1/2",
      recordedAt: new Date(T0 + 2 * DAY).toISOString() })];
  const svc = makeSvc(rows);
  const e = (await svc.getMyNotebook(learner)).entries[0];
  assert.equal(e.status, "learned");
});

test("review without a source correct answer is honestly ungraded", async () => {
  const svc = makeSvc([attempt({ correctAnswer: undefined })]);
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  assert.equal(await code(() => svc.review(learner, id, { submittedAnswer: "1/2" })),
    "REVIEW_UNGRADED");
  const e = (await svc.getMyNotebook(learner)).entries[0];
  assert.equal(e.status, "needs_practice");
  assert.equal(e.reviewable, false);
});

test("empty review answer is rejected", async () => {
  const svc = makeSvc([attempt()]);
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  assert.equal(await code(() => svc.review(learner, id, { submittedAnswer: "  " })),
    "VALIDATION");
});

test("review idempotency: same key same answer replays, different conflicts", async () => {
  const svc = makeSvc([attempt()]);
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  const first = await svc.review(learner, id,
    { submittedAnswer: "1/2", idempotencyKey: "k-1" });
  const again = await svc.review(learner, id,
    { submittedAnswer: "1/2", idempotencyKey: "k-1" });
  assert.equal(again.entryId, first.entryId);
  assert.equal(again.status, first.status);
  assert.equal(svc.state.reviews.length, 1);
  assert.equal(await code(() => svc.review(learner, id,
    { submittedAnswer: "1/3", idempotencyKey: "k-1" })), "IDEMPOTENCY_CONFLICT");
});

test("learner summary: counts and weak topics from real entries", async () => {
  const svc = makeSvc([attempt(),
    attempt({ attemptId: "att-2", questionId: "q-2", topicId: "decimals",
      topicTitleBn: "দশমিক", topicTitleEn: "Decimals" })]);
  const s = await svc.getSummary(learner);
  assert.equal(s.scope, "own");
  assert.equal(s.totalEntries, 2);
  assert.equal(s.byTopic.length, 2);
  assert.equal(s.byTopic[0].openCount, 1);
});

test("guardian sees linked child's summary only, no answers", async () => {
  const svc = makeSvc([attempt()]);
  const s = await svc.getSummary(guardian, { learnerId: "learner-1" });
  assert.equal(s.scope, "guardian");
  assert.equal(s.totalEntries, 1);
  const json = JSON.stringify(s);
  assert.ok(!json.includes("1/2") && !json.includes("১/৪"));
  assert.equal(await code(() => svc.getSummary(guardian, { learnerId: "learner-2" })),
    "FORBIDDEN");
});

test("teacher sees aggregate cells; small cells suppressed", async () => {
  const rows = ["learner-1", "learner-2", "learner-3"].map((l, i) =>
    attempt({ attemptId: `att-t${i}`, learnerId: l }));
  rows.push(attempt({ attemptId: "att-solo", learnerId: "learner-1",
    questionId: "q-geo", subjectId: "geometry", category: "recall" }));
  const svc = makeSvc(rows);
  const s = await svc.getSummary(teacher, { courseId: "course-1" });
  assert.equal(s.scope, "teacher");
  assert.equal(s.byCategory.length, 1);
  assert.equal(s.byCategory[0].learnerCount, 3);
  assert.ok(s.suppressedCells >= 1);
  assert.ok(!JSON.stringify(s).includes("learner-1"));
});

test("routes: three spec paths, screen format bn/en, no delete path", async () => {
  const svc = makeSvc([attempt()]);
  const handle = createMistakeNotebookRoutes(svc);
  const me = await handle({ method: "GET", path: "/api/learning/mistakes/me", actor: learner });
  assert.equal(me.status, 200);
  assert.equal(me.body.data.entries.length, 1);
  const screen = await handle({ method: "GET", path: "/api/learning/mistakes/me",
    actor: learner, query: { format: "screen", locale: "en" } });
  assert.match(screen.body.html, /Mistake notebook/);
  assert.match(screen.body.html, /Needs practice/);
  const id = me.body.data.entries[0].id;
  const rev = await handle({ method: "POST",
    path: `/api/learning/mistakes/${id}/review`, actor: learner,
    body: { submittedAnswer: "1/2", outcome: "correct", status: "learned" } });
  assert.equal(rev.status, 200);
  assert.equal(rev.body.data.status, "reviewing"); // payload claim ignored
  const sum = await handle({ method: "GET", path: "/api/learning/mistakes/summary",
    actor: learner, query: { format: "screen", locale: "bn" } });
  assert.match(sum.body.html, /দুর্বল বিষয়ের সারাংশ/);
  const del = await handle({ method: "DELETE",
    path: `/api/learning/mistakes/${id}`, actor: learner });
  assert.equal(del.status, 404);
  const patch = await handle({ method: "PATCH", path: "/api/learning/mistakes/me",
    actor: learner, body: { status: "learned" } });
  assert.equal(patch.status, 405);
});

test("screens escape html and show counts matching the API", async () => {
  const svc = makeSvc([attempt({ subjectTitleBn: "<script>x</script>",
    subjectTitleEn: "<b>Math</b>" })]);
  const nb = await svc.getMyNotebook(learner);
  const html = screenForNotebook(nb, "bn");
  assert.ok(!html.includes("<script>"));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /1 মোট ভুল/);
  const s = await svc.getSummary(learner);
  assert.match(screenForSummary(s, "en"), /Weak-topic summary/);
});

test("audit failure rolls the review back", async () => {
  const svc = makeSvc([attempt()], { auditSink: (row) => { if (row.action === "mistake.review") throw new Error("down"); } });
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  assert.equal(await code(() => svc.review(learner, id, { submittedAnswer: "1/2" })),
    "AUDIT_UNAVAILABLE");
  const e = (await svc.getMyNotebook(learner)).entries[0];
  assert.equal(e.status, "needs_practice");
  assert.equal(svc.state.reviews.length, 0);
});

// Practice security (step 320): answer-key leakage, automated
// point farming, other learners' history, tenant isolation, roles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PracticeSessionService } from "../service.js";
import { createPracticeRoutes } from "../routes.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner", ageYears: 14 };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner", ageYears: 14 };
const otherTenant = { tenantId: "t2", userId: "learner-1", role: "learner", ageYears: 14 };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const ops = { tenantId: "t1", userId: "ops-1", role: "learner", isOps: true };

const acode = async (fn) => {
  try { await fn(); } catch (e) { return e.code; } return null;
};

const items = [
  { itemId: "q1", type: "mcq", difficulty: 2,
    promptBn: "প্রশ্ন এক", promptEn: "Question one",
    topicId: "fractions", topicBn: "ভগ্নাংশ", topicEn: "Fractions",
    options: [
      { id: "a", labelBn: "এক", labelEn: "One" },
      { id: "b", labelBn: "দুই", labelEn: "Two" }],
    correctOptionId: "b",
    explanationBn: "গোপন ব্যাখ্যা এক", explanationEn: "Secret explanation one" },
  { itemId: "f1", type: "fill_blank", difficulty: 2,
    promptBn: "শূন্যস্থান", promptEn: "Blank",
    topicId: "addition", topicBn: "যোগ", topicEn: "Addition",
    acceptedAnswers: ["গোপনউত্তর"],
    explanationBn: "গোপন ব্যাখ্যা দুই", explanationEn: "Secret explanation two" },
  { itemId: "m1", type: "matching", difficulty: 2,
    promptBn: "মিল", promptEn: "Match",
    topicId: "words", topicBn: "শব্দ", topicEn: "Words",
    pairs: [
      { leftId: "l1", leftBn: "বিড়াল", leftEn: "cat",
        rightId: "r1", rightBn: "প্রাণী", rightEn: "animal" },
      { leftId: "l2", leftBn: "আম", leftEn: "mango",
        rightId: "r2", rightBn: "ফল", rightEn: "fruit" }],
    explanationBn: "গোপন ব্যাখ্যা তিন", explanationEn: "Secret explanation three" },
];
function makeSvc(over = {}) {
  return new PracticeSessionService({
    questionSource: { fetchSet: async () => ({
      titleBn: "অনুশীলন", titleEn: "Practice",
      childSuitability: "all_ages", items }) },
    ...over,
  });
}
const leaks = (obj) => {
  const s = JSON.stringify(obj);
  return ["correctOptionId", "acceptedAnswers", "গোপন",
    "Secret explanation", "modelAnswer"].filter((x) => s.includes(x));
};

test("320: no key or explanation before answering that item", async () => {
  const svc = makeSvc();
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.deepEqual(leaks(s), []);
  const r = await svc.submitAnswer(learner, s.id,
    { itemId: "q1", answer: "a" });
  // Only q1's explanation is released; f1/m1 secrets stay hidden.
  assert.match(r.feedback.explanation.bn, /এক/);
  assert.equal(JSON.stringify(r).includes("গোপন ব্যাখ্যা দুই"), false);
  assert.equal(JSON.stringify(r).includes("গোপনউত্তর"), false);
  assert.deepEqual(leaks(r.session), []);
  const h = await svc.history(learner, {});
  assert.deepEqual(leaks(h), []);
});

test("320: matching rights order does not leak the pairing", async () => {
  const svc = makeSvc();
  const s = await svc.startSession(learner, { setRef: "set-1" });
  await svc.submitAnswer(learner, s.id, { itemId: "q1", skip: true });
  const r = await svc.submitAnswer(learner, s.id,
    { itemId: "f1", skip: true });
  const next = r.session.nextItem;
  assert.equal(next.type, "matching");
  assert.equal(next.pairs, undefined);
  // Rotated: right at index i is not left i's pair.
  assert.notEqual(next.rights[0].id, "r1");
});

test("320: automated bulk answers blocked — current item only", async () => {
  const svc = makeSvc();
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.equal(await acode(() => svc.submitAnswer(learner, s.id,
    { itemId: "f1", answer: "গোপনউত্তর" })), "OUT_OF_ORDER");
  assert.equal(await acode(() => svc.submitAnswer(learner, s.id,
    { itemId: "m1", answer: { pairs: { l1: "r1", l2: "r2" } } })),
    "OUT_OF_ORDER");
  const h = await svc.history(learner, {});
  assert.equal(h.totals.answered, 0);
  assert.equal(h.totals.scorePercent, null);
});

test("320: other learner / other tenant cannot touch a session", async () => {
  const svc = makeSvc();
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.equal(await acode(() => svc.submitAnswer(learner2, s.id,
    { itemId: "q1", answer: "b" })), "NOT_FOUND");
  assert.equal(await acode(() => svc.submitAnswer(otherTenant, s.id,
    { itemId: "q1", answer: "b" })), "NOT_FOUND");
  const h2 = await svc.history(otherTenant, {});
  assert.equal(h2.sessions.length, 0);
  assert.equal(await acode(() =>
    svc.history(learner2, { learnerId: "learner-1" })), "FORBIDDEN");
});

test("320: unbound question source is honest blocked, nothing started", async () => {
  const svc = new PracticeSessionService({});
  assert.equal(await acode(() =>
    svc.startSession(learner, { setRef: "set-1" })),
    "QUESTION_SOURCE_NOT_CONFIGURED");
  const h = await svc.history(learner, {});
  assert.equal(h.sessions.length, 0);
  const down = makeSvc({ questionSource: {
    fetchSet: async () => { throw new Error("provider secret detail"); } } });
  const handle = createPracticeRoutes(down);
  const res = await handle({ method: "POST",
    path: "/api/learning/practice/sessions", actor: learner,
    body: { setRef: "set-1" } });
  assert.equal(res.status, 503);
  assert.equal(JSON.stringify(res.body).includes("provider secret"), false);
});

test("320: unbound roster/guardian ports blocked, not waved through", async () => {
  const svc = makeSvc();
  assert.equal(await acode(() =>
    svc.history(teacher, { learnerId: "learner-1" })),
    "ROSTER_NOT_CONFIGURED");
  assert.equal(await acode(() =>
    svc.history(guardian, { learnerId: "learner-1" })),
    "GUARDIAN_LINK_NOT_CONFIGURED");
});

test("320: non-learner roles and ops cannot practice as a learner", async () => {
  const svc = makeSvc();
  for (const actor of [teacher, guardian, ops,
    { tenantId: "t1", userId: "x", role: "institution_admin" }])
    assert.equal(await acode(() =>
      svc.startSession(actor, { setRef: "set-1" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.startSession(null,
    { setRef: "set-1" })), "UNAUTHENTICATED");
});

test("320: child suitability enforced from session claims", async () => {
  const svc = makeSvc({ questionSource: { fetchSet: async () => ({
    titleBn: "প্রাপ্তবয়স্ক", titleEn: "Adults",
    childSuitability: "adults_only", minAge: 18, items }) } });
  assert.equal(await acode(() =>
    svc.startSession({ ...learner, isChild: true }, { setRef: "set-1" })),
    "CHILD_NOT_SUITABLE");
  assert.equal(await acode(() =>
    svc.startSession(learner, { setRef: "set-1" })),
    "CHILD_NOT_SUITABLE"); // ageYears 14 < minAge 18
});

test("320: grader failure records nothing", async () => {
  const svc = new PracticeSessionService({
    questionSource: { fetchSet: async () => ({
      titleBn: "লিখিত", titleEn: "Written", childSuitability: "all_ages",
      items: [{ itemId: "w1", type: "written", difficulty: 2,
        promptBn: "লিখুন", promptEn: "Write",
        explanationBn: "ব্যাখ্যা", explanationEn: "Explanation" }] }) },
    writtenGrader: { grade: async () => { throw new Error("down"); } },
  });
  const s = await svc.startSession(learner, { setRef: "set-1" });
  assert.equal(await acode(() => svc.submitAnswer(learner, s.id,
    { itemId: "w1", answer: "উত্তর" })), "GRADER_UNAVAILABLE");
  const h = await svc.history(learner, {});
  assert.equal(h.totals.answered, 0);
});

test("320: route errors carry bn/en and no key material", async () => {
  const svc = makeSvc();
  const handle = createPracticeRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/learning/practice/sessions/nope/answers",
    actor: learner, body: { itemId: "q1", answer: "b" } });
  assert.equal(res.status, 404);
  assert.ok(res.body.error.message.bn);
  assert.ok(res.body.error.message.en);
  assert.deepEqual(leaks(res.body), []);
});

test("320: skipping harvests no key or explanation", async () => {
  const svc = makeSvc();
  const s = await svc.startSession(learner, { setRef: "set-1" });
  const r = await svc.submitAnswer(learner, s.id,
    { itemId: s.nextItem.itemId, skip: true });
  assert.equal(r.feedback.outcome, "skipped");
  assert.equal(r.feedback.explanation, null);
  assert.equal(r.feedback.correctAnswer, null);
  assert.deepEqual(leaks(r), []);
  assert.equal(r.session.counts.skipped, 1);
  assert.equal(r.session.scorePercent, null); // skip is not wrong
});

test("320: undeclared child suitability fails closed for children", async () => {
  const svc = makeSvc({ questionSource: { fetchSet: async () => ({
    titleBn: "অঘোষিত", titleEn: "Undeclared", items }) } });
  assert.equal(await acode(() =>
    svc.startSession({ ...learner, isChild: true }, { setRef: "set-1" })),
    "CHILD_NOT_SUITABLE");
  // Known age under 18 counts as a child claim on its own.
  assert.equal(await acode(() =>
    svc.startSession(learner2, { setRef: "set-1" })),
    "CHILD_NOT_SUITABLE");
  const adult = await svc.startSession(
    { tenantId: "t1", userId: "adult-1", role: "learner", ageYears: 30 },
    { setRef: "set-1" });
  assert.equal(adult.status, "in_progress");
});

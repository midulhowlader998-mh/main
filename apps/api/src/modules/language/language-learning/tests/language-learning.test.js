// Language-learning QA (steps 311-314): main flow, screen/API match,
// edge cases. Port doubles below are test fixtures for the host ports,
// not shipped language content.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LanguagePathService, VocabularyTrainer } from "../service.js";
import { createLanguageLearningRoutes, LANGUAGE_LEARNING_ROUTES } from "../routes.js";
import {
  screenForLanguageChoice, screenForPath, screenForLookup,
  screenForPronunciation,
} from "../screen.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const learner = { tenantId: "t1", userId: "learner-1", role: "learner", ageYears: 20 };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner", ageYears: 22 };
const parent = { tenantId: "t1", userId: "parent-1", role: "parent", childIds: ["learner-1"] };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function ports(over = {}) {
  return {
    contentSource: {
      resolveRef: async ({ refId }) => refId.startsWith("missing")
        ? null
        : { published: true, targetLanguage: "en", cefr: "A1", childSuitability: "all_ages" },
      lookup: async ({ term }) => term === "fixture-known"
        ? { meanings: [
            { meaningBn: "fixture-meaning-1", meaningEn: "fixture meaning one", partOfSpeech: "noun", source: "fixture-source" },
            { meaningBn: "fixture-meaning-2", meaningEn: "fixture meaning two", partOfSpeech: "verb" },
          ] }
        : { meanings: [] },
      checkVocabAnswer: async ({ answer }) => ({ correct: answer === "fixture-right" }),
    },
    evidenceVerifier: {
      verifyCompletion: async ({ evidenceRef }) => ({ verified: evidenceRef === "evidence-ok" }),
    },
    speechJudge: {
      judgePronunciation: async ({ audioRef }) => audioRef === "audio-clear"
        ? { verdict: "correct", confidence: 0.9 }
        : { verdict: "correct", confidence: 0.3 },
    },
    childSafety: { check: async () => ({ allowed: true }) },
    ...over,
  };
}
function draftPath(svc, over = {}) {
  return svc.createPath(teacher, {
    slug: "spoken-english-a1", titleBn: "কথ্য ইংরেজি", titleEn: "Spoken English",
    targetLanguage: "en", cefrLevel: "A2", childSuitability: "all_ages", ...over,
  });
}
function addStructure(svc, pathId) {
  const u1 = svc.addUnit(teacher, pathId, { titleBn: "ভিত্তি", titleEn: "Basics", cefr: "A1" });
  const l1 = svc.addLesson(teacher, pathId, u1.id, {
    titleBn: "পরিচিতি", titleEn: "Intro", kind: "mixed",
    contentRefs: [{ kind: "vocab", refId: "vocab-1" }, { kind: "frame", refId: "frame-1" }],
  });
  const l2 = svc.addLesson(teacher, pathId, u1.id, {
    titleBn: "অভিবাদন", titleEn: "Greetings", kind: "pronunciation",
    contentRefs: [{ kind: "vocab", refId: "vocab-2" }],
  });
  const u2 = svc.addUnit(teacher, pathId, { titleBn: "অনুশীলন", titleEn: "Practice", cefr: "A2" });
  const l3 = svc.addLesson(teacher, pathId, u2.id, {
    titleBn: "কথোপকথন", titleEn: "Conversation", kind: "conversation",
    contentRefs: [{ kind: "frame", refId: "frame-2" }],
  });
  return { u1, u2, l1, l2, l3 };
}
async function publishedPath(svc, over = {}) {
  const path = draftPath(svc, over);
  const structure = addStructure(svc, path.id);
  await svc.publishPath(admin, path.id);
  return { path: svc.getPath(teacher, path.id), ...structure };
}

test("312: draft -> units/lessons -> publish -> enroll -> sequential complete, counted", async () => {
  const srsCalls = [];
  const svc = new LanguagePathService(ports({
    srsPort: { recordAttempts: async (x) => { srsCalls.push(x); } },
  }));
  const { path, l1, l2, l3 } = await publishedPath(svc);
  assert.equal(path.status, "published");
  assert.equal(path.unitCount, 2);
  assert.equal(path.lessonCount, 3);
  assert.equal(path.learnerCount, 0);
  assert.deepEqual(path.units[0].lessons[0].practiceSteps,
    ["vocabulary_review", "sentence_practice", "pronunciation", "conversation_prompt"]);

  // Before enrollment refs stay hidden; after, only the first lesson opens.
  const before = svc.myPath(learner, { targetLanguage: "en" });
  assert.equal(before.empty, false);
  assert.equal(before.paths[0].units[0].lessons[0].contentRefs.length, 0);
  const enrollment = await svc.enroll(learner, path.id, { idempotencyKey: "e1" });
  assert.equal(enrollment.status, "active");
  assert.equal(enrollment.totalLessons, 3);
  const mine = svc.myPath(learner, { targetLanguage: "en" }).paths[0];
  assert.equal(mine.units[0].lessons[0].locked, false);
  assert.equal(mine.units[0].lessons[0].contentRefs.length, 2);
  assert.equal(mine.units[0].lessons[1].locked, true);
  assert.equal(mine.units[0].lessons[1].contentRefs.length, 0);

  // Locked lesson cannot complete even with good evidence.
  assert.equal(await acode(() => svc.completeLesson(learner, l2.id, { evidenceRef: "evidence-ok" })),
    "LESSON_LOCKED");
  const done1 = await svc.completeLesson(learner, l1.id, { evidenceRef: "evidence-ok" });
  assert.equal(done1.completedLessons, 1);
  assert.equal(done1.srsStatus, "recorded");
  assert.equal(srsCalls.length, 1);
  assert.equal(srsCalls[0].attempts[0].refId, "vocab-1");
  // Duplicate submission: same result, no double progress or SRS.
  const dup = await svc.completeLesson(learner, l1.id, { evidenceRef: "evidence-ok" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.completedLessons, 1);
  assert.equal(srsCalls.length, 1);

  await svc.completeLesson(learner, l2.id, { evidenceRef: "evidence-ok" });
  const done3 = await svc.completeLesson(learner, l3.id, { evidenceRef: "evidence-ok" });
  assert.equal(done3.completedLessons, 3);
  const after = svc.myPath(learner, { targetLanguage: "en" }).paths[0];
  assert.equal(after.progressPercent, 100);
  assert.equal(after.learnerCount, 1);
});

test("312: empty path list is honest; unbound content is labelled, not invented", async () => {
  const svc = new LanguagePathService();
  const mine = svc.myPath(learner, { targetLanguage: "en" });
  assert.equal(mine.empty, true);
  assert.deepEqual(mine.paths, []);
  assert.equal(mine.contentStatus, "unbound");
  const html = screenForLanguageChoice(mine, "bn");
  assert.match(html, /বিষয়বস্তু এখনো যুক্ত হয়নি/);
  const htmlEn = screenForLanguageChoice(mine, "en");
  assert.match(htmlEn, /Content is not connected yet/);
});

test("312: publish gates — structure, suitability, resolved refs, content port", async () => {
  const svc = new LanguagePathService(ports());
  const bare = draftPath(svc, { slug: "bare", childSuitability: undefined });
  assert.equal(await acode(() => svc.publishPath(admin, bare.id)), "PUBLISH_GATE_FAILED");

  const noRefs = draftPath(svc, { slug: "no-refs" });
  const u = svc.addUnit(teacher, noRefs.id, { titleBn: "একক", titleEn: "Unit", cefr: "A1" });
  svc.addLesson(teacher, noRefs.id, u.id, { titleBn: "পাঠ", titleEn: "Lesson", contentRefs: [] });
  assert.equal(await acode(() => svc.publishPath(admin, noRefs.id)), "PUBLISH_GATE_FAILED");

  const missing = draftPath(svc, { slug: "missing-ref" });
  const u2 = svc.addUnit(teacher, missing.id, { titleBn: "একক", titleEn: "Unit", cefr: "A1" });
  svc.addLesson(teacher, missing.id, u2.id, {
    titleBn: "পাঠ", titleEn: "Lesson",
    contentRefs: [{ kind: "vocab", refId: "missing-1" }],
  });
  assert.equal(await acode(() => svc.publishPath(admin, missing.id)), "PUBLISH_GATE_FAILED");
  assert.equal(svc.getPath(teacher, missing.id).status, "draft");

  const unbound = new LanguagePathService();
  const p = draftPath(unbound);
  addStructure(unbound, p.id);
  assert.equal(await acode(() => unbound.publishPath(admin, p.id)), "CONTENT_UNAVAILABLE");
});

test("312: CEFR order — unit above ceiling or going backwards is rejected", () => {
  const svc = new LanguagePathService(ports());
  const path = draftPath(svc); // ceiling A2
  assert.equal(code(() => svc.addUnit(teacher, path.id,
    { titleBn: "কঠিন", titleEn: "Hard", cefr: "B1" })), "VALIDATION");
  svc.addUnit(teacher, path.id, { titleBn: "দ্বিতীয়", titleEn: "Second", cefr: "A2", position: 2 });
  assert.equal(code(() => svc.addUnit(teacher, path.id,
    { titleBn: "তৃতীয়", titleEn: "Third", cefr: "A1", position: 3 })), "VALIDATION");
  assert.equal(code(() => svc.addUnit(teacher, path.id,
    { titleBn: "দ্বৈত", titleEn: "Dup", cefr: "A2", position: 2 })), "DUPLICATE_POSITION");
});

test("314: lookup — unknown is honest, multiple meanings all return, unbound is 503", async () => {
  const svc = new LanguagePathService(ports());
  const known = await svc.lookup(learner, { targetLanguage: "en", term: "fixture-known" });
  assert.equal(known.known, true);
  assert.equal(known.meanings.length, 2);
  assert.equal(known.meanings[0].source, "fixture-source");
  assert.equal(known.meanings[1].source, null);
  const unknown = await svc.lookup(learner, { targetLanguage: "en", term: "fixture-unknown" });
  assert.equal(unknown.known, false);
  assert.deepEqual(unknown.meanings, []);
  assert.match(screenForLookup(unknown, "bn"), /অর্থ জানা নেই/);
  assert.match(screenForLookup(known, "en"), /fixture meaning one/);
  assert.match(screenForLookup(known, "en"), /fixture meaning two/);

  const unbound = new LanguagePathService();
  assert.equal(await acode(() => unbound.lookup(learner,
    { targetLanguage: "en", term: "fixture-known" })), "CONTENT_UNAVAILABLE");
});

test("314: pronunciation — mic denied, unbound judge, low confidence, clear verdict", async () => {
  const svc = new LanguagePathService(ports());
  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  const mic = await svc.recordPronunciation(learner,
    { lessonId: l1.id, targetRef: "vocab-1", micDenied: true });
  assert.equal(mic.verdict, "mic_denied");
  assert.equal(mic.confidence, null);
  assert.match(screenForPronunciation(mic, "bn"), /মাইক্রোফোনের অনুমতি পাওয়া যায়নি/);

  const unclear = await svc.recordPronunciation(learner,
    { lessonId: l1.id, targetRef: "vocab-1", audioRef: "audio-mumble" });
  assert.equal(unclear.verdict, "uncertain"); // judge said correct at 0.3
  const clear = await svc.recordPronunciation(learner,
    { lessonId: l1.id, targetRef: "vocab-1", audioRef: "audio-clear", clientAttemptId: "p1" });
  assert.equal(clear.verdict, "correct");
  const dup = await svc.recordPronunciation(learner,
    { lessonId: l1.id, targetRef: "vocab-1", audioRef: "audio-clear", clientAttemptId: "p1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.id, clear.id);
  assert.equal("audioRef" in clear, false);

  const unbound = new LanguagePathService(ports({ speechJudge: null }));
  const { path: p2, l1: l2 } = await publishedPath(unbound);
  await unbound.enroll(learner, p2.id);
  const noJudge = await unbound.recordPronunciation(learner,
    { lessonId: l2.id, targetRef: "vocab-1", audioRef: "audio-clear" });
  assert.equal(noJudge.verdict, "unavailable");
  assert.match(screenForPronunciation(noJudge, "en"), /unavailable/);
});

test("312: vocab attempts judged by content port; unbound blocks; SRS only from attempts", async () => {
  const srsCalls = [];
  const svc = new LanguagePathService(ports({
    srsPort: { recordAttempts: async (x) => { srsCalls.push(x); } },
  }));
  const trainer = new VocabularyTrainer(svc);
  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  const wrong = await trainer.recordAttempt(learner,
    { lessonId: l1.id, refId: "vocab-1", answer: "fixture-wrong" });
  assert.equal(wrong.correct, false);
  const right = await trainer.recordAttempt(learner,
    { lessonId: l1.id, refId: "vocab-1", answer: "fixture-right", clientAttemptId: "v1" });
  assert.equal(right.correct, true);
  assert.equal(right.srsStatus, "recorded");
  assert.equal(srsCalls.length, 2);
  const dup = await trainer.recordAttempt(learner,
    { lessonId: l1.id, refId: "vocab-1", answer: "fixture-right", clientAttemptId: "v1" });
  assert.equal(dup.duplicate, true);
  assert.equal(srsCalls.length, 2);
  // A ref outside the lesson is not practiceable through it.
  assert.equal(await acode(() => trainer.recordAttempt(learner,
    { lessonId: l1.id, refId: "vocab-99", answer: "fixture-right" })), "VALIDATION");

  const unbound = new LanguagePathService(ports({
    contentSource: { resolveRef: ports().contentSource.resolveRef },
  }));
  const { path: p2, l1: l2 } = await publishedPath(unbound);
  await unbound.enroll(learner, p2.id);
  assert.equal(await acode(() => unbound.recordVocabAttempt(learner,
    { lessonId: l2.id, refId: "vocab-1", answer: "fixture-right" })), "CONTENT_UNAVAILABLE");
});

test("313: routes match screens; counts on screen equal API counts, bn and en", async () => {
  const svc = new LanguagePathService(ports());
  const handle = createLanguageLearningRoutes(svc);
  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  await svc.completeLesson(learner, l1.id, { evidenceRef: "evidence-ok" });

  const api = await handle({ method: "GET", path: "/api/learning/language/path",
    actor: learner, query: { targetLanguage: "en" } });
  assert.equal(api.status, 200);
  assert.equal(api.body.data.paths[0].completedLessons, 1);
  assert.equal(api.body.data.paths[0].lessonCount, 3);

  const screen = await handle({ method: "GET",
    path: `/api/learning/language/paths/${path.id}/screen`,
    actor: learner, query: { locale: "bn" } });
  assert.equal(screen.status, 200);
  assert.match(screen.body.html, /1\/3 সম্পন্ন/);
  assert.match(screen.body.html, /শেষ হয়েছে/);
  assert.match(screen.body.html, /শব্দ অনুশীলন/);
  const screenEn = await handle({ method: "GET",
    path: `/api/learning/language/paths/${path.id}/screen`,
    actor: learner, query: { locale: "en" } });
  assert.match(screenEn.body.html, /1\/3 completed/);
  assert.match(screenEn.body.html, /Done/);

  const choice = await handle({ method: "GET",
    path: "/api/learning/language/path/screen",
    actor: learner, query: { targetLanguage: "en", locale: "bn" } });
  assert.match(choice.body.html, /ভাষা বাছুন/);
  assert.equal(LANGUAGE_LEARNING_ROUTES.length, 20);
  assert.ok(LANGUAGE_LEARNING_ROUTES.includes("GET /api/learning/language/path"));
  assert.ok(LANGUAGE_LEARNING_ROUTES.includes(
    "POST /api/learning/language/lessons/{id}/complete"));
  assert.ok(LANGUAGE_LEARNING_ROUTES.includes("POST /api/learning/language/pronunciation"));

  const notFound = await handle({ method: "GET", path: "/api/learning/language/nope", actor: learner });
  assert.equal(notFound.status, 404);
  const wrongMethod = await handle({ method: "DELETE",
    path: `/api/learning/language/paths/${path.id}`, actor: admin });
  assert.equal(wrongMethod.status, 405);
});

test("314: RTL path renders isolated rtl; RTL language claimed ltr is rejected", async () => {
  const svc = new LanguagePathService(ports({
    contentSource: {
      resolveRef: async () => ({ published: true, targetLanguage: "ar", cefr: "A1", childSuitability: "all_ages" }),
    },
  }));
  assert.equal(code(() => svc.createPath(teacher, {
    slug: "arabic-ltr", titleBn: "আরবি", titleEn: "Arabic", targetLanguage: "ar",
    cefrLevel: "A1", scriptDirection: "ltr", childSuitability: "all_ages",
  })), "VALIDATION");
  const path = svc.createPath(teacher, {
    slug: "arabic-a1", titleBn: "আরবি", titleEn: "Arabic", targetLanguage: "ar",
    cefrLevel: "A1", scriptDirection: "rtl", childSuitability: "all_ages",
  });
  const u = svc.addUnit(teacher, path.id, { titleBn: "ভিত্তি", titleEn: "Basics", cefr: "A1" });
  svc.addLesson(teacher, path.id, u.id, {
    titleBn: "পরিচিতি", titleEn: "Intro", contentRefs: [{ kind: "vocab", refId: "vocab-1" }],
  });
  await svc.publishPath(admin, path.id);
  await svc.enroll(learner, path.id);
  const view = svc.myPath(learner, { targetLanguage: "ar" }).paths[0];
  assert.equal(view.scriptDirection, "rtl");
  const html = screenForPath(view, "bn");
  assert.match(html, /dir="rtl"/);
  assert.match(html, /unicode-bidi:isolate/);
});

test("312: teacher summary counts only; guardian sees own child level; quality lists gaps", async () => {
  const svc = new LanguagePathService(ports());
  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  await svc.enroll(learner2, path.id);
  await svc.completeLesson(learner, l1.id, { evidenceRef: "evidence-ok" });
  await svc.recordPronunciation(learner,
    { lessonId: l1.id, targetRef: "vocab-1", audioRef: "audio-clear" });

  const summary = svc.summary(teacher, path.id);
  assert.equal(summary.activeLearners, 2);
  assert.equal(summary.completedLessons, 1);
  assert.equal(summary.pronunciationVerdicts.correct, 1);
  assert.equal(JSON.stringify(summary).includes("learner-1"), false);

  const child = svc.childLevel(parent, { childId: "learner-1" });
  assert.equal(child.paths.length, 1);
  assert.equal(child.paths[0].completedLessons, 1);
  assert.equal(child.paths[0].progressPercent, 33);

  const draft = draftPath(svc, { slug: "draft-gaps" });
  const quality = await svc.quality(admin);
  const row = quality.paths.find((p) => p.pathId === draft.id);
  assert.equal(row.lessonCount, 0);
  assert.equal(quality.contentStatus, "available");
});

test("314: drop and re-enroll keep recorded progress; archive closes enrollment", async () => {
  const svc = new LanguagePathService(ports());
  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  await svc.completeLesson(learner, l1.id, { evidenceRef: "evidence-ok" });
  svc.drop(learner, path.id);
  assert.equal(await acode(() => svc.completeLesson(learner, l1.id,
    { evidenceRef: "evidence-ok" })), "NOT_ENROLLED");
  await svc.enroll(learner, path.id);
  assert.equal(svc.myPath(learner, { targetLanguage: "en" }).paths[0].completedLessons, 1);
  svc.archivePath(admin, path.id);
  // Archived path is invisible to a non-enrolled learner: no existence leak.
  assert.equal(await acode(() => svc.enroll(learner2, path.id)), "NOT_FOUND");
  assert.equal(svc.myPath(learner, { targetLanguage: "en" }).empty, true);
});

test("314: idempotency — same key same data duplicates, different data conflicts", async () => {
  const svc = new LanguagePathService(ports());
  const first = svc.createPath(teacher, {
    slug: "idem-path", titleBn: "পথ", titleEn: "Path", targetLanguage: "en",
    cefrLevel: "A1", childSuitability: "all_ages", idempotencyKey: "k1",
  });
  const again = svc.createPath(teacher, {
    slug: "idem-path", titleBn: "পথ", titleEn: "Path", targetLanguage: "en",
    cefrLevel: "A1", childSuitability: "all_ages", idempotencyKey: "k1",
  });
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(code(() => svc.createPath(teacher, {
    slug: "other-path", titleBn: "পথ", titleEn: "Path", targetLanguage: "en",
    cefrLevel: "A1", childSuitability: "all_ages", idempotencyKey: "k1",
  })), "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => draftPath(svc, { slug: "idem-path" })), "DUPLICATE_SLUG");
});

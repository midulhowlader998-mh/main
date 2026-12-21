// Language-learning security (step 315): abuse attempts run directly
// against service/API, bypassing screens. Port doubles are fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LanguagePathService } from "../service.js";
import { createLanguageLearningRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const teacher2 = { tenantId: "t1", userId: "teacher-2", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const learner = { tenantId: "t1", userId: "learner-1", role: "learner", ageYears: 20 };
const otherTenantAdmin = { tenantId: "t2", userId: "admin-9", role: "institution_admin" };
const otherTenantLearner = { tenantId: "t2", userId: "learner-9", role: "learner", ageYears: 20 };
const ops = { tenantId: "t1", userId: "ops-1", role: "ops", isOps: true };
const child = { tenantId: "t1", userId: "child-1", role: "learner", isChild: true, ageYears: 10 };
const parent = { tenantId: "t1", userId: "parent-1", role: "parent", childIds: ["child-1"] };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function ports(over = {}) {
  return {
    contentSource: {
      resolveRef: async () => ({ published: true, targetLanguage: "en", cefr: "A1", childSuitability: "all_ages" }),
      lookup: async () => ({ meanings: [
        { meaningBn: "fixture-meaning-1", childSuitability: "adults_only" },
        { meaningBn: "fixture-meaning-2", childSuitability: "all_ages" },
      ] }),
      checkVocabAnswer: async () => ({ correct: true }),
    },
    evidenceVerifier: {
      verifyCompletion: async ({ evidenceRef }) => ({ verified: evidenceRef === "evidence-ok" }),
    },
    speechJudge: { judgePronunciation: async () => ({ verdict: "correct", confidence: 0.95 }) },
    childSafety: { check: async () => ({ allowed: true }) },
    ...over,
  };
}
async function publishedPath(svc, over = {}) {
  const path = svc.createPath(teacher, {
    slug: "spoken-english-a1", titleBn: "কথ্য ইংরেজি", titleEn: "Spoken English",
    targetLanguage: "en", cefrLevel: "A2", childSuitability: "all_ages", ...over,
  });
  const u = svc.addUnit(teacher, path.id, { titleBn: "ভিত্তি", titleEn: "Basics", cefr: "A1" });
  const l1 = svc.addLesson(teacher, path.id, u.id, {
    titleBn: "পরিচিতি", titleEn: "Intro",
    contentRefs: [{ kind: "vocab", refId: "vocab-1" }],
  });
  const l2 = svc.addLesson(teacher, path.id, u.id, {
    titleBn: "অভিবাদন", titleEn: "Greetings",
    contentRefs: [{ kind: "vocab", refId: "vocab-2" }],
  });
  await svc.publishPath(admin, path.id);
  return { path, l1, l2 };
}

test("315: other tenant cannot read, enroll, complete, summarize or audit", async () => {
  const svc = new LanguagePathService(ports());
  const { path, l1 } = await publishedPath(svc);
  assert.equal(code(() => svc.getPath(otherTenantAdmin, path.id)), "NOT_FOUND");
  assert.equal(await acode(() => svc.enroll(otherTenantLearner, path.id)), "NOT_FOUND");
  assert.equal(await acode(() => svc.completeLesson(otherTenantLearner, l1.id,
    { evidenceRef: "evidence-ok" })), "NOT_FOUND");
  assert.equal(code(() => svc.summary(otherTenantAdmin, path.id)), "NOT_FOUND");
  assert.equal(code(() => svc.listAudit(otherTenantAdmin, path.id)), "NOT_FOUND");
  assert.equal(svc.listPaths(otherTenantAdmin).length, 0);
  assert.equal(svc.myPath(otherTenantLearner, { targetLanguage: "en" }).empty, true);
});

test("315: role abuse — learner/ops cannot author or publish; self-publish blocked", async () => {
  const svc = new LanguagePathService(ports());
  const draft = svc.createPath(teacher, {
    slug: "draft-1", titleBn: "খসড়া", titleEn: "Draft", targetLanguage: "en",
    cefrLevel: "A1", childSuitability: "all_ages",
  });
  assert.equal(code(() => svc.createPath(learner, {
    slug: "learner-path", titleBn: "পথ", titleEn: "Path", targetLanguage: "en",
    cefrLevel: "A1",
  })), "FORBIDDEN");
  assert.equal(code(() => svc.createPath(ops, {
    slug: "ops-path", titleBn: "পথ", titleEn: "Path", targetLanguage: "en",
    cefrLevel: "A1",
  })), "FORBIDDEN");
  // Draft is invisible to learners, so publish reads as NOT_FOUND.
  assert.equal(await acode(() => svc.publishPath(learner, draft.id)), "NOT_FOUND");
  assert.equal(await acode(() => svc.publishPath(teacher, draft.id)), "FORBIDDEN");
  // Admin who authored a path still cannot publish their own.
  const own = svc.createPath(admin, {
    slug: "admin-own", titleBn: "নিজের", titleEn: "Own", targetLanguage: "en",
    cefrLevel: "A1", childSuitability: "all_ages",
  });
  assert.equal(await acode(() => svc.publishPath(admin, own.id)), "SELF_REVIEW_FORBIDDEN");
  // Another teacher cannot edit someone else's draft structure.
  assert.equal(code(() => svc.addUnit(teacher2, draft.id,
    { titleBn: "একক", titleEn: "Unit", cefr: "A1" })), "NOT_FOUND");
  // Ops cannot enroll or complete as a learner.
  const { path, l1 } = await publishedPath(svc);
  assert.equal(await acode(() => svc.enroll(ops, path.id)), "FORBIDDEN");
  assert.equal(await acode(() => svc.completeLesson(ops, l1.id,
    { evidenceRef: "evidence-ok" })), "FORBIDDEN");
  assert.equal(code(() => svc.getPath(null, path.id)), "UNAUTHENTICATED");
});

test("315: fake completion — unbound evidence, rejected evidence, locked skip", async () => {
  const unbound = new LanguagePathService(ports({ evidenceVerifier: null }));
  const a = await publishedPath(unbound);
  await unbound.enroll(learner, a.path.id);
  assert.equal(await acode(() => unbound.completeLesson(learner, a.l1.id,
    { evidenceRef: "evidence-ok" })), "EVIDENCE_UNAVAILABLE");
  assert.equal(unbound.myPath(learner, { targetLanguage: "en" })
    .paths[0].completedLessons, 0);

  const svc = new LanguagePathService(ports());
  const { path, l1, l2 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  assert.equal(await acode(() => svc.completeLesson(learner, l1.id,
    { evidenceRef: "forged" })), "EVIDENCE_REJECTED");
  assert.equal(await acode(() => svc.completeLesson(learner, l2.id,
    { evidenceRef: "evidence-ok" })), "LESSON_LOCKED");
  assert.equal(svc.myPath(learner, { targetLanguage: "en" }).paths[0].completedLessons, 0);
  // Not enrolled at all.
  const stranger = { tenantId: "t1", userId: "learner-7", role: "learner", ageYears: 30 };
  assert.equal(await acode(() => svc.completeLesson(stranger, l1.id,
    { evidenceRef: "evidence-ok" })), "NOT_ENROLLED");
});

test("315: mass assignment — body role/tenant/status/level/score/age dropped at API", async () => {
  const svc = new LanguagePathService(ports());
  const handle = createLanguageLearningRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/learning/language/paths",
    actor: learner,
    body: { slug: "inject", titleBn: "পথ", titleEn: "Path", targetLanguage: "en",
      cefrLevel: "A1", role: "owner", tenantId: "t2", status: "published" } });
  assert.equal(created.status, 403);

  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(child, path.id).catch(() => {});
  const childComplete = await handle({ method: "POST",
    path: `/api/learning/language/lessons/${l1.id}/complete`, actor: child,
    body: { evidenceRef: "evidence-ok", ageYears: 30, isChild: false,
      level: "C2", score: 100, completedLessons: 99 } });
  // Child gate ran with host claims; completion itself is the real one.
  assert.equal(childComplete.status, 200);
  assert.equal(childComplete.body.data.completedLessons, 1);
  assert.equal("level" in childComplete.body.data, false);
  assert.equal("score" in childComplete.body.data, false);
});

test("315: child safety — adults_only, guardian consent, unbound port, lookup filter", async () => {
  const svc = new LanguagePathService(ports());
  const adults = await publishedPath(svc,
    { slug: "adults-only", childSuitability: "adults_only" });
  assert.equal(await acode(() => svc.enroll(child, adults.path.id)), "CHILD_NOT_SUITABLE");
  const teen = { tenantId: "t1", userId: "teen-1", role: "learner", ageYears: 16 };
  assert.equal(await acode(() => svc.enroll(teen, adults.path.id)), "CHILD_NOT_SUITABLE");

  const guarded = await publishedPath(svc,
    { slug: "guarded", childSuitability: "guardian_required" });
  assert.equal(await acode(() => svc.enroll(child, guarded.path.id)), "CHILD_NOT_SUITABLE");
  const consented = { ...child, guardianConsent: true };
  assert.equal((await svc.enroll(consented, guarded.path.id)).status, "active");

  const unbound = new LanguagePathService(ports({ childSafety: null }));
  const open = await publishedPath(unbound);
  assert.equal(await acode(() => unbound.enroll(child, open.path.id)),
    "CHILD_SAFETY_UNAVAILABLE");
  // Adults are not blocked by the missing child port.
  assert.equal((await unbound.enroll(learner, open.path.id)).status, "active");

  const denied = new LanguagePathService(ports({
    childSafety: { check: async () => ({ allowed: false }) },
  }));
  const deniedPath = await publishedPath(denied);
  assert.equal(await acode(() => denied.enroll(child, deniedPath.path.id)),
    "CHILD_NOT_SUITABLE");

  // Lookup for a child drops adults-only meanings, keeps the rest.
  const found = await svc.lookup(child, { targetLanguage: "en", term: "fixture" });
  assert.equal(found.meanings.length, 1);
  assert.equal(found.meanings[0].meaningBn, "fixture-meaning-2");
});

test("315: guardian sees only own child; teacher summary leaks no learner ids", async () => {
  const svc = new LanguagePathService(ports());
  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(child, path.id);
  await svc.completeLesson(child, l1.id, { evidenceRef: "evidence-ok" });
  assert.equal(code(() => svc.childLevel(parent, { childId: "learner-1" })), "FORBIDDEN");
  assert.equal(code(() => svc.childLevel(learner, { childId: "child-1" })), "FORBIDDEN");
  const own = svc.childLevel(parent, { childId: "child-1" });
  assert.equal(own.paths[0].completedLessons, 1);
  const summary = svc.summary(teacher, path.id);
  assert.equal(JSON.stringify(summary).includes("child-1"), false);
  assert.equal(code(() => svc.summary(teacher2, path.id)), "FORBIDDEN");
  assert.equal(code(() => svc.summary(learner, path.id)), "FORBIDDEN");
});

test("315: unsuitable content cannot enter a child path at publish", async () => {
  const svc = new LanguagePathService(ports({
    contentSource: {
      resolveRef: async () => ({ published: true, targetLanguage: "en",
        cefr: "A1", childSuitability: "adults_only" }),
    },
  }));
  const path = svc.createPath(teacher, {
    slug: "child-path", titleBn: "শিশু", titleEn: "Child", targetLanguage: "en",
    cefrLevel: "A1", childSuitability: "all_ages",
  });
  const u = svc.addUnit(teacher, path.id, { titleBn: "একক", titleEn: "Unit", cefr: "A1" });
  svc.addLesson(teacher, path.id, u.id, {
    titleBn: "পাঠ", titleEn: "Lesson",
    contentRefs: [{ kind: "vocab", refId: "vocab-1" }],
  });
  assert.equal(await acode(() => svc.publishPath(admin, path.id)), "PUBLISH_GATE_FAILED");
  assert.equal(svc.getPath(teacher, path.id).status, "draft");
});

test("315: secrets/refs never leak — views, screens, audit, errors", async () => {
  const svc = new LanguagePathService(ports());
  const handle = createLanguageLearningRoutes(svc);
  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  await svc.completeLesson(learner, l1.id, { evidenceRef: "evidence-ok" });
  const attempt = await svc.recordPronunciation(learner,
    { lessonId: l1.id, targetRef: "vocab-1", audioRef: "audio-secret-ref" });
  const view = svc.getPath(learner, path.id);
  const audit = svc.listAudit(admin, path.id);
  const screen = await handle({ method: "GET",
    path: `/api/learning/language/paths/${path.id}/screen`, actor: learner });
  for (const blob of [JSON.stringify(view), JSON.stringify(audit),
    JSON.stringify(attempt), screen.body.html]) {
    assert.equal(blob.includes("evidence-ok"), false);
    assert.equal(blob.includes("audio-secret-ref"), false);
  }
  // Locked lesson refs hidden from enrolled learner.
  const l2view = view.units[0].lessons[1];
  assert.equal(l2view.locked, false); // l1 done, so l2 open now
  const fresh = { tenantId: "t1", userId: "learner-3", role: "learner", ageYears: 25 };
  await svc.enroll(fresh, path.id);
  const freshView = svc.getPath(fresh, path.id);
  assert.deepEqual(freshView.units[0].lessons[1].contentRefs, []);
});

test("315: XSS in titles is escaped on screens", async () => {
  const svc = new LanguagePathService(ports());
  const path = svc.createPath(teacher, {
    slug: "xss-path", titleBn: "<script>alert(1)</script>",
    titleEn: "<img src=x onerror=alert(1)>", targetLanguage: "en",
    cefrLevel: "A1", childSuitability: "all_ages",
  });
  const u = svc.addUnit(teacher, path.id,
    { titleBn: "<b>একক</b>", titleEn: "Unit", cefr: "A1" });
  svc.addLesson(teacher, path.id, u.id, {
    titleBn: "পাঠ", titleEn: "Lesson",
    contentRefs: [{ kind: "vocab", refId: "vocab-1" }],
  });
  await svc.publishPath(admin, path.id);
  const handle = createLanguageLearningRoutes(svc);
  const screen = await handle({ method: "GET",
    path: `/api/learning/language/paths/${path.id}/screen`,
    actor: learner, query: { locale: "en" } });
  assert.equal(screen.body.html.includes("<script>"), false);
  assert.equal(screen.body.html.includes("<img"), false);
  assert.match(screen.body.html, /&lt;img/);
});

test("315: audit hook failure rolls the whole mutation back", async () => {
  let failAudit = false;
  const svc = new LanguagePathService(ports({
    auditSink: () => { if (failAudit) throw new Error("sink down"); },
  }));
  const { path, l1 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  failAudit = true;
  assert.equal(await acode(() => svc.completeLesson(learner, l1.id,
    { evidenceRef: "evidence-ok" })), "AUDIT_UNAVAILABLE");
  assert.equal(svc.myPath(learner, { targetLanguage: "en" })
    .paths[0].completedLessons, 0);
  failAudit = false;
  const done = await svc.completeLesson(learner, l1.id, { evidenceRef: "evidence-ok" });
  assert.equal(done.completedLessons, 1);
  const actions = svc.listAudit(admin, path.id).map((r) => r.action);
  assert.deepEqual(actions,
    ["path.created", "unit.added", "lesson.added", "lesson.added",
     "path.published", "learner.enrolled", "lesson.completed"]);
});

test("315: pronunciation cannot fake a pass — malformed judge, locked lesson", async () => {
  const svc = new LanguagePathService(ports({
    speechJudge: { judgePronunciation: async () => ({ verdict: "perfect", confidence: 2 }) },
  }));
  const { path, l1, l2 } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  const attempt = await svc.recordPronunciation(learner,
    { lessonId: l1.id, targetRef: "vocab-1", audioRef: "audio-x" });
  assert.equal(attempt.verdict, "uncertain");
  assert.equal(await acode(() => svc.recordPronunciation(learner,
    { lessonId: l2.id, targetRef: "vocab-2", audioRef: "audio-x" })), "LESSON_LOCKED");
  const stranger = { tenantId: "t1", userId: "learner-8", role: "learner", ageYears: 40 };
  assert.equal(await acode(() => svc.recordPronunciation(stranger,
    { lessonId: l1.id, targetRef: "vocab-1", audioRef: "audio-x" })), "NOT_ENROLLED");
});

test("315: rate limit stops mutation floods", async () => {
  const svc = new LanguagePathService(ports());
  const { path } = await publishedPath(svc);
  await svc.enroll(learner, path.id);
  let limited = false;
  for (let i = 0; i < 200 && !limited; i += 1) {
    try {
      await svc.recordPronunciation(learner,
        { targetRef: "vocab-1", micDenied: true, clientAttemptId: `flood-${i}` });
    } catch (e) {
      assert.equal(e.code, "RATE_LIMITED");
      limited = true;
    }
  }
  assert.equal(limited, true);
});

// Mistake-notebook Security (step 325): abuse attempts with real
// requests against the service/routes. Every attempt must be
// blocked; a pass here means the block held.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MistakeNotebookService } from "../service.js";
import { createMistakeNotebookRoutes } from "../routes.js";

const learner = { tenantId: "t1", userId: "learner-1", role: "learner" };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner" };
const otherTenant = { tenantId: "t2", userId: "learner-1", role: "learner" };
const guardian = { tenantId: "t1", userId: "guardian-1", role: "guardian" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const ops = { tenantId: "t1", userId: "ops-1", role: "learner", isOps: true };
const T0 = Date.parse("2026-12-01T10:00:00Z");

const code = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };
function attempt(over = {}) {
  return { attemptId: "att-1", learnerId: "learner-1", courseId: "course-1",
    subjectId: "math", topicId: "fractions", questionId: "q-1",
    isCorrect: false, givenAnswer: "1/4", correctAnswer: "1/2",
    explanationBn: "ব্যাখ্যা", category: "concept_gap",
    recordedAt: new Date(T0).toISOString(), ...over };
}
function makeSvc(rows = [attempt()], over = {}) {
  return new MistakeNotebookService({
    attempts: { listRecordedAttempts: async (t, learnerId) =>
      t === "t1" ? rows.filter((r) => r && r.learnerId === learnerId) : [] },
    guardianLinks: { isVerifiedGuardian: async (t, g, l) => l === "learner-1" },
    teacherScope: { listLearners: async () => ["learner-1"] },
    now: () => T0 + 86_400_000, ...over,
  });
}

test("another learner cannot review or see the entry (404, no existence leak)", async () => {
  const svc = makeSvc();
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  assert.equal(await code(() => svc.review(learner2, id, { submittedAnswer: "1/2" })),
    "NOT_FOUND");
  const nb2 = await svc.getMyNotebook(learner2);
  assert.equal(nb2.entries.length, 0);
});

test("cross-tenant id is indistinguishable from absent", async () => {
  const svc = makeSvc();
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  assert.equal(await code(() => svc.review(otherTenant, id, { submittedAnswer: "1/2" })),
    "NOT_FOUND");
  assert.equal((await svc.getMyNotebook(otherTenant)).entries.length, 0);
});

test("payload cannot inject learnerId/tenant/role/status/outcome", async () => {
  const svc = makeSvc();
  const handle = createMistakeNotebookRoutes(svc);
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  const r = await handle({ method: "POST", path: `/api/learning/mistakes/${id}/review`,
    actor: learner2,
    body: { submittedAnswer: "1/2", learnerId: "learner-1", tenantId: "t1",
      role: "learner", status: "learned", outcome: "correct" } });
  assert.equal(r.status, 404);
  const me = await handle({ method: "GET", path: "/api/learning/mistakes/me",
    actor: learner2, query: { learnerId: "learner-1" } });
  assert.equal(me.body.data.learnerId, "learner-2");
  assert.equal(me.body.data.entries.length, 0);
});

test("self-declared correction without the right answer changes nothing", async () => {
  const svc = makeSvc();
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  const r = await svc.review(learner, id, { submittedAnswer: "আমি ঠিক করেছি" });
  assert.equal(r.isCorrect, false);
  assert.equal(r.status, "needs_practice");
});

test("guardian without verified link is blocked; unbound port is 503", async () => {
  const svc = makeSvc();
  assert.equal(await code(() => svc.getSummary(guardian, { learnerId: "learner-2" })),
    "FORBIDDEN");
  const unbound = makeSvc([attempt()], { guardianLinks: null });
  assert.equal(await code(() => unbound.getSummary(guardian, { learnerId: "learner-1" })),
    "GUARDIAN_LINK_UNAVAILABLE");
  // Guardian cannot open the notebook itself at all.
  assert.equal(await code(() => svc.getMyNotebook(guardian)), "FORBIDDEN");
});

test("guardian summary carries no answers or entry ids", async () => {
  const svc = makeSvc();
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  const s = await svc.getSummary(guardian, { learnerId: "learner-1" });
  const json = JSON.stringify(s);
  assert.ok(!json.includes("1/2") && !json.includes("1/4") && !json.includes(id));
});

test("teacher outside scope / unbound port blocked; small class suppressed", async () => {
  const svc = makeSvc();
  const s = await svc.getSummary(teacher, { courseId: "course-1" });
  assert.equal(s.suppressed, true);
  assert.equal(s.totalEntries, null);
  assert.ok(!JSON.stringify(s).includes("learner-1"));
  const unbound = makeSvc([attempt()], { teacherScope: null });
  assert.equal(await code(() => unbound.getSummary(teacher, { courseId: "course-1" })),
    "TEACHER_SCOPE_UNAVAILABLE");
  assert.equal(await code(() => svc.getMyNotebook(teacher)), "FORBIDDEN");
});

test("admin and ops get no notebook or summary access", async () => {
  const svc = makeSvc();
  assert.equal(await code(() => svc.getMyNotebook(admin)), "FORBIDDEN");
  assert.equal(await code(() => svc.getSummary(admin, { learnerId: "learner-1" })),
    "FORBIDDEN");
  assert.equal(await code(() => svc.getMyNotebook(ops)), "FORBIDDEN");
  assert.equal(await code(() => svc.getSummary(ops, {})), "FORBIDDEN");
});

test("unauthenticated and malformed actors are rejected", async () => {
  const svc = makeSvc();
  assert.equal(await code(() => svc.getMyNotebook(null)), "UNAUTHENTICATED");
  assert.equal(await code(() => svc.getMyNotebook({ tenantId: "t1" })), "VALIDATION");
  const handle = createMistakeNotebookRoutes(svc);
  const r = await handle({ method: "GET", path: "/api/learning/mistakes/me", actor: null });
  assert.equal(r.status, 401);
  assert.ok(!JSON.stringify(r.body).includes("learner-1"));
});

test("source rows for another learner never enter this notebook", async () => {
  const svc = new MistakeNotebookService({
    attempts: { listRecordedAttempts: async () =>
      [attempt(), attempt({ attemptId: "att-2", learnerId: "learner-2",
        questionId: "q-2", correctAnswer: "secret-2" })] },
    now: () => T0,
  });
  const nb = await svc.getMyNotebook(learner);
  assert.equal(nb.entries.length, 1);
  assert.equal(nb.skippedSourceRows, 1);
  assert.ok(!JSON.stringify(nb).includes("secret-2"));
});

test("failing source port is honest 503, not stale or empty success", async () => {
  const svc = new MistakeNotebookService({
    attempts: { listRecordedAttempts: async () => { throw new Error("down"); } },
  });
  assert.equal(await code(() => svc.getMyNotebook(learner)), "SOURCE_UNAVAILABLE");
  const handle = createMistakeNotebookRoutes(svc);
  const r = await handle({ method: "GET", path: "/api/learning/mistakes/me", actor: learner });
  assert.equal(r.status, 503);
});

test("no delete/edit route exists to dress up progress", async () => {
  const svc = makeSvc();
  const handle = createMistakeNotebookRoutes(svc);
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  for (const [method, path] of [
    ["DELETE", `/api/learning/mistakes/${id}`],
    ["PATCH", `/api/learning/mistakes/${id}`],
    ["PUT", "/api/learning/mistakes/me"],
    ["POST", "/api/learning/mistakes"],
  ]) {
    const r = await handle({ method, path, actor: learner, body: { status: "learned" } });
    assert.ok(r.status === 404 || r.status === 405, `${method} ${path} -> ${r.status}`);
  }
  assert.equal((await svc.getMyNotebook(learner)).entries[0].status, "needs_practice");
});

test("review submissions are stored as hashes, not raw answers", async () => {
  const svc = makeSvc();
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  await svc.review(learner, id, { submittedAnswer: "my-private-guess" });
  assert.ok(!JSON.stringify(svc.state.reviews).includes("my-private-guess"));
  assert.ok(!JSON.stringify(svc.state.audit).includes("my-private-guess"));
});

test("rapid-fire correct reviews cannot inflate learned in one day", async () => {
  const svc = makeSvc();
  const id = (await svc.getMyNotebook(learner)).entries[0].id;
  for (let i = 0; i < 5; i++)
    await svc.review(learner, id, { submittedAnswer: "1/2" });
  const e = (await svc.getMyNotebook(learner)).entries[0];
  assert.equal(e.status, "reviewing");
  assert.equal(e.correctStreak, 1);
});

test("rate limit blocks flooding", async () => {
  const svc = makeSvc();
  let limited = null;
  for (let i = 0; i < 300 && !limited; i++) {
    limited = await code(() => svc.getMyNotebook(learner));
  }
  assert.equal(limited, "RATE_LIMITED");
});

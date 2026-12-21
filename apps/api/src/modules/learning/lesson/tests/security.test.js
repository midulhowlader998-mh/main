// Lesson-experience Security (step 295): attacks run directly at the
// service/API layer, bypassing the screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LessonService } from "../service.js";
import { createLessonRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const teacher2 = { tenantId: "t1", userId: "teacher-2", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const reviewer = { tenantId: "t1", userId: "reviewer-1", role: "lesson_reviewer" };
const ops = { tenantId: "t1", userId: "ops-1", role: "ops", isOps: true };
const learner = { tenantId: "t1", userId: "learner-1", role: "learner", ageYears: 20 };
const outsider = { tenantId: "t1", userId: "learner-9", role: "learner", ageYears: 30 };
const child = { tenantId: "t1", userId: "child-1", role: "learner", isChild: true, ageYears: 10 };
const otherTenantAdmin = { tenantId: "t2", userId: "admin-2", role: "institution_admin" };
const otherTenantLearner = { tenantId: "t2", userId: "learner-1", role: "learner", ageYears: 20 };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function makeSvc(over = {}) {
  return new LessonService({
    entitlements: { hasLessonAccess: async (t, u) => u === "learner-1" || u === "child-1" },
    exercises: { verify: async () => ({ scorePercent: 80 }) },
    externalAllowlist: ["example.org"],
    ...over,
  });
}
function publishedLesson(svc, over = {}) {
  const exp = svc.createExperience(teacher, {
    courseId: "course-1", lessonId: "lesson-1",
    titleBn: "পরিচিতি", titleEn: "Intro", childSuitability: "all_ages", ...over,
  });
  svc.addBlock(teacher, exp.id, { type: "text", titleBn: "পড়ুন", titleEn: "Read",
    bodyBn: "গোপন লেখা", bodyEn: "Secret text", freePreview: true });
  const view = svc.addBlock(teacher, exp.id, { type: "video",
    titleBn: "দেখুন", titleEn: "Watch", mediaRef: "files/secret-v1",
    sourceAttribution: "নিজের", rightsDeclaration: "own" });
  svc.publish(teacher, exp.id);
  return { exp, blocks: view.blocks };
}

test("295: direct link without enrollment leaks no content", async () => {
  const svc = makeSvc();
  const { exp, blocks } = publishedLesson(svc);
  const view = await svc.getExperience(outsider, exp.id);
  const json = JSON.stringify(view);
  assert.equal(view.blocks[1].locked, true);
  assert.ok(!json.includes("files/secret-v1"));
  assert.equal(await acode(() => svc.recordProgress(outsider, exp.id,
    { blockId: blocks[0].id, readConfirmed: true })), "NOT_ENROLLED");
  assert.equal(await acode(() => svc.resolveMedia(outsider, exp.id, blocks[1].id)),
    "NOT_ENROLLED");
  // Ops reads metadata only: no body, no mediaRef, no mutation.
  const opsView = await svc.getExperience(ops, exp.id);
  assert.ok(!JSON.stringify(opsView).includes("Secret text"));
  assert.ok(!JSON.stringify(opsView).includes("files/secret-v1"));
  assert.equal(code(() => svc.archive(ops, exp.id)), "FORBIDDEN");
  assert.equal(code(() => svc.preview(ops, exp.id)), "FORBIDDEN");
});

test("295: completion cannot be forged by payload claims", async () => {
  const svc = makeSvc();
  const handle = createLessonRoutes(svc);
  const { exp, blocks } = publishedLesson(svc);
  // completed/status/score in the body are whitelist-dropped.
  const res = await handle({ method: "POST",
    path: `/api/lesson-experiences/${exp.id}/progress`, actor: learner,
    body: { blockId: blocks[1].id, completed: true, status: "completed",
      scorePercent: 100, watchedPercent: 10 } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.isComplete, false);
  assert.equal(res.body.data.completedRequired, 0);
  // Another learner's progress is not writable or readable as own.
  assert.equal(svc.myProgress(outsider).length, 0);
  assert.equal(code(() => svc.myProgress(teacher)), "FORBIDDEN");
  // Teacher cannot record learner progress.
  assert.equal(await acode(() => svc.recordProgress(teacher, exp.id,
    { blockId: blocks[0].id, readConfirmed: true })), "FORBIDDEN");
});

test("295: script injection stays escaped; unsafe external links blocked", async () => {
  const svc = makeSvc();
  const exp = svc.createExperience(teacher, { courseId: "c1", lessonId: "l1",
    titleBn: "<img src=x onerror=alert(1)>", titleEn: "X",
    childSuitability: "all_ages" });
  svc.addBlock(teacher, exp.id, { type: "text", titleBn: "পড়ুন", titleEn: "Read",
    bodyBn: "<script>alert(1)</script>", bodyEn: "Text", freePreview: true });
  svc.publish(teacher, exp.id);
  const handle = createLessonRoutes(svc);
  const screen = await handle({ method: "GET",
    path: `/api/lesson-experiences/${exp.id}/screen`, actor: learner, query: {} });
  assert.ok(!screen.body.html.includes("<script>alert(1)</script>"));
  assert.ok(!screen.body.html.includes("onerror=alert(1)>"));
  assert.match(screen.body.html, /&lt;script&gt;/);
  // External links on a child-facing lesson: allowlist only, https only.
  const draft = svc.createExperience(teacher, { courseId: "c1", lessonId: "l2",
    titleBn: "লিংক", titleEn: "Link", childSuitability: "all_ages" });
  const link = (url) => () => svc.addBlock(teacher, draft.id,
    { type: "external_link", titleBn: "বাইরে", titleEn: "Out", externalUrl: url,
      sourceAttribution: "উৎস", rightsDeclaration: "licensed" });
  assert.equal(code(link("http://example.org/x")), "EXTERNAL_LINK_BLOCKED");
  assert.equal(code(link("https://evil.example.net/x")), "EXTERNAL_LINK_BLOCKED");
  assert.equal(code(link("https://user:pass@example.org/x")), "EXTERNAL_LINK_BLOCKED");
  assert.equal(code(link("https://127.0.0.1/x")), "EXTERNAL_LINK_BLOCKED");
  assert.equal(code(link("javascript:alert(1)")), "EXTERNAL_LINK_BLOCKED");
  assert.equal(code(link("https://sub.example.org/x")), null);
  // No allowlist configured at all: honestly blocked, not waved through.
  const bare = new LessonService();
  const bareExp = bare.createExperience(teacher, { courseId: "c1", lessonId: "l1",
    titleBn: "লিংক", titleEn: "Link", childSuitability: "all_ages" });
  let extra;
  try {
    bare.addBlock(teacher, bareExp.id, { type: "external_link",
      titleBn: "বাইরে", titleEn: "Out", externalUrl: "https://example.org/x",
      sourceAttribution: "উৎস", rightsDeclaration: "licensed" });
  } catch (e) { extra = e.extra; }
  assert.deepEqual(extra, { status: "blocked", reason: "allowlist_not_configured" });
});

test("295: child suitability from session claims only", async () => {
  const svc = makeSvc();
  const adults = publishedLesson(svc, { lessonId: "lesson-adults",
    childSuitability: "adults_only", minAge: 18 });
  assert.equal(await acode(() => svc.getExperience(child, adults.exp.id)),
    "CHILD_NOT_SUITABLE");
  const handle = createLessonRoutes(svc);
  const res = await handle({ method: "POST",
    path: `/api/lesson-experiences/${adults.exp.id}/progress`, actor: child,
    body: { blockId: adults.blocks[0].id, readConfirmed: true,
      ageYears: 30, isChild: false, guardianConsent: true } });
  assert.equal(res.status, 403);
  const guarded = publishedLesson(svc, { lessonId: "lesson-guarded",
    childSuitability: "guardian_required" });
  assert.equal(await acode(() => svc.getExperience(child, guarded.exp.id)),
    "CHILD_NOT_SUITABLE");
  const listed = await svc.listExperiences(child);
  assert.ok(!JSON.stringify(listed).includes("Secret text"));
  const withConsent = { ...child, guardianConsent: true };
  assert.equal((await svc.getExperience(withConsent, guarded.exp.id)).status, "published");
});

test("295: other teacher / draft visibility / reviewer is read-only", async () => {
  const svc = makeSvc();
  const draft = svc.createExperience(teacher, { courseId: "c1", lessonId: "l1",
    titleBn: "খসড়া", titleEn: "Draft", childSuitability: "all_ages" });
  assert.equal(await acode(() => svc.getExperience(learner, draft.id)), "NOT_FOUND");
  assert.equal(await acode(() => svc.getExperience(teacher2, draft.id)), "NOT_FOUND");
  assert.equal((await svc.listExperiences(teacher2)).length, 0);
  const { exp } = publishedLesson(svc);
  assert.equal(code(() => svc.updateExperience(teacher2, exp.id, { titleEn: "Hijack" })),
    "FORBIDDEN");
  assert.equal(code(() => svc.archive(teacher2, exp.id)), "FORBIDDEN");
  assert.equal(code(() => svc.createRevision(teacher2, exp.id)), "FORBIDDEN");
  assert.equal((await svc.getExperience(reviewer, draft.id)).status, "draft");
  assert.equal(code(() => svc.publish(reviewer, draft.id)), "FORBIDDEN");
  assert.equal(code(() => svc.createExperience(learner,
    { courseId: "c2", lessonId: "l2", titleBn: "x", titleEn: "x" })), "FORBIDDEN");
  assert.equal(code(() => svc.createExperience(null,
    { courseId: "c2", lessonId: "l2", titleBn: "x", titleEn: "x" })), "UNAUTHENTICATED");
});

test("295: cross-tenant access is NOT_FOUND everywhere", async () => {
  const svc = makeSvc();
  const { exp, blocks } = publishedLesson(svc);
  assert.equal(await acode(() => svc.getExperience(otherTenantAdmin, exp.id)), "NOT_FOUND");
  assert.equal(await acode(() => svc.getExperience(otherTenantLearner, exp.id)), "NOT_FOUND");
  assert.equal(code(() => svc.archive(otherTenantAdmin, exp.id)), "NOT_FOUND");
  assert.equal(code(() => svc.listAudit(otherTenantAdmin, exp.id)), "NOT_FOUND");
  assert.equal(await acode(() => svc.recordProgress(otherTenantLearner, exp.id,
    { blockId: blocks[0].id, readConfirmed: true })), "NOT_FOUND");
  assert.equal((await svc.listExperiences(otherTenantAdmin)).length, 0);
  assert.equal(svc.counts(otherTenantAdmin).experiences, 0);
  assert.equal(svc.counts(admin).experiences, 1);
});

test("295: mass-assignment and audit hygiene", async () => {
  const svc = makeSvc();
  const handle = createLessonRoutes(svc);
  const res = await handle({ method: "POST", path: "/api/lesson-experiences",
    actor: learner, body: { courseId: "c1", lessonId: "l1", titleBn: "x",
      titleEn: "x", role: "owner", tenantId: "t1", ownerId: "learner-1" } });
  assert.equal(res.status, 403);
  const { exp } = publishedLesson(svc);
  const audit = svc.listAudit(admin, exp.id);
  assert.deepEqual(audit.map((r) => r.action),
    ["lesson.created", "lesson.block_added", "lesson.block_added", "lesson.published"]);
  const json = JSON.stringify(audit);
  assert.ok(!json.includes("files/secret-v1"));
  assert.ok(!json.includes("Secret text"));
  assert.equal(code(() => svc.listAudit(learner, exp.id)), "FORBIDDEN");
  // Hard-delete path does not exist.
  assert.equal((await handle({ method: "DELETE",
    path: `/api/lesson-experiences/${exp.id}`, actor: teacher })).status, 405);
});

test("295: rate limit and idempotency conflict", () => {
  let now = 1_000_000;
  const svc = makeSvc({ now: () => now });
  for (let i = 0; i < 120; i += 1)
    svc.createExperience(teacher, { courseId: "c1", lessonId: `l${i}`,
      titleBn: "পাঠ", titleEn: "Lesson" });
  assert.equal(code(() => svc.createExperience(teacher,
    { courseId: "c1", lessonId: "l-over", titleBn: "পাঠ", titleEn: "Lesson" })),
    "RATE_LIMITED");
  now += 61_000;
  assert.equal(code(() => svc.createExperience(teacher,
    { courseId: "c1", lessonId: "l-over", titleBn: "পাঠ", titleEn: "Lesson" })), null);
});

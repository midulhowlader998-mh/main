// Lesson-experience QA (steps 291-294): main flow, screen/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LessonService } from "../service.js";
import { createLessonRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const teacher2 = { tenantId: "t1", userId: "teacher-2", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const reviewer = { tenantId: "t1", userId: "reviewer-1", role: "lesson_reviewer" };
const learner = { tenantId: "t1", userId: "learner-1", role: "learner", ageYears: 20 };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner", ageYears: 22 };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function makeSvc(over = {}) {
  const enrolled = new Set(["learner-1"]);
  return new LessonService({
    entitlements: { hasLessonAccess: async (t, u) => enrolled.has(u) },
    exercises: { verify: async ({ attemptRef }) =>
      attemptRef === "attempt-good" ? { scorePercent: 80 } : { scorePercent: 40 } },
    externalAllowlist: ["example.org"],
    ...over,
  });
}
function draftLesson(svc, over = {}) {
  return svc.createExperience(teacher, {
    courseId: "course-1", lessonId: "lesson-1",
    titleBn: "পরিচিতি", titleEn: "Intro",
    childSuitability: "all_ages", ...over,
  });
}
function addBlocks(svc, expId, actor = teacher) {
  svc.addBlock(actor, expId, { type: "text", titleBn: "পড়ুন", titleEn: "Read",
    bodyBn: "বাংলা লেখা", bodyEn: "English text", freePreview: true });
  svc.addBlock(actor, expId, { type: "video", titleBn: "দেখুন", titleEn: "Watch",
    mediaRef: "files/v1", sourceAttribution: "নিজের রেকর্ডিং",
    rightsDeclaration: "own" });
  const view = svc.addBlock(actor, expId, { type: "exercise",
    titleBn: "অনুশীলন", titleEn: "Practice", exerciseRef: "ex-1",
    sourceAttribution: "নিজের প্রশ্ন", rightsDeclaration: "own" });
  return view.blocks;
}
function publishedLesson(svc, over = {}) {
  const exp = draftLesson(svc, over);
  const blocks = addBlocks(svc, exp.id);
  svc.publish(teacher, exp.id);
  return { exp, blocks };
}

test("292: draft -> blocks -> publish -> evidence -> complete, counted", async () => {
  const svc = makeSvc();
  const { exp, blocks } = publishedLesson(svc);
  // Before enrollment (learner-2): only the free-preview block opens.
  const before = await svc.getExperience(learner2, exp.id);
  assert.equal(before.blocks[0].bodyEn, "English text");
  assert.equal(before.blocks[1].locked, true);
  assert.equal(before.blocks[1].mediaRef, null);
  assert.equal(before.blocks[2].exerciseRef, null);
  assert.equal(await acode(() => svc.recordProgress(learner2, exp.id,
    { blockId: blocks[0].id, readConfirmed: true })), "NOT_ENROLLED");

  const after = await svc.getExperience(learner, exp.id);
  assert.equal(after.blocks[1].mediaRef, "files/v1");
  let p = await svc.recordProgress(learner, exp.id,
    { blockId: blocks[0].id, readConfirmed: true });
  assert.equal(p.completedRequired, 1);
  assert.equal(p.isComplete, false);
  // Watching below the 90% threshold does not satisfy the video block.
  p = await svc.recordProgress(learner, exp.id,
    { blockId: blocks[1].id, watchedPercent: 50 });
  assert.equal(p.completedRequired, 1);
  p = await svc.recordProgress(learner, exp.id,
    { blockId: blocks[1].id, watchedPercent: 95 });
  assert.equal(p.completedRequired, 2);
  // A failing verified exercise score does not complete the lesson.
  p = await svc.recordProgress(learner, exp.id,
    { blockId: blocks[2].id, attemptRef: "attempt-bad" });
  assert.equal(p.isComplete, false);
  p = await svc.recordProgress(learner, exp.id,
    { blockId: blocks[2].id, attemptRef: "attempt-good" });
  assert.equal(p.completedRequired, 3);
  assert.equal(p.progressPercent, 100);
  assert.equal(p.isComplete, true);
  // Duplicate completion does not double-count.
  const again = await svc.recordProgress(learner, exp.id,
    { blockId: blocks[0].id, readConfirmed: true });
  assert.equal(again.duplicate, true);
  assert.equal(again.completedRequired, 3);
  assert.deepEqual(svc.counts(admin), {
    experiences: 1, draft: 0, published: 1, archived: 0,
    blocks: 3, prerequisites: 0, progressRecords: 1, versions: 1,
  });
  assert.equal(svc.listVersions(learner, exp.id)[0].blockCount, 3);
  assert.equal(svc.myProgress(learner)[0].isComplete, true);
});

test("292: no ports means blocked, never fake success", async () => {
  const svc = new LessonService(); // no entitlement/exercise/media ports
  const { exp, blocks } = publishedLesson(svc);
  assert.equal(await acode(() => svc.recordProgress(learner, exp.id,
    { blockId: blocks[0].id, readConfirmed: true })), "NOT_ENROLLED");
  assert.equal(await acode(() => svc.resolveMedia(teacher, exp.id, blocks[1].id)),
    "MEDIA_NOT_CONFIGURED");

  const svc2 = makeSvc({ exercises: null, media: null });
  const l2 = publishedLesson(svc2);
  assert.equal(await acode(() => svc2.recordProgress(learner, l2.exp.id,
    { blockId: l2.blocks[2].id, attemptRef: "attempt-good", scorePercent: 100 })),
    "EXERCISE_NOT_CONFIGURED");
  assert.equal((await svc2.getExperience(learner, l2.exp.id)).progress.isComplete, false);
  // Media port refusing/failing is unavailable, not an invented URL.
  const svc3 = makeSvc({ media: { resolve: async () => null } });
  const l3 = publishedLesson(svc3);
  assert.equal(await acode(() => svc3.resolveMedia(learner, l3.exp.id, l3.blocks[1].id)),
    "MEDIA_UNAVAILABLE");
  const svc4 = makeSvc({ media: { resolve: async () => ({ url: "https://cdn.example.org/v1" }) } });
  const l4 = publishedLesson(svc4);
  assert.equal((await svc4.resolveMedia(learner, l4.exp.id, l4.blocks[1].id)).status, "ready");
  assert.equal(await acode(() => svc4.resolveMedia(learner2, l4.exp.id, l4.blocks[1].id)),
    "NOT_ENROLLED");
});

test("293: API + bn/en screens, payload claims dropped", async () => {
  const svc = makeSvc();
  const handle = createLessonRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/lesson-experiences",
    actor: teacher, body: { courseId: "course-1", lessonId: "lesson-1",
      titleBn: "<script>পরিচিতি</script>", titleEn: "Intro",
      childSuitability: "all_ages",
      status: "published", tenantId: "evil", role: "owner", completed: true } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft");
  const id = created.body.data.id;
  const block = await handle({ method: "POST",
    path: `/api/lesson-experiences/${id}/blocks`, actor: teacher,
    body: { type: "text", titleBn: "পড়ুন", titleEn: "Read",
      bodyBn: "লেখা", bodyEn: "Text", freePreview: true } });
  assert.equal(block.status, 201);
  assert.equal((await handle({ method: "POST",
    path: `/api/lesson-experiences/${id}/publish`, actor: teacher, body: {} })).status, 200);
  const bn = await handle({ method: "GET",
    path: `/api/lesson-experiences/${id}/screen`, actor: learner, query: {} });
  assert.match(bn.body.html, /প্রকাশিত/);
  assert.match(bn.body.html, /44px/);
  assert.match(bn.body.html, /&lt;script&gt;/);
  assert.doesNotMatch(bn.body.html, /<script>পরিচিতি/);
  const en = await handle({ method: "GET",
    path: `/api/lesson-experiences/${id}/screen`, actor: learner,
    query: { locale: "en" } });
  assert.match(en.body.html, /Published/);
  assert.equal((await handle({ method: "GET",
    path: "/api/lesson-experiences/nope", actor: learner })).status, 404);
  assert.equal((await handle({ method: "DELETE",
    path: `/api/lesson-experiences/${id}`, actor: teacher })).status, 405);
  // Preview is marked and records no progress.
  const preview = await handle({ method: "GET",
    path: `/api/lesson-experiences/${id}/preview`, actor: reviewer });
  assert.equal(preview.body.data.preview, true);
  assert.equal(svc.counts(admin).progressRecords, 0);
});

test("294: empty/incomplete publish is gated with counted gaps", () => {
  const svc = makeSvc();
  const exp = svc.createExperience(teacher, { courseId: "c1", lessonId: "l1",
    titleBn: "খালি", titleEn: "Empty" });
  let gaps;
  try { svc.publish(teacher, exp.id); } catch (e) { gaps = e.extra.gaps; }
  assert.deepEqual(gaps.sort(), ["blocks", "childSuitability"]);
  svc.updateExperience(teacher, exp.id, { childSuitability: "all_ages" });
  svc.addBlock(teacher, exp.id, { type: "video", titleBn: "ভিডিও", titleEn: "Video" });
  gaps = undefined;
  try { svc.publish(teacher, exp.id); } catch (e) { gaps = e.extra.gaps; }
  assert.equal(gaps.length, 3); // media + rights + source
  assert.equal(code(() => svc.publish(teacher, exp.id)), "PUBLISH_GATE_FAILED");
});

test("294: prerequisites gate opening/completion; cycles rejected", async () => {
  const svc = makeSvc();
  const first = publishedLesson(svc);
  const second = svc.createExperience(teacher, { courseId: "course-1",
    lessonId: "lesson-2", titleBn: "দ্বিতীয়", titleEn: "Second",
    childSuitability: "all_ages" });
  const blocks2 = addBlocks(svc, second.id);
  svc.setPrerequisites(teacher, second.id, { prerequisiteLessonIds: ["lesson-1"] });
  svc.publish(teacher, second.id);
  const locked = await svc.getExperience(learner, second.id);
  assert.equal(locked.prerequisitesMet, false);
  assert.equal(locked.blocks[0].locked, true); // even free-preview stays shut
  assert.equal(await acode(() => svc.recordProgress(learner, second.id,
    { blockId: blocks2[0].id, readConfirmed: true })), "PREREQUISITE_NOT_MET");
  // Complete lesson 1, then lesson 2 opens.
  await svc.recordProgress(learner, first.exp.id,
    { blockId: first.blocks[0].id, readConfirmed: true });
  await svc.recordProgress(learner, first.exp.id,
    { blockId: first.blocks[1].id, watchedPercent: 100 });
  await svc.recordProgress(learner, first.exp.id,
    { blockId: first.blocks[2].id, attemptRef: "attempt-good" });
  assert.equal((await svc.getExperience(learner, second.id)).prerequisitesMet, true);
  // A dependent lesson blocks archiving its prerequisite.
  assert.equal(code(() => svc.archive(teacher, first.exp.id)), "DEPENDENT_LESSONS");
  // Cycle: lesson-3 -> lesson-2, then lesson-2 revision -> lesson-3.
  const third = svc.createExperience(teacher, { courseId: "course-1",
    lessonId: "lesson-3", titleBn: "তৃতীয়", titleEn: "Third",
    childSuitability: "all_ages" });
  svc.setPrerequisites(teacher, third.id, { prerequisiteLessonIds: ["lesson-2"] });
  const revision = svc.createRevision(teacher, second.id);
  assert.equal(code(() => svc.setPrerequisites(teacher, revision.id,
    { prerequisiteLessonIds: ["lesson-3"] })), "PREREQUISITE_CYCLE");
  assert.equal(code(() => svc.setPrerequisites(teacher, third.id,
    { prerequisiteLessonIds: ["lesson-3"] })), "PREREQUISITE_CYCLE");
});

test("294: reorder keeps evidence; middle block removal renumbers", async () => {
  const svc = makeSvc();
  const exp = draftLesson(svc);
  const blocks = addBlocks(svc, exp.id);
  const reordered = svc.reorderBlocks(teacher, exp.id,
    { orderedBlockIds: [blocks[2].id, blocks[0].id, blocks[1].id] });
  assert.deepEqual(reordered.blocks.map((b) => b.position), [1, 2, 3]);
  assert.equal(reordered.blocks[0].id, blocks[2].id);
  assert.equal(code(() => svc.reorderBlocks(teacher, exp.id,
    { orderedBlockIds: [blocks[0].id, blocks[1].id] })), "VALIDATION");
  assert.equal(code(() => svc.reorderBlocks(teacher, exp.id,
    { orderedBlockIds: [blocks[0].id, blocks[0].id, blocks[1].id] })), "VALIDATION");
  const afterRemove = svc.removeBlock(teacher, exp.id, blocks[0].id);
  assert.deepEqual(afterRemove.blocks.map((b) => b.position), [1, 2]);
  svc.publish(teacher, exp.id);
  const p = await svc.recordProgress(learner, exp.id,
    { blockId: blocks[1].id, watchedPercent: 100 });
  assert.equal(p.completedRequired, 1);
  assert.equal(p.totalRequired, 2);
});

test("294: published is frozen; revision keeps evidence, new required block reopens", async () => {
  const svc = makeSvc();
  const { exp, blocks } = publishedLesson(svc);
  assert.equal(code(() => svc.addBlock(teacher, exp.id,
    { type: "text", titleBn: "x", titleEn: "x", bodyBn: "x", bodyEn: "x" })),
    "LESSON_LOCKED");
  await svc.recordProgress(learner, exp.id,
    { blockId: blocks[0].id, readConfirmed: true });
  await svc.recordProgress(learner, exp.id,
    { blockId: blocks[1].id, watchedPercent: 100 });
  await svc.recordProgress(learner, exp.id,
    { blockId: blocks[2].id, attemptRef: "attempt-good" });
  assert.equal(svc.myProgress(learner)[0].isComplete, true);
  const revision = svc.createRevision(teacher, exp.id);
  assert.equal(revision.revisionNo, 2);
  assert.equal(code(() => svc.createRevision(teacher, exp.id)), "DUPLICATE_LESSON");
  // Learners still see the published revision while the draft exists.
  assert.equal((await svc.getExperience(learner, exp.id)).status, "published");
  svc.addBlock(teacher, revision.id, { type: "text", titleBn: "নতুন",
    titleEn: "New", bodyBn: "নতুন লেখা", bodyEn: "New text" });
  svc.publish(teacher, revision.id);
  assert.equal((await svc.getExperience(teacher, exp.id)).status, "superseded");
  const mine = svc.myProgress(learner)[0];
  assert.equal(mine.completedRequired, 3); // old evidence carried over
  assert.equal(mine.totalRequired, 4);
  assert.equal(mine.isComplete, false); // honestly reopened
  assert.equal(svc.listVersions(learner, revision.id).length, 2);
});

test("294: required_percent rule, duplicate lesson, version conflict, audit rollback", async () => {
  const svc = makeSvc();
  const exp = draftLesson(svc, { completionType: "required_percent",
    completionPercent: 50 });
  const blocks = addBlocks(svc, exp.id);
  assert.equal(code(() => draftLesson(svc)), "DUPLICATE_LESSON");
  svc.publish(teacher, exp.id);
  await svc.recordProgress(learner, exp.id,
    { blockId: blocks[0].id, readConfirmed: true });
  const p = await svc.recordProgress(learner, exp.id,
    { blockId: blocks[1].id, watchedPercent: 100 });
  assert.equal(p.isComplete, true); // 2/3 = 67% >= 50%
  const draft = svc.createExperience(teacher, { courseId: "c9", lessonId: "l9",
    titleBn: "খসড়া", titleEn: "Draft", childSuitability: "all_ages" });
  assert.equal(code(() => svc.updateExperience(teacher, draft.id,
    { titleEn: "Changed", expectedVersion: 99 })), "VERSION_CONFLICT");
  const failing = new LessonService({ auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => failing.createExperience(teacher,
    { courseId: "c1", lessonId: "l1", titleBn: "x", titleEn: "x" })),
    "AUDIT_UNAVAILABLE");
  assert.equal(failing.counts(admin).experiences, 0);
  // Idempotent create: same key+payload, conflict on different payload.
  const one = svc.createExperience(teacher, { courseId: "c8", lessonId: "l8",
    titleBn: "এক", titleEn: "One", idempotencyKey: "k1" });
  const two = svc.createExperience(teacher, { courseId: "c8", lessonId: "l8",
    titleBn: "এক", titleEn: "One", idempotencyKey: "k1" });
  assert.equal(two.duplicate, true);
  assert.equal(two.id, one.id);
  assert.equal(code(() => svc.createExperience(teacher, { courseId: "c7",
    lessonId: "l7", titleBn: "দুই", titleEn: "Two", idempotencyKey: "k1" })),
    "IDEMPOTENCY_CONFLICT");
  assert.equal(teacher2.role, "teacher"); // fixture sanity
});

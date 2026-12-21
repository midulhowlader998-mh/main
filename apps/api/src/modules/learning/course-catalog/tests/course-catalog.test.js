// Course catalog QA (steps 286-289): main flow, screen/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CourseCatalogService } from "../service.js";
import { createCourseCatalogRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const teacher2 = { tenantId: "t1", userId: "teacher-2", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const reviewer = { tenantId: "t1", userId: "reviewer-1", role: "course_reviewer" };
const learner = { tenantId: "t1", userId: "learner-1", role: "learner", ageYears: 20 };
const learner2 = { tenantId: "t1", userId: "learner-2", role: "learner", ageYears: 22 };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function draftCourse(svc, over = {}) {
  return svc.createCourse(teacher, {
    slug: "spoken-english", titleBn: "কথ্য ইংরেজি", titleEn: "Spoken English",
    descriptionBn: "প্রতিদিনের ইংরেজি", descriptionEn: "Everyday English",
    subject: "English", level: "beginner", institutionType: "coaching",
    coverRef: "files/cover-1", childSuitability: "all_ages", priceMinor: 0, ...over,
  });
}
function addStructure(svc, courseId, actor = teacher) {
  const m1 = svc.addModule(actor, courseId, { titleBn: "ভিত্তি", titleEn: "Basics" });
  const l1 = svc.addLesson(actor, courseId, m1.id, {
    titleBn: "পরিচিতি", titleEn: "Intro", freePreview: true, contentRef: "files/lesson-1" });
  const l2 = svc.addLesson(actor, courseId, m1.id, {
    titleBn: "অভিবাদন", titleEn: "Greetings", contentRef: "files/lesson-2" });
  const m2 = svc.addModule(actor, courseId, { titleBn: "অনুশীলন", titleEn: "Practice" });
  const l3 = svc.addLesson(actor, courseId, m2.id, {
    titleBn: "কথোপকথন", titleEn: "Conversation", contentRef: "files/lesson-3" });
  return { m1, m2, l1, l2, l3 };
}
function publishedCourse(svc, over = {}) {
  const course = draftCourse(svc, over);
  const structure = addStructure(svc, course.id);
  svc.submitForReview(teacher, course.id);
  svc.reviewCourse(reviewer, course.id, { decision: "approve" });
  return { course: svc.getCourse(teacher, course.id), ...structure };
}

test("287: draft -> modules/lessons -> review -> published -> enroll -> progress, counted", async () => {
  const svc = new CourseCatalogService();
  const { course, l2 } = publishedCourse(svc);
  assert.equal(course.status, "published");
  assert.equal(course.moduleCount, 2);
  assert.equal(course.lessonCount, 3);
  assert.equal(course.learnerCount, 0);
  // Before enrollment: only the free preview content is open.
  const before = svc.getCourse(learner, course.id);
  assert.equal(before.modules[0].lessons[0].contentRef, "files/lesson-1");
  assert.equal(before.modules[0].lessons[1].contentRef, null);
  assert.equal(before.modules[0].lessons[1].locked, true);

  const enrollment = await svc.enroll(learner, course.id, { idempotencyKey: "e1" });
  assert.equal(enrollment.status, "active");
  assert.equal(enrollment.totalLessons, 3);
  const after = svc.getCourse(learner, course.id);
  assert.equal(after.modules[0].lessons[1].contentRef, "files/lesson-2");
  assert.equal(after.learnerCount, 1);

  const progress = svc.markLessonComplete(learner, course.id, l2.id);
  assert.equal(progress.completedLessons, 1);
  assert.equal(progress.progressPercent, 33);
  const again = svc.markLessonComplete(learner, course.id, l2.id);
  assert.equal(again.duplicate, true);
  assert.equal(again.completedLessons, 1);

  assert.deepEqual(svc.counts(admin), {
    courses: 1, published: 1, inReview: 0, modules: 2, lessons: 3,
    enrollments: 1, activeEnrollments: 1, reviews: 1, versions: 1,
  });
  assert.equal(svc.listVersions(learner, course.id)[0].lessonCount, 3);
});

test("287: paid course stays pending_payment without entitlement, activates with it", async () => {
  const entitled = new Set();
  const svc = new CourseCatalogService({
    entitlements: { hasAccess: (t, learnerId) => entitled.has(learnerId) },
  });
  const { course } = publishedCourse(svc, { priceMinor: 50000, currency: "BDT" });
  const pending = await svc.enroll(learner, course.id);
  assert.equal(pending.status, "pending_payment");
  assert.equal(pending.priceMinorSnapshot, 50000);
  assert.equal(svc.getCourse(learner, course.id).modules[0].lessons[1].locked, true);
  assert.equal(code(() => svc.markLessonComplete(learner, course.id, "x")), "NOT_ENROLLED");

  entitled.add("learner-1");
  const active = await svc.enroll(learner, course.id);
  assert.equal(active.status, "active");
  assert.equal(active.id, pending.id);
  // No entitlement port at all: never fake-paid.
  const bare = new CourseCatalogService();
  const { course: paid } = publishedCourse(bare, { priceMinor: 100 });
  assert.equal((await bare.enroll(learner, paid.id)).status, "pending_payment");
});

test("288: API + bn/en screens, fake status/counts dropped, empty honest", async () => {
  const svc = new CourseCatalogService();
  const handle = createCourseCatalogRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/course-catalog/courses", actor: teacher,
    body: { slug: "api-course", titleBn: "এপিআই <b>কোর্স</b>", titleEn: "API Course",
      descriptionBn: "বিবরণ", descriptionEn: "Description", subject: "ICT",
      coverRef: "files/cover-9", childSuitability: "all_ages",
      status: "published", tenantId: "evil", role: "owner", learnerCount: 9999, rating: 5 } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft");
  assert.equal(created.body.data.learnerCount, 0);
  assert.equal(created.body.data.rating, undefined);
  const id = created.body.data.id;
  const mod = await handle({ method: "POST", path: `/api/course-catalog/courses/${id}/modules`,
    actor: teacher, body: { titleBn: "মডিউল", titleEn: "Module" } });
  assert.equal(mod.status, 201);
  await handle({ method: "POST", path: `/api/course-catalog/courses/${id}/modules/${mod.body.data.id}/lessons`,
    actor: teacher, body: { titleBn: "পাঠ", titleEn: "Lesson", contentRef: "files/secret-lesson" } });
  await handle({ method: "POST", path: `/api/course-catalog/courses/${id}/submit`, actor: teacher, body: {} });
  const approved = await handle({ method: "POST", path: `/api/course-catalog/courses/${id}/review`,
    actor: reviewer, body: { decision: "approve" } });
  assert.equal(approved.body.data.status, "published");

  const bn = await handle({ method: "GET", path: `/api/course-catalog/courses/${id}/screen`,
    actor: learner, query: {} });
  assert.match(bn.body.html, /প্রকাশিত/);
  assert.match(bn.body.html, /ভর্তি হলে খুলবে/);
  assert.match(bn.body.html, /44px/);
  assert.match(bn.body.html, /&lt;b&gt;/);
  assert.doesNotMatch(bn.body.html, /secret-lesson/);
  const en = await handle({ method: "GET", path: `/api/course-catalog/courses/${id}/screen`,
    actor: learner, query: { locale: "en" } });
  assert.match(en.body.html, /Published/);
  assert.match(en.body.html, /Enroll to open/);

  const empty = await handle({ method: "GET", path: "/api/course-catalog/courses",
    actor: { tenantId: "t-empty", userId: "l1", role: "learner" }, query: { format: "screen" } });
  assert.match(empty.body.html, /এখনো কোনো কোর্স নেই/);
  assert.equal((await handle({ method: "DELETE", path: `/api/course-catalog/courses/${id}`,
    actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/course-catalog/courses/nope",
    actor: learner })).status, 404);
});

test("289: publish gates — no lessons, no cover, empty module, no suitability", () => {
  const svc = new CourseCatalogService();
  const bare = draftCourse(svc, { slug: "bare", coverRef: null, childSuitability: null });
  let err;
  try { svc.submitForReview(teacher, bare.id); } catch (e) { err = e; }
  assert.equal(err.code, "PUBLISH_GATE_FAILED");
  assert.deepEqual(err.extra.gaps.sort(), ["childSuitability", "coverRef", "modules"]);
  assert.equal(svc.getCourse(teacher, bare.id).status, "draft");

  const svc2 = new CourseCatalogService();
  const course = draftCourse(svc2);
  const m = svc2.addModule(teacher, course.id, { titleBn: "খালি", titleEn: "Empty" });
  svc2.addLesson(teacher, course.id, m.id, { titleBn: "পাঠ", titleEn: "Lesson" }); // no contentRef
  try { svc2.submitForReview(teacher, course.id); } catch (e) { err = e; }
  assert.equal(err.code, "PUBLISH_GATE_FAILED");
  assert.equal(err.extra.gaps.length, 1);
  assert.match(err.extra.gaps[0], /^lessonContent:/);
});

test("289: rejection needs reason, returns to draft, history kept; resubmit works", () => {
  const svc = new CourseCatalogService();
  const course = draftCourse(svc);
  addStructure(svc, course.id);
  svc.submitForReview(teacher, course.id);
  assert.equal(code(() => svc.reviewCourse(reviewer, course.id, { decision: "reject" })),
    "REASON_REQUIRED");
  const rejected = svc.reviewCourse(reviewer, course.id,
    { decision: "reject", reason: "ভুয়া দাবি সরান" });
  assert.equal(rejected.status, "draft");
  svc.updateCourse(teacher, course.id, { descriptionBn: "সংশোধিত বিবরণ" });
  svc.submitForReview(teacher, course.id);
  assert.equal(svc.reviewCourse(admin, course.id, { decision: "approve" }).status, "published");
  const reviews = svc.listReviews(teacher, course.id);
  assert.equal(reviews.length, 2);
  assert.equal(reviews[0].decision, "reject");
  assert.equal(reviews[0].reason, "ভুয়া দাবি সরান");
});

test("289: price change keeps enrolled snapshot/access; new enrollment new price", async () => {
  const svc = new CourseCatalogService({
    entitlements: { hasAccess: () => true },
  });
  const { course } = publishedCourse(svc, { priceMinor: 10000 });
  const first = await svc.enroll(learner, course.id);
  svc.setPrice(teacher, course.id, { priceMinor: 25000 });
  const view = svc.getCourse(learner, course.id);
  assert.equal(view.priceMinor, 25000);
  assert.equal(view.myEnrollment.priceMinorSnapshot, 10000);
  assert.equal(view.modules[0].lessons[1].locked, false);
  const second = await svc.enroll(learner2, course.id);
  assert.equal(second.priceMinorSnapshot, 25000);
  assert.equal(first.status, "active");
  // Float / negative prices never land.
  assert.equal(code(() => svc.setPrice(teacher, course.id, { priceMinor: 10.5 })), "VALIDATION");
  assert.equal(code(() => svc.setPrice(teacher, course.id, { priceMinor: -1 })), "VALIDATION");
});

test("289: published structure locked; edition is a new reviewed draft, old learners intact", async () => {
  const svc = new CourseCatalogService();
  const { course, m1, l2 } = publishedCourse(svc);
  await svc.enroll(learner, course.id);
  assert.equal(code(() => svc.updateCourse(teacher, course.id, { titleEn: "New" })), "COURSE_LOCKED");
  assert.equal(code(() => svc.removeLesson(teacher, course.id, m1.id, l2.id)), "COURSE_LOCKED");
  assert.equal(code(() => svc.addModule(teacher, course.id, { titleBn: "x", titleEn: "x" })),
    "COURSE_LOCKED");

  const edition = svc.createEdition(teacher, course.id, { slug: "spoken-english-v2" });
  assert.equal(edition.status, "draft");
  assert.equal(edition.editionNo, 2);
  assert.equal(edition.supersedesId, course.id);
  assert.equal(edition.lessonCount, 3);
  // Editing the edition does not touch the published course.
  svc.updateCourse(teacher, edition.id, { titleEn: "Spoken English 2" });
  assert.equal(svc.getCourse(learner, course.id).titleEn, "Spoken English");
  assert.equal(svc.getCourse(learner, course.id).myEnrollment.status, "active");
  svc.submitForReview(teacher, edition.id);
  assert.equal(svc.reviewCourse(reviewer, edition.id, { decision: "approve" }).status, "published");
  assert.equal(svc.counts(admin).versions, 2);
});

test("289: enrollment close, archive keeps enrolled access, same title different slug", async () => {
  const svc = new CourseCatalogService();
  const { course } = publishedCourse(svc);
  await svc.enroll(learner, course.id);
  svc.setEnrollmentOpen(teacher, course.id, { open: false });
  assert.equal(await acode(() => svc.enroll(learner2, course.id)), "ENROLLMENT_CLOSED");
  svc.setEnrollmentOpen(teacher, course.id, { open: true });
  svc.archiveCourse(teacher, course.id);
  assert.equal(await acode(() => svc.enroll(learner2, course.id)), "NOT_FOUND");
  const archived = svc.getCourse(learner, course.id);
  assert.equal(archived.status, "archived");
  assert.equal(archived.modules[0].lessons[1].locked, false);
  assert.equal(svc.listCourses(learner2).length, 0);
  assert.equal(svc.myEnrollments(learner).length, 1);

  // Same title, different slug: allowed. Same slug: refused.
  const twin = draftCourse(svc, { slug: "spoken-english-again" });
  assert.equal(twin.titleEn, "Spoken English");
  assert.equal(code(() => draftCourse(svc, { slug: "spoken-english-again" })), "DUPLICATE_SLUG");
});

test("289: ownership transfer, duplicate enroll, drop/re-enroll, version + audit rollback", async () => {
  const svc = new CourseCatalogService();
  const { course } = publishedCourse(svc);
  const first = await svc.enroll(learner, course.id, { idempotencyKey: "k1" });
  const dup = await svc.enroll(learner, course.id, { idempotencyKey: "k1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.id, first.id);
  assert.equal(svc.counts(admin).enrollments, 1);
  svc.dropEnrollment(learner, course.id);
  assert.equal(svc.getCourse(learner, course.id).modules[0].lessons[1].locked, true);
  assert.equal((await svc.enroll(learner, course.id)).status, "active");

  assert.equal(code(() => svc.transferOwnership(admin, course.id, { newOwnerId: "teacher-2" })),
    "REASON_REQUIRED");
  svc.transferOwnership(admin, course.id, { newOwnerId: "teacher-2", reason: "শিক্ষক প্রতিষ্ঠান ছেড়েছেন" });
  assert.equal(code(() => svc.setPrice(teacher, course.id, { priceMinor: 5 })), "FORBIDDEN");
  assert.equal(svc.setPrice(teacher2, course.id, { priceMinor: 5 }).priceMinor, 5);
  assert.equal(code(() => svc.setPrice(teacher2, course.id,
    { priceMinor: 6, expectedVersion: 1 })), "VERSION_CONFLICT");

  const broken = new CourseCatalogService({ auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => draftCourse(broken)), "AUDIT_UNAVAILABLE");
  assert.equal(broken.counts(admin).courses, 0);
});

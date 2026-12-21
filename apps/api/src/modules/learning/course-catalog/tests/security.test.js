// Course catalog Security (step 290): attacks run directly at the
// service/API layer, bypassing any screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CourseCatalogService } from "../service.js";
import { createCourseCatalogRoutes } from "../routes.js";

const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const teacher2 = { tenantId: "t1", userId: "teacher-2", role: "teacher" };
const admin = { tenantId: "t1", userId: "admin-1", role: "institution_admin" };
const reviewer = { tenantId: "t1", userId: "reviewer-1", role: "course_reviewer" };
const learner = { tenantId: "t1", userId: "learner-1", role: "learner", ageYears: 20 };
const child = { tenantId: "t1", userId: "child-1", role: "learner", isChild: true, ageYears: 12 };
const ops = { tenantId: "t1", userId: "ops-1", role: "staff", isOps: true };

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

function makeCourse(svc, over = {}, actor = teacher) {
  const course = svc.createCourse(actor, {
    slug: "course-1", titleBn: "কোর্স", titleEn: "Course",
    descriptionBn: "বিবরণ", descriptionEn: "Description", subject: "Math",
    coverRef: "files/cover-1", childSuitability: "all_ages", priceMinor: 0, ...over,
  });
  const mod = svc.addModule(actor, course.id, { titleBn: "মডিউল", titleEn: "Module" });
  svc.addLesson(actor, course.id, mod.id,
    { titleBn: "পাঠ", titleEn: "Lesson", contentRef: "files/secret-1" });
  return course;
}
function publish(svc, course, actor = teacher) {
  svc.submitForReview(actor, course.id);
  return svc.reviewCourse(reviewer, course.id, { decision: "approve" });
}

test("290: review cannot be bypassed or self-approved, even by an admin owner", () => {
  const svc = new CourseCatalogService();
  const course = makeCourse(svc);
  // Direct publish without review: no such transition.
  assert.equal(code(() => svc.reviewCourse(reviewer, course.id, { decision: "approve" })),
    "INVALID_TRANSITION");
  svc.submitForReview(teacher, course.id);
  // Owner with reviewer/admin hats still cannot approve their own.
  assert.equal(code(() => svc.reviewCourse(
    { ...teacher, role: "course_reviewer" }, course.id, { decision: "approve" })),
    "SELF_REVIEW_FORBIDDEN");
  assert.equal(code(() => svc.reviewCourse(teacher2, course.id, { decision: "approve" })),
    "FORBIDDEN");
  assert.equal(code(() => svc.reviewCourse(learner, course.id, { decision: "approve" })),
    "FORBIDDEN");
  assert.equal(svc.getCourse(teacher, course.id).status, "in_review");
  // Admin-owned course: another reviewer must decide.
  const svc2 = new CourseCatalogService();
  const own = makeCourse(svc2, {}, admin);
  svc2.submitForReview(admin, own.id);
  assert.equal(code(() => svc2.reviewCourse(admin, own.id, { decision: "approve" })),
    "SELF_REVIEW_FORBIDDEN");
  assert.equal(svc2.reviewCourse(reviewer, own.id, { decision: "approve" }).status, "published");
});

test("290: other teacher cannot edit/copy-as-own; draft invisible to learners", async () => {
  const svc = new CourseCatalogService();
  const course = makeCourse(svc);
  assert.equal(code(() => svc.getCourse(learner, course.id)), "NOT_FOUND");
  assert.equal(code(() => svc.getCourse(teacher2, course.id)), "NOT_FOUND");
  assert.equal(code(() => svc.updateCourse(teacher2, course.id, { titleEn: "Mine" })), "NOT_FOUND");
  assert.equal(svc.listCourses(learner).length, 0);
  publish(svc, course);
  // Published: visible, but another teacher still cannot edit/price/archive.
  assert.equal(code(() => svc.setPrice(teacher2, course.id, { priceMinor: 1 })), "FORBIDDEN");
  assert.equal(code(() => svc.archiveCourse(teacher2, course.id)), "FORBIDDEN");
  assert.equal(code(() => svc.createEdition(teacher2, course.id, { slug: "copy" })), "FORBIDDEN");
  assert.equal(svc.getCourse(teacher, course.id).ownerId, "teacher-1");
});

test("290: content without enrollment stays locked; pending/dropped too", async () => {
  const svc = new CourseCatalogService();
  const course = makeCourse(svc, { priceMinor: 9900 });
  publish(svc, course);
  const view = svc.getCourse(learner, course.id);
  assert.equal(view.modules[0].lessons[0].contentRef, null);
  assert.doesNotMatch(JSON.stringify(view), /secret-1/);
  const pending = await svc.enroll(learner, course.id);
  assert.equal(pending.status, "pending_payment");
  assert.doesNotMatch(JSON.stringify(svc.getCourse(learner, course.id)), /secret-1/);
  assert.doesNotMatch(JSON.stringify(svc.listAudit(admin, course.id)), /secret-1/);
  assert.doesNotMatch(JSON.stringify(svc.listCourses(ops)), /secret-1/);
});

test("290: child suitability enforced from session claims, payload cannot bypass", async () => {
  const svc = new CourseCatalogService();
  const adults = makeCourse(svc, { slug: "adults", childSuitability: "adults_only", minAge: 18 });
  publish(svc, adults);
  assert.equal(await acode(() => svc.enroll(child, adults.id)), "CHILD_NOT_SUITABLE");
  const teen = { tenantId: "t1", userId: "teen-1", role: "learner", ageYears: 16 };
  assert.equal(await acode(() => svc.enroll(teen, adults.id)), "CHILD_NOT_SUITABLE");

  const guarded = makeCourse(svc, { slug: "guarded", childSuitability: "guardian_required" });
  publish(svc, guarded);
  assert.equal(await acode(() => svc.enroll(child, guarded.id)), "CHILD_NOT_SUITABLE");
  const consented = { ...child, guardianConsent: true };
  assert.equal((await svc.enroll(consented, guarded.id)).status, "active");

  // Payload claims are dropped by the route whitelist.
  const handle = createCourseCatalogRoutes(svc);
  const res = await handle({ method: "POST", path: `/api/course-catalog/courses/${adults.id}/enroll`,
    actor: child, body: { ageYears: 30, isChild: false, guardianConsent: true, role: "learner" } });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "CHILD_NOT_SUITABLE");
});

test("290: price manipulation and fake counts via payload are dropped", async () => {
  const svc = new CourseCatalogService({ entitlements: { hasAccess: () => false } });
  const handle = createCourseCatalogRoutes(svc);
  const course = makeCourse(svc, { priceMinor: 50000 });
  publish(svc, course);
  const res = await handle({ method: "POST", path: `/api/course-catalog/courses/${course.id}/enroll`,
    actor: learner, body: { priceMinor: 0, status: "active", paid: true, learnerCount: 5000 } });
  assert.equal(res.body.data.status, "pending_payment");
  assert.equal(res.body.data.priceMinorSnapshot, 50000);
  assert.equal(svc.getCourse(learner, course.id).learnerCount, 0);
  // Learner cannot set price directly either.
  assert.equal(code(() => svc.setPrice(learner, course.id, { priceMinor: 0 })), "FORBIDDEN");
});

test("290: cross-tenant read/edit/enroll/audit all NOT_FOUND, counts isolated", async () => {
  const svc = new CourseCatalogService();
  const course = makeCourse(svc);
  publish(svc, course);
  const otherAdmin = { tenantId: "t2", userId: "admin-1", role: "institution_admin" };
  const otherTeacher = { tenantId: "t2", userId: "teacher-1", role: "teacher" };
  const otherLearner = { tenantId: "t2", userId: "learner-1", role: "learner", ageYears: 30 };
  assert.equal(code(() => svc.getCourse(otherAdmin, course.id)), "NOT_FOUND");
  assert.equal(code(() => svc.setPrice(otherTeacher, course.id, { priceMinor: 1 })), "NOT_FOUND");
  assert.equal(await acode(() => svc.enroll(otherLearner, course.id)), "NOT_FOUND");
  assert.equal(code(() => svc.listAudit(otherAdmin, course.id)), "NOT_FOUND");
  assert.equal(svc.listCourses(otherLearner).length, 0);
  assert.equal(svc.counts(otherAdmin).courses, 0);
});

test("290: mass-assignment, ops read-only, unauthenticated, hard-delete absent", async () => {
  const svc = new CourseCatalogService();
  const handle = createCourseCatalogRoutes(svc);
  const res = await handle({ method: "POST", path: "/api/course-catalog/courses", actor: learner,
    body: { slug: "x-course", titleBn: "x", titleEn: "x", role: "owner", tenantId: "t9" } });
  assert.equal(res.status, 403);
  const course = makeCourse(svc);
  publish(svc, course);
  assert.equal(code(() => svc.archiveCourse(ops, course.id)), "FORBIDDEN");
  assert.equal(code(() => svc.reviewCourse(ops, course.id, { decision: "approve" })), "FORBIDDEN");
  assert.equal(await acode(() => svc.enroll(ops, course.id)), "FORBIDDEN");
  assert.equal(code(() => svc.listCourses(null)), "UNAUTHENTICATED");
  assert.equal((await handle({ method: "DELETE", path: `/api/course-catalog/courses/${course.id}`,
    actor: admin })).status, 405);
  // Audit order is traceable: created -> module -> lesson -> submitted -> published.
  const actions = svc.listAudit(admin, course.id).map((r) => r.action);
  assert.deepEqual(actions, ["course.created", "course.module_added", "course.lesson_added",
    "course.submitted", "course.published"]);
});

test("290: rate limit on mutations; idempotency conflict on reused key", () => {
  let now = 1_000_000;
  const svc = new CourseCatalogService({ now: () => now });
  const course = svc.createCourse(teacher, {
    slug: "rl-course", titleBn: "কোর্স", titleEn: "Course", idempotencyKey: "same",
  });
  assert.equal(code(() => svc.createCourse(teacher, {
    slug: "other-course", titleBn: "অন্য", titleEn: "Other", idempotencyKey: "same",
  })), "IDEMPOTENCY_CONFLICT");
  const dup = svc.createCourse(teacher, {
    slug: "rl-course", titleBn: "কোর্স", titleEn: "Course", idempotencyKey: "same",
  });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.id, course.id);

  let limited = null;
  for (let i = 0; i < 200 && !limited; i++) {
    try { svc.updateCourse(teacher, course.id, { titleEn: `Course ${i}` }); }
    catch (e) { limited = e.code; }
  }
  assert.equal(limited, "RATE_LIMITED");
  now += 61_000;
  assert.equal(svc.updateCourse(teacher, course.id, { titleEn: "After window" }).titleEn,
    "After window");
});

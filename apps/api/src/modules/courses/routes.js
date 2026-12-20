/**
 * HTTP route table for the courses module (Wave 11 Dev5).
 *
 * Shape matches the server registry: [{ method, path, permission,
 * handler(ctx) -> { status, body } }]. ctx.accountId / ctx.tenantId
 * come only from the verified session — body fields naming an actor
 * (actorId, learnerId, instructorId, isAdmin, …) are never read;
 * every handler allowlists the fields it forwards, so a client cannot
 * enrol, pay, progress or publish as somebody else by naming them.
 *
 * Permissions: catalog reads are public and published-only (drafts do
 * not leak); everything personal or mutating is "authenticated" and
 * the service re-checks instructor/learner ownership; isAdmin is
 * resolved by the wiring layer from RBAC (platform.content.moderate),
 * never from the request. The revenue summary is dotted-gated
 * platform.billing.read. NOT exposed over HTTP: handlePaymentRefunded
 * (payment-provider webhook / internal), the audit log, kill-switch
 * toggles, and listing other people's enrolments.
 *
 * Paid gate stays in the service: confirm-payment only forwards a
 * paymentId to the injected verifier; with none configured it answers
 * PAYMENT_VERIFIER_NOT_CONFIGURED and grants nothing.
 */
import { CoursesError } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION_FAILED: 400, INVALID_CURRENCY: 400, EVIDENCE_REQUIRED: 400,
  UNAUTHENTICATED: 401,
  PAYMENT_REQUIRED: 402, ENROLMENT_REQUIRED: 402,
  FORBIDDEN: 403,
  COURSE_NOT_FOUND: 404, LESSON_NOT_FOUND: 404, ENROLMENT_NOT_FOUND: 404,
  CERTIFICATE_NOT_FOUND: 404, PAYMENT_NOT_FOUND: 404, NOT_FOUND: 404,
  SLUG_TAKEN: 409, POSITION_TAKEN: 409, ALREADY_PAID: 409,
  PAYMENT_ALREADY_USED: 409, CERTIFICATE_REVOKED: 409,
  ENROLMENT_BLOCKED: 409, LESSON_HAS_PROGRESS: 409,
  CERTIFICATES_ISSUED: 409, COURSE_ARCHIVED: 409,
  COURSE_NOT_PUBLISHED: 422, COURSE_NOT_READY: 422, LESSON_NOT_READY: 422,
  LESSON_NOT_PUBLISHED: 422, LESSON_LOCKED: 422, COURSE_FULL: 422,
  ENROLMENT_NOT_OPEN: 422, ENROLMENT_CLOSED: 422,
  ENROLMENT_NOT_PENDING: 422, ENROLMENT_NOT_ACTIVE: 422,
  ENROLMENT_NOT_SUSPENDED: 422, PREREQUISITE_NOT_MET: 422,
  INSUFFICIENT_WATCH_TIME: 422, QUIZ_NOT_PASSED: 422,
  COURSE_NOT_COMPLETED: 422, CERTIFICATE_DISABLED: 422,
  PAYMENT_NOT_VERIFIED: 422, PAYMENT_REFUNDED: 422,
  MODULE_DISABLED: 503, PAYMENT_VERIFIER_NOT_CONFIGURED: 503,
  PAYMENT_VERIFICATION_FAILED: 502,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  402: "আগে পরিশোধ যাচাই করে ভর্তি হতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  502: "পরিশোধ যাচাই করা যায়নি; আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate a CoursesError into the server error shape (status+code+bn). */
export function coursesHttpError(err) {
  if (err instanceof CoursesError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

const COURSE_FIELDS = [
  "slug", "title", "description", "priceMinor", "currency", "level",
  "language", "maxEnrolments", "enrolmentOpensAt", "enrolmentClosesAt",
  "accessDurationDays", "certificateEnabled", "sequential",
  "prerequisiteCourseIds",
];
const COURSE_PATCH_FIELDS = COURSE_FIELDS.filter(
  (f) => f !== "slug" && f !== "prerequisiteCourseIds");
const LESSON_FIELDS = [
  "title", "position", "type", "required", "preview", "durationSeconds",
  "contentRef", "passScorePercent",
];

export function createCoursesRoutes(svc, { isAdmin = () => false } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw coursesHttpError(err);
    }
  };
  const admin = (ctx) => isAdmin(ctx.accountId) === true;
  const notFound = (what) => new CoursesError("COURSE_NOT_FOUND", `${what} not found`);

  // Draft/archived courses are visible only to instructor/admin;
  // everyone else gets the same 404 as a missing course.
  const visibleCourse = (ctx, id) => {
    const course = svc.getCourse(id);
    if (course.status !== "published" &&
        course.instructorId !== ctx.accountId && !admin(ctx)) {
      throw notFound("course");
    }
    return course;
  };
  // Enrolment rows are private: learner, course instructor or admin.
  const visibleEnrolment = (ctx, id) => {
    const enrolment = svc.getEnrolment(id);
    const course = svc.getCourse(enrolment.courseId);
    if (enrolment.learnerId !== ctx.accountId &&
        course.instructorId !== ctx.accountId && !admin(ctx)) {
      throw new CoursesError("ENROLMENT_NOT_FOUND", "enrolment not found");
    }
    return enrolment;
  };

  return [
    // ---- public catalog (published only, drafts never leak) ----
    { method: "GET", path: "/api/v1/courses", permission: "public",
      handler: wrap(200, () => ({ courses: svc.listCourses({ status: "published" }) })) },
    { method: "GET", path: "/api/v1/courses/by-slug/:slug", permission: "public",
      handler: wrap(200, (ctx) => {
        const course = svc.getCourseBySlug(ctx.params.slug);
        if (course.status !== "published") throw notFound("course");
        return course;
      }) },
    { method: "POST", path: "/api/v1/courses/certificates/verify", permission: "public",
      handler: wrap(200, (ctx) => svc.verifyCertificate(ctx.body?.code)) },

    // ---- instructor ----
    { method: "GET", path: "/api/v1/courses/mine", permission: "authenticated",
      handler: wrap(200, (ctx) => ({ courses: svc.listCourses({ instructorId: ctx.accountId }) })) },
    { method: "GET", path: "/api/v1/courses/my-enrolments", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        enrolments: svc.listEnrolments({ learnerId: ctx.accountId }) })) },
    { method: "GET", path: "/api/v1/courses/admin/summary", permission: "platform.billing.read",
      handler: wrap(200, () => svc.summary()) },
    { method: "POST", path: "/api/v1/courses", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createCourse({
        ...pick(ctx.body, COURSE_FIELDS), actorId: ctx.accountId })) },
    { method: "GET", path: "/api/v1/courses/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => visibleCourse(ctx, ctx.params.id)) },
    { method: "PATCH", path: "/api/v1/courses/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateCourse(
        ctx.params.id, pick(ctx.body, COURSE_PATCH_FIELDS),
        { actorId: ctx.accountId, isAdmin: admin(ctx) })) },
    { method: "POST", path: "/api/v1/courses/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishCourse(
        ctx.params.id, { actorId: ctx.accountId, isAdmin: admin(ctx) })) },
    { method: "POST", path: "/api/v1/courses/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveCourse(
        ctx.params.id, { actorId: ctx.accountId, isAdmin: admin(ctx),
          reason: typeof ctx.body?.reason === "string" ? ctx.body.reason : null })) },
    { method: "POST", path: "/api/v1/courses/:id/lessons", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addLesson(ctx.params.id, {
        ...pick(ctx.body, LESSON_FIELDS),
        actorId: ctx.accountId, isAdmin: admin(ctx) })) },
    { method: "GET", path: "/api/v1/courses/:id/lessons", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        visibleCourse(ctx, ctx.params.id);
        return { lessons: svc.listLessons(ctx.params.id, {
          learnerId: ctx.accountId, actorId: ctx.accountId,
          isAdmin: admin(ctx),
          includeDrafts: ctx.query?.includeDrafts === "true",
        }) };
      }) },
    { method: "POST", path: "/api/v1/courses/lessons/:lessonId/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishLesson(
        ctx.params.lessonId, { actorId: ctx.accountId, isAdmin: admin(ctx) })) },
    { method: "POST", path: "/api/v1/courses/lessons/:lessonId/unpublish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.unpublishLesson(
        ctx.params.lessonId, { actorId: ctx.accountId, isAdmin: admin(ctx) })) },
    { method: "GET", path: "/api/v1/courses/lessons/:lessonId/content", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getLessonContent(ctx.params.lessonId, {
        learnerId: ctx.accountId, actorId: ctx.accountId, isAdmin: admin(ctx) })) },

    // ---- learner ----
    { method: "POST", path: "/api/v1/courses/:id/enrol", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.enrol(ctx.params.id, { learnerId: ctx.accountId })) },
    { method: "GET", path: "/api/v1/courses/enrolments/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => visibleEnrolment(ctx, ctx.params.id)) },
    { method: "POST", path: "/api/v1/courses/enrolments/:id/confirm-payment",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.confirmPayment(ctx.params.id, {
        paymentId: ctx.body?.paymentId, learnerId: ctx.accountId })) },
    { method: "POST", path: "/api/v1/courses/enrolments/:id/cancel", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.cancelEnrolment(ctx.params.id, {
        learnerId: ctx.accountId, actorId: ctx.accountId, isAdmin: admin(ctx) })) },
    { method: "POST", path: "/api/v1/courses/enrolments/:id/suspend", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.suspendEnrolment(ctx.params.id, {
        actorId: ctx.accountId, isAdmin: admin(ctx), reason: ctx.body?.reason })) },
    { method: "POST", path: "/api/v1/courses/enrolments/:id/reinstate", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.reinstateEnrolment(ctx.params.id, {
        actorId: ctx.accountId, isAdmin: admin(ctx) })) },
    { method: "GET", path: "/api/v1/courses/enrolments/:id/progress", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        visibleEnrolment(ctx, ctx.params.id);
        return svc.getProgress(ctx.params.id);
      }) },
    { method: "POST", path: "/api/v1/courses/enrolments/:id/lessons/:lessonId/complete",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.completeLesson(ctx.params.id, ctx.params.lessonId, {
        learnerId: ctx.accountId,
        ...pick(ctx.body, ["watchedSeconds", "scorePercent", "acknowledged"]),
      })) },
    { method: "POST", path: "/api/v1/courses/enrolments/:id/certificate",
      permission: "authenticated",
      handler: wrap(201, (ctx) => svc.issueCertificate(ctx.params.id, {
        learnerId: ctx.accountId, actorId: ctx.accountId, isAdmin: admin(ctx) })) },
    { method: "GET", path: "/api/v1/courses/certificates/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const cert = svc.getCertificate(ctx.params.id);
        const course = svc.getCourse(cert.courseId);
        if (cert.learnerId !== ctx.accountId &&
            course.instructorId !== ctx.accountId && !admin(ctx)) {
          throw new CoursesError("CERTIFICATE_NOT_FOUND", "certificate not found");
        }
        return cert;
      }) },
    { method: "POST", path: "/api/v1/courses/certificates/:id/revoke", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.revokeCertificate(ctx.params.id, {
        actorId: ctx.accountId, isAdmin: admin(ctx), reason: ctx.body?.reason })) },
  ];
}

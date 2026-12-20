/**
 * HTTP route table for the exam module (Wave 12 Dev2).
 *
 * Shape matches the server registry: [{ method, path, permission,
 * handler(ctx) -> { status, body } }]. ctx.accountId / ctx.tenantId /
 * ctx.tenantRole / ctx.permissions come only from the verified
 * session + tenant membership + RBAC effective permissions (the
 * wiring layer overwrites tenantRole/permissions per request); body
 * fields naming a tenant/student/marker/actor/role are never read —
 * handlers allowlist what they forward and force studentId/markerId
 * to ctx.accountId, so nobody can sit, submit or mark as someone
 * else, and a student cannot claim the author view by naming a role.
 *
 * Permissions (RBAC catalog):
 *  - tenant.exam.read    viewer+ : student view of published/closed
 *    exams (drafts are hidden, answer keys/rubrics stripped by the
 *    service), own attempt, own published result.
 *  - tenant.exam.attempt member+ : start/submit own attempts.
 *  - tenant.exam.manage  manager+ (delegatable: teacher custom
 *    roles): author view, create/publish/close, CQ marking, staff
 *    results/merit/stats, publish results. Staff is proven by the
 *    effective permission OR a manager+ membership role, never by
 *    the request. A staff member's own attempt/result still follows
 *    the student rules for submission; marking own CQ is refused by
 *    the service. Kill-switch toggling is not routed.
 */
import { ExamError, fail } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION: 400, ACTOR_REQUIRED: 400, REASON_REQUIRED: 400, UNKNOWN_FLAG: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, VERSION_CONFLICT: 409,
  ALREADY_SUBMITTED: 409, ATTEMPT_LIMIT: 409,
  INVALID_STATE: 422, EXAM_NOT_OPEN: 422, EXAM_CLOSED: 422,
  LATE_SUBMISSION: 422, RESULTS_NOT_PUBLISHED: 422, TENANT_CAPACITY: 422,
  MODULE_DISABLED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "পরীক্ষা খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate an ExamError into the server error shape. */
export function examHttpError(err) {
  if (err instanceof ExamError) {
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

const EXAM_FIELDS = [
  "id", "title", "subject", "startsAt", "endsAt", "passMark",
  "negativeMarkPerWrong", "graceMinutes", "maxAttempts", "questions",
];

export function createExamRoutes(svc) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw examHttpError(err);
    }
  };
  // Staff = exam.manage grant (manager+ system role or a delegated
  // teacher custom role) or manager+ membership. Both inputs are
  // host-bound; the request cannot set either.
  const isStaff = (ctx) =>
    (ctx.permissions ?? []).includes("tenant.exam.manage") ||
    ["owner", "admin", "manager"].includes(ctx.tenantRole);
  const authorActor = (ctx) => ({ actorId: ctx.accountId, actorRole: "teacher" });

  // Own attempt or staff; anyone else gets the same 404 as a
  // missing attempt (no existence oracle for other students).
  const visibleAttempt = (ctx, attemptId) => {
    const attempt = svc.getAttempt(ctx.tenantId, attemptId);
    if (attempt.studentId !== ctx.accountId && !isStaff(ctx)) {
      fail("NOT_FOUND", "attempt not found");
    }
    return attempt;
  };
  const ownAttempt = (ctx, attemptId) => {
    const attempt = svc.getAttempt(ctx.tenantId, attemptId);
    if (attempt.studentId !== ctx.accountId) fail("NOT_FOUND", "attempt not found");
    return attempt;
  };

  return [
    // ---- authoring / lifecycle (staff) ----
    { method: "POST", path: "/api/v1/exams", permission: "tenant.exam.manage",
      handler: wrap(201, (ctx) => svc.createExam({
        ...pick(ctx.body, EXAM_FIELDS), tenantId: ctx.tenantId,
      })) },
    { method: "POST", path: "/api/v1/exams/:id/publish", permission: "tenant.exam.manage",
      handler: wrap(200, (ctx) => svc.publishExam(ctx.tenantId, ctx.params.id,
        { by: ctx.accountId })) },
    { method: "POST", path: "/api/v1/exams/:id/close", permission: "tenant.exam.manage",
      handler: wrap(200, (ctx) => svc.closeExam(ctx.tenantId, ctx.params.id,
        { by: ctx.accountId })) },
    { method: "POST", path: "/api/v1/exams/:id/publish-results", permission: "tenant.exam.manage",
      handler: wrap(200, (ctx) => svc.publishResults(ctx.tenantId, ctx.params.id,
        { by: ctx.accountId })) },
    { method: "GET", path: "/api/v1/exams/:id/results", permission: "tenant.exam.manage",
      handler: wrap(200, (ctx) => svc.listResults(ctx.tenantId, ctx.params.id)) },
    { method: "GET", path: "/api/v1/exams/:id/stats", permission: "tenant.exam.manage",
      handler: wrap(200, (ctx) => svc.stats(ctx.tenantId, ctx.params.id)) },

    // ---- reads: staff author view, everyone else student view ----
    { method: "GET", path: "/api/v1/exams", permission: "tenant.exam.read",
      handler: wrap(200, (ctx) => {
        const status = typeof ctx.query?.status === "string" ? ctx.query.status : null;
        if (isStaff(ctx) && ctx.query?.view !== "student") {
          return { exams: svc.listExams(ctx.tenantId,
            { view: "author", status, ...authorActor(ctx) }) };
        }
        // Students/guardians never see drafts (or answer keys).
        const exams = svc.listExams(ctx.tenantId, { view: "student", status })
          .filter((e) => e.status !== "draft");
        return { exams };
      }) },
    { method: "GET", path: "/api/v1/exams/:id", permission: "tenant.exam.read",
      handler: wrap(200, (ctx) => {
        if (isStaff(ctx) && ctx.query?.view !== "student") {
          return svc.getExam(ctx.tenantId, ctx.params.id,
            { view: "author", ...authorActor(ctx) });
        }
        const exam = svc.getExam(ctx.tenantId, ctx.params.id, { view: "student" });
        if (exam.status === "draft") fail("NOT_FOUND", "exam not found");
        return exam;
      }) },

    // ---- attempts (own only) ----
    { method: "POST", path: "/api/v1/exams/:id/attempts", permission: "tenant.exam.attempt",
      handler: wrap(201, (ctx) => svc.startAttempt({
        tenantId: ctx.tenantId, examId: ctx.params.id, studentId: ctx.accountId,
      })) },
    { method: "GET", path: "/api/v1/exams/attempts/:attemptId", permission: "tenant.exam.read",
      handler: wrap(200, (ctx) => visibleAttempt(ctx, ctx.params.attemptId)) },
    { method: "POST", path: "/api/v1/exams/attempts/:attemptId/submit",
      permission: "tenant.exam.attempt",
      handler: wrap(200, (ctx) => {
        ownAttempt(ctx, ctx.params.attemptId);
        return svc.submitAttempt({
          tenantId: ctx.tenantId, attemptId: ctx.params.attemptId,
          answers: ctx.body?.answers,
          idempotencyKey: ctx.headers?.["idempotency-key"] ?? ctx.body?.idempotencyKey,
        });
      }) },
    { method: "GET", path: "/api/v1/exams/attempts/:attemptId/result",
      permission: "tenant.exam.read",
      handler: wrap(200, (ctx) => {
        const attempt = visibleAttempt(ctx, ctx.params.attemptId);
        // Staff read the staff result; the student reads only the
        // published result (pending CQ stays honestly pending).
        if (isStaff(ctx) && attempt.studentId !== ctx.accountId) {
          return svc.getResult(ctx.tenantId, attempt.id);
        }
        return svc.getStudentResult(ctx.tenantId, attempt.id,
          { studentId: ctx.accountId });
      }) },

    // ---- CQ marking (staff, marker forced to the session) ----
    { method: "POST", path: "/api/v1/exams/attempts/:attemptId/mark-cq",
      permission: "tenant.exam.manage",
      handler: wrap(200, (ctx) => svc.markCq({
        tenantId: ctx.tenantId, attemptId: ctx.params.attemptId,
        questionId: ctx.body?.questionId, markerId: ctx.accountId,
        ...pick(ctx.body, ["partScores", "comment", "reason", "expectedVersion"]),
      })) },
  ];
}

/**
 * Steps 241-265 — academic attendance / admission additions / fees
 * additions / notice / institution exam shared wiring (coordinator
 * merge). Spec paths translate to /api/v1: academic/attendance (9),
 * communication/notices (12), institution-exams (14) mount here —
 * 35 operations, each exactly once, under the academic /
 * communication / exam module names (communication is a real new
 * discovered module; no phantom attendance/notice/institution-exam
 * names). Admission's 5 new operations and fees' 8 (statement,
 * receipt verify, 6 discount) mount through the existing
 * education-wiring route tables on the SAME admission/fees services
 * (a second service here would split the store); their gates are
 * exported below so the merge test counts all 48 exactly once.
 * Net router 1245 -> 1293. The older top-level attendance module
 * (/attendance routines/leave) and online exam module (/exam MCQ/CQ
 * attempts) keep their distinct scopes — no route collides, so
 * nothing is retired. Hard deletes: notice draft discard and
 * institution-exam subject/candidate row removal only (design);
 * published notices withdraw, exams/attendance never delete.
 *
 * Gates (existing catalog codes only, gate necessary not
 * sufficient; each module re-checks its role table per request):
 *  - attendance reads tenant.attendance.read, session/correction
 *    writes tenant.attendance.write (manager/teacher staff code),
 *    correction decision + audit/notifications
 *    tenant.attendance.manage (owner/admin).
 *  - notice reads + read-mark tenant.institution.read (student/
 *    guardian included, module scopes to the real audience),
 *    create tenant.resource.create, edit/discard/withdraw
 *    tenant.resource.update, publish tenant.resource.publish
 *    (module: owner/admin only, author review), reads/audit/
 *    notifications tenant.institution.manage (owner/admin),
 *    read-stats read (module: author/manager total only).
 *  - institution exam reads tenant.exam.read, writes
 *    tenant.exam.manage (manager staff code; module restricts
 *    structure to owner/admin and marks to the assigned evaluator
 *    teacher — an admin cannot enter marks).
 *  - admission guardian-consent/view authenticated (guardian is
 *    not necessarily a tenant member; identity is the session
 *    account, module matches the declared guardian), assign-
 *    section/decisions/seat-allocations tenant.admission.review.
 *  - fees statement/receipt-verify/discount-list
 *    tenant.fees.read (module scopes payer/guardian to own/child),
 *    discount request/cancel tenant.fees.collect (accountant+),
 *    approve/reject/reverse tenant.fees.manage (admin, four-eyes
 *    in the module).
 *
 * Actor role derives from the session-bound tenant membership,
 * re-read per request (wiring.js): owner/admin keep their names,
 * manager->staff, member->student, viewer->guardian — except a
 * manager with real teacher proof (class teacher membership,
 * section teacher row, or subject teacher assignment) acts as
 * "teacher" for these five topics, because attendance marking,
 * notice drafting and exam marks are teacher-scoped in the
 * modules; proof comes from those stores, never the request.
 * classIds/sectionIds/childStudentIds/studentId derive from real
 * class/section membership; body/query role/tenant are stripped.
 * Platform ops read-all is not bound over tenant routes.
 *
 * Ports bound by wiring.js to real same-store services: auditSink
 * (attendance/notice/exam) to the per-tenant audit chain;
 * attendance rosterChecker to class/section student membership
 * (unknown class/section yields an empty roster, so entries fail
 * NOT_ON_ROSTER instead of passing unchecked; teacher-kind roster
 * is honestly unknown — no complete teacher directory);
 * notice audienceChecker to real class/section existence.
 * Honestly unbound by default: attendance calendarChecker (no
 * institution calendar source — closed days unchecked, stated),
 * notice attachmentChecker (attachment bytes/existence not
 * verified here; allowlist shape still enforced), guardian
 * absence / notice notification delivery (outbox pending only,
 * never "sent"). Fees discount routes open only together with
 * the write-through mutating list + discounts collection, so an
 * approved discount cannot vanish on restart while looking final.
 * Every answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  AttendanceService, createAttendanceRoutes, ATTENDANCE_ROUTES,
} from "../modules/academic/attendance/index.js";
import {
  NoticeService, createNoticeRoutes, NOTICE_ROUTES,
} from "../modules/communication/notice/index.js";
import {
  InstitutionExamService, createInstitutionExamRoutes,
  INSTITUTION_EXAM_ROUTES,
} from "../modules/exam/institution-exam/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  const livePath = specPath.replace(/^\/api\//, "/api/v1/")
    .replace(/\{([A-Za-z]+)\}/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs, gateFor) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, gateFor(method, livePath)];
  })));
}

export const ACADEMIC_ATTENDANCE_ROUTE_PERMISSIONS = permissionsFor(
  ATTENDANCE_ROUTES, (method, path) => {
    if (path.endsWith("/decision") || path.endsWith("/audit") ||
        path.endsWith("/notifications"))
      return "tenant.attendance.manage";
    return method === "GET"
      ? "tenant.attendance.read" : "tenant.attendance.write";
  });
export const NOTICE_ROUTE_PERMISSIONS = permissionsFor(NOTICE_ROUTES,
  (method, path) => {
    if (path.endsWith("/publish")) return "tenant.resource.publish";
    if (path.endsWith("/reads") || path.endsWith("/audit") ||
        path.endsWith("/notifications"))
      return "tenant.institution.manage";
    if (method === "GET" || path.endsWith("/read"))
      return "tenant.institution.read";
    if (method === "POST" && path === "/api/v1/communication/notices")
      return "tenant.resource.create";
    return "tenant.resource.update";
  });
export const INSTITUTION_EXAM_ROUTE_PERMISSIONS = permissionsFor(
  INSTITUTION_EXAM_ROUTES, (method) => method === "GET"
    ? "tenant.exam.read" : "tenant.exam.manage");

// Mounted by education-wiring on the shared admission/fees services;
// exported for the merge count (each exactly once in the router).
export const ADMISSION_0246_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/admission/applications/:id/guardian-consent":
    "authenticated",
  "GET /api/v1/admission/applications/:id/guardian-view":
    "authenticated",
  "POST /api/v1/admission/applications/:id/assign-section":
    "tenant.admission.review",
  "GET /api/v1/admission/cycles/:id/decisions":
    "tenant.admission.review",
  "GET /api/v1/admission/cycles/:id/seat-allocations":
    "tenant.admission.review",
});
export const FEES_0251_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/fees/payers/:id/statement": "tenant.fees.read",
  "GET /api/v1/fees/receipts/:number/verify": "tenant.fees.read",
  "POST /api/v1/fees/invoices/:id/discounts": "tenant.fees.collect",
  "GET /api/v1/fees/discounts": "tenant.fees.read",
  "POST /api/v1/fees/discounts/:id/approve": "tenant.fees.manage",
  "POST /api/v1/fees/discounts/:id/reject": "tenant.fees.manage",
  "POST /api/v1/fees/discounts/:id/cancel": "tenant.fees.collect",
  "POST /api/v1/fees/discounts/:id/reverse": "tenant.fees.manage",
});

function buildWiring({ deps, Service, createRoutes, specs, permissions,
  portsBound }) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, ...opts } = deps;
    service = new Service(opts);
  }
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, userId: ctx.accountId,
          tenantId: ctx.tenantId ?? null, role: "student",
          studentId: ctx.accountId, childStudentIds: [],
          classIds: [], sectionIds: [] };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    const path = specPath.replace(/\{([A-Za-z]+)\}/g,
      (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ...query } = ctx.query ?? {};
    const res = await handle({ method, path, actor,
      tenantId: actor.tenantId, body: ctx.body ?? {},
      query: { ...query,
        locale: ctx.query?.locale === "en" ? "en" : "bn" } });
    if (res.status >= 400) {
      // Module errorBody carries `detail`; the shared translator
      // reads `details` — bridge so counts (roster/marks) survive.
      if (res.body?.error?.detail !== undefined &&
          res.body.error.details === undefined)
        res.body.error.details = res.body.error.detail;
      throw migrationHttpError(res);
    }
    // Screen answers are HTML strings; portsBound rides JSON only.
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body))
      return { status: res.status, body: { ...res.body, portsBound } };
    return { status: res.status, body: res.body };
  };
  const routes = specs.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

export function createAcademicAttendanceWiring(deps = {}) {
  return buildWiring({ deps, Service: AttendanceService,
    createRoutes: createAttendanceRoutes, specs: ATTENDANCE_ROUTES,
    permissions: ACADEMIC_ATTENDANCE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      rosterChecker: typeof deps.rosterChecker === "function",
      calendarChecker: typeof deps.calendarChecker === "function",
    }) });
}

export function createNoticeWiring(deps = {}) {
  return buildWiring({ deps, Service: NoticeService,
    createRoutes: createNoticeRoutes, specs: NOTICE_ROUTES,
    permissions: NOTICE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      audienceChecker: typeof deps.audienceChecker === "function",
      attachmentChecker: typeof deps.attachmentChecker === "function",
    }) });
}

export function createInstitutionExamWiring(deps = {}) {
  return buildWiring({ deps, Service: InstitutionExamService,
    createRoutes: createInstitutionExamRoutes,
    specs: INSTITUTION_EXAM_ROUTES,
    permissions: INSTITUTION_EXAM_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
    }) });
}

/**
 * Steps 291-315 — lesson / book catalog / learning progress /
 * course assessment / language learning shared wiring
 * (coordinator merge of two colliding streams).
 *
 * Winners by counted evidence + spec fit, one per topic:
 * lesson = learning/lesson (16/16), book = books/book-catalog
 * (30/30, design/QA/security already this module; the other
 * books/library 17/17 retired out of the repo), progress =
 * learning/progress (23/23), assessment = learning/assessment
 * (18/18), language = language/language-learning (24/24,
 * design matches; the other language/academy 23/23 retired out
 * of the repo). Spec paths translate to /api/v1: lesson
 * experiences (19) and book-catalog (23) keep their distinct
 * prefixes, progress (6), assessments (19) and language (20)
 * mount under learning — 87 operations, each exactly once;
 * catalog stays 49 (no new top-level module: learning/books/
 * language already discovered), router 1377 -> 1464. Hard
 * deletes: lesson block removal, book chapter removal and
 * assessment question removal only (design); experiences,
 * books, progress events, assessments, attempts, paths and
 * enrollments never hard-delete.
 *
 * Gates (existing catalog codes only, no new RBAC code; gate
 * necessary not sufficient, each module re-checks its role
 * table per request):
 *  - lesson reads/progress/media tenant.resource.read, create
 *    tenant.resource.create, edits/blocks/prerequisites/
 *    archive/revision tenant.resource.update, publish
 *    tenant.resource.publish, audit tenant.audit.read.
 *    course_reviewer/lesson_reviewer are NOT bound to
 *    self-registered accounts.
 *  - book reads/acquire/read/file tenant.resource.read, create
 *    tenant.resource.create, edits/chapters/submit/withdraw/
 *    price/archive/edition/transfer tenant.resource.update,
 *    review and access-revoke tenant.resource.publish (module:
 *    non-owner institution_admin/owner reviews, admin-only
 *    revoke; book_reviewer is not bound), audit
 *    tenant.audit.read.
 *  - progress reads/events/recalculate tenant.resource.read
 *    (module scopes learner/guardian/teacher/admin; a viewer
 *    guardian passes the gate but the module refuses events).
 *  - assessment reads/results tenant.exam.read, authoring/
 *    publish/close/publish-results/void/mark/marking-queue
 *    tenant.exam.manage, attempts/answers/submit
 *    tenant.exam.attempt (viewer guardian holds no attempt
 *    code).
 *  - language reads/enroll/drop/complete/pronunciation/
 *    vocab-attempts/lookup/child-level/quality/summary
 *    tenant.resource.read, create tenant.resource.create,
 *    units/lessons/archive tenant.resource.update, publish
 *    tenant.resource.publish (module: institution_admin/owner
 *    only, never the author), audit tenant.audit.read.
 *
 * Actor role derives from the session-bound tenant membership,
 * re-read per request (wiring.js): owner/admin keep their
 * names, manager->staff, member->student, viewer->guardian,
 * and a manager with real teacher proof acts as teacher
 * (steps 241-265 rule). Per-module mapping in wiring.js:
 * admin->institution_admin everywhere; lesson/assessment/
 * language teacher keeps the name and student/guardian/staff
 * map to learner (assessment/language guardian keeps the
 * guardian name); book teacher->author, staff->publisher,
 * student/guardian->reader; progress student->learner and
 * guardian/teacher keep their names. Age claims bind from the
 * child-safety store (profile birth year + verified guardian
 * link; no profile = unknown age, never invented). Guardian
 * child links are verified-only everywhere in this cycle
 * (child-safety verified links; class-derived child ids are
 * NOT used). body/query role/tenant are stripped. Platform
 * ops read-all is not bound over tenant routes.
 *
 * Ports bound by wiring.js: auditSink (all five) to the
 * per-tenant audit chain; lesson enrollment access, progress
 * structure/enrollments and assessment course access to the
 * real course-catalog store (active enrollment only — a
 * pending_payment enrollment opens nothing); progress
 * guardianLinks to child-safety verified links and
 * teacherScope to real class teacher membership; language
 * childSafety check to the child-safety store (profile +
 * verified link). Honestly unbound by default: book
 * entitlements (paid access stays pending_payment, never fake
 * paid) and file delivery (FILE_DELIVERY_BLOCKED 503, never an
 * invented URL), lesson exercise verification and media
 * resolution (blocked/not_configured), progress completion
 * verifier (self-reported raises percent only; verified needs
 * teacher marking), language content source, evidence
 * verifier, speech judge and SRS hand-off (blocked/
 * unavailable/unbound, never a fake pass). Every JSON answer
 * from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  LessonService, createLessonRoutes, LESSON_ROUTES,
} from "../modules/learning/lesson/index.js";
import {
  BookCatalogService, createBookCatalogRoutes, BOOK_CATALOG_ROUTES,
} from "../modules/books/book-catalog/index.js";
import {
  ProgressService, createProgressRoutes, PROGRESS_ROUTES,
} from "../modules/learning/progress/index.js";
import {
  AssessmentService, createAssessmentRoutes, ASSESSMENT_ROUTES,
} from "../modules/learning/assessment/index.js";
import {
  LanguagePathService, createLanguageLearningRoutes,
  LANGUAGE_LEARNING_ROUTES,
} from "../modules/language/language-learning/index.js";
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

export const LESSON_ROUTE_PERMISSIONS = permissionsFor(
  LESSON_ROUTES, (method, path) => {
    if (path.endsWith("/audit")) return "tenant.audit.read";
    if (path.endsWith("/publish")) return "tenant.resource.publish";
    if (method === "GET" || path.endsWith("/progress") ||
        path.endsWith("/media"))
      return "tenant.resource.read";
    if (method === "POST" && path === "/api/v1/lesson-experiences")
      return "tenant.resource.create";
    return "tenant.resource.update";
  });
export const BOOK_CATALOG_ROUTE_PERMISSIONS = permissionsFor(
  BOOK_CATALOG_ROUTES, (method, path) => {
    if (path.endsWith("/audit")) return "tenant.audit.read";
    if (path.endsWith("/review") || path.endsWith("/access/revoke"))
      return "tenant.resource.publish";
    if (method === "GET" || path.endsWith("/acquire") ||
        path.endsWith("/read") || path.endsWith("/file"))
      return "tenant.resource.read";
    if (method === "POST" && path === "/api/v1/book-catalog/books")
      return "tenant.resource.create";
    return "tenant.resource.update";
  });
export const PROGRESS_ROUTE_PERMISSIONS = permissionsFor(
  PROGRESS_ROUTES, () => "tenant.resource.read");
export const ASSESSMENT_ROUTE_PERMISSIONS = permissionsFor(
  ASSESSMENT_ROUTES, (method, path) => {
    if (path.endsWith("/attempts") || path.endsWith("/answers") ||
        path.endsWith("/submit"))
      return "tenant.exam.attempt";
    if (method === "GET" && !path.endsWith("/marking-queue"))
      return "tenant.exam.read";
    return "tenant.exam.manage";
  });
export const LANGUAGE_LEARNING_ROUTE_PERMISSIONS = permissionsFor(
  LANGUAGE_LEARNING_ROUTES, (method, path) => {
    if (path.endsWith("/audit")) return "tenant.audit.read";
    if (path.endsWith("/publish")) return "tenant.resource.publish";
    if (method === "GET" || path.endsWith("/enroll") ||
        path.endsWith("/drop") || path.endsWith("/complete") ||
        path.endsWith("/pronunciation") ||
        path.endsWith("/vocab-attempts"))
      return "tenant.resource.read";
    if (method === "POST" &&
        path === "/api/v1/learning/language/paths")
      return "tenant.resource.create";
    return "tenant.resource.update";
  });

function buildWiring({ deps, Service, createRoutes, specs,
  permissions, portsBound, defaultRole = "student" }) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, ...opts } = deps;
    service = new Service(opts);
  }
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath.replace(/\{([A-Za-z]+)\}/g,
      (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, userId: ctx.accountId,
          tenantId: ctx.tenantId ?? null, role: defaultRole,
          studentId: ctx.accountId, childStudentIds: [],
          classIds: [], sectionIds: [] };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    const res = await handle({ method, path, actor,
      tenantId: actor.tenantId, body: ctx.body ?? {},
      query: cleanQuery });
    if (res.status >= 400) {
      if (res.body?.error?.detail !== undefined &&
          res.body.error.details === undefined)
        res.body.error.details = res.body.error.detail;
      throw migrationHttpError(res);
    }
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

export function createLessonWiring(deps = {}) {
  return buildWiring({ deps, Service: LessonService,
    createRoutes: createLessonRoutes, specs: LESSON_ROUTES,
    permissions: LESSON_ROUTE_PERMISSIONS, defaultRole: "learner",
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      enrollmentAccess: Boolean(deps.entitlements),
      exercises: Boolean(deps.exercises),
      media: Boolean(deps.media),
      ageClaims: deps.ageClaimsBound === true,
    }) });
}

export function createBookCatalogWiring(deps = {}) {
  return buildWiring({ deps, Service: BookCatalogService,
    createRoutes: createBookCatalogRoutes,
    specs: BOOK_CATALOG_ROUTES,
    permissions: BOOK_CATALOG_ROUTE_PERMISSIONS,
    defaultRole: "reader",
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      entitlements: Boolean(deps.entitlements),
      fileDelivery: Boolean(deps.fileDelivery),
      ageClaims: deps.ageClaimsBound === true,
    }) });
}

export function createProgressWiring(deps = {}) {
  return buildWiring({ deps, Service: ProgressService,
    createRoutes: createProgressRoutes, specs: PROGRESS_ROUTES,
    permissions: PROGRESS_ROUTE_PERMISSIONS,
    defaultRole: "learner",
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      structure: Boolean(deps.structure),
      enrollments: Boolean(deps.enrollments),
      guardianLinks: Boolean(deps.guardianLinks),
      teacherScope: Boolean(deps.teacherScope),
      completionVerifier: Boolean(deps.completionVerifier),
    }) });
}

export function createAssessmentWiring(deps = {}) {
  return buildWiring({ deps, Service: AssessmentService,
    createRoutes: createAssessmentRoutes,
    specs: ASSESSMENT_ROUTES,
    permissions: ASSESSMENT_ROUTE_PERMISSIONS,
    defaultRole: "learner",
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      courseAccess: typeof deps.courseAccess === "function",
    }) });
}

export function createLanguageLearningWiring(deps = {}) {
  return buildWiring({ deps, Service: LanguagePathService,
    createRoutes: createLanguageLearningRoutes,
    specs: LANGUAGE_LEARNING_ROUTES,
    permissions: LANGUAGE_LEARNING_ROUTE_PERMISSIONS,
    defaultRole: "learner",
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      contentSource: Boolean(deps.contentSource),
      evidenceVerifier: Boolean(deps.evidenceVerifier),
      speechJudge: Boolean(deps.speechJudge),
      childSafety: Boolean(deps.childSafety),
      srsPort: Boolean(deps.srsPort),
      ageClaims: deps.ageClaimsBound === true,
    }) });
}

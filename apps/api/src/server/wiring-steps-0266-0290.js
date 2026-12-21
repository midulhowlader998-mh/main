/**
 * Steps 266-290 — institution result / question bank / certificate /
 * child safety / course catalog shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: institution-results (12) and
 * question-bank (14) mount under exam, certificates (16) under the
 * real new certificate module, child-safety (18) under the real new
 * safety module, course-catalog (24) under learning — 84 operations,
 * each exactly once; catalog 47 -> 49, router 1293 -> 1377. The
 * older online exam (/exam attempts), learning certificates
 * (/learning/certificates, /courses/certificates/verify) keep their
 * distinct scopes — no route collides, nothing is retired. Hard
 * deletes: question-bank exam-selection link removal and
 * course-catalog module/lesson row removal only (design); result
 * sheets, questions, certificates, child profiles, guardian links,
 * reports and courses never hard-delete.
 *
 * Gates (existing catalog codes only, gate necessary not sufficient;
 * each module re-checks its role table per request):
 *  - result reads tenant.exam.read (student/guardian own card only,
 *    published only, in the module), writes tenant.exam.manage
 *    (module: owner/admin only, four-eyes publish/correction),
 *    audit tenant.audit.read.
 *  - question-bank reads tenant.exam.read (student/guardian/staff
 *    publishable without answer key, in the module), writes and
 *    exam-selections tenant.exam.manage (teacher author/review,
 *    owner/admin publish, in the module), audit tenant.audit.read.
 *  - certificate verify is public (code only, module rate limit by
 *    hashed caller key; minor name masked, grade never public);
 *    reads tenant.resource.read (student own / guardian child, in
 *    the module), completion record tenant.resource.create
 *    (teacher/owner/admin recorder, in the module), templates /
 *    issue / revoke / rotate tenant.resource.publish (module:
 *    owner/admin, issuer differs from recorder; rotate also the
 *    owning student/guardian — gate is manager code, so a student
 *    rotate is honestly blocked at the gate until a self-service
 *    code exists), audit tenant.audit.read.
 *  - child-safety reads/contact-check tenant.institution.read,
 *    report filing and guardian-link request authenticated (any
 *    tenant member may report; identity is the session), child
 *    registration / link decision+revoke / adult-transition /
 *    stats tenant.institution.manage (owner/admin gate), report
 *    transition/actions tenant.institution.manage and audit
 *    tenant.audit.read — the module allows safety_officer only, and
 *    that role is NOT bound to self-registered tenant accounts
 *    (manager must never review/suppress a report), so review stays
 *    honestly FORBIDDEN live until a staff-grant mechanism exists.
 *  - course-catalog reads/enroll/drop/complete/my-enrollments
 *    tenant.resource.read (module: published scope, learner-only
 *    enrollment), create tenant.resource.create, edits/modules/
 *    lessons/submit/price/toggle/archive/edition/transfer
 *    tenant.resource.update, review tenant.resource.publish
 *    (module: non-owner reviewer/admin/owner; course_reviewer is
 *    not bound to self-registered accounts), audit
 *    tenant.audit.read.
 *
 * Actor role derives from the session-bound tenant membership,
 * re-read per request (wiring.js): owner/admin keep their names,
 * manager->staff, member->student, viewer->guardian, and a manager
 * with real teacher proof acts as teacher (steps 241-265 rule).
 * Course-catalog maps that actor to its table (admin->
 * institution_admin, student/guardian/staff->learner, teacher and
 * owner keep their names) and binds age claims from the
 * child-safety store (profile birth year + verified guardian link;
 * no profile = unknown age, never invented). Child-safety
 * teacherOfChildIds derives from real class teacher membership;
 * guardian access there comes only from its own verified links.
 * body/query role/tenant are stripped. Platform ops read-all is
 * not bound over tenant routes.
 *
 * Ports bound by wiring.js: auditSink (all five) to the per-tenant
 * audit chain. Honestly unbound by default: course entitlements
 * (paid enrollment stays pending_payment, never fake paid),
 * result marks pull from institution-exam (marks arrive as input,
 * hash-bound), question image storage/existence, certificate
 * PDF/QR and completion auto-link from course/exam, child-safety
 * evidence-file storage, guardian document verification and
 * mail/SMS delivery (pending_provider only). Every JSON answer
 * from this file carries portsBound.
 */
import { createHash } from "node:crypto";
import { HttpError } from "./errors.js";
import {
  InstitutionResultService, createInstitutionResultRoutes,
  INSTITUTION_RESULT_ROUTES,
} from "../modules/exam/institution-result/index.js";
import {
  QuestionBankService, createQuestionBankRoutes,
  QUESTION_BANK_ROUTES,
} from "../modules/exam/question-bank/index.js";
import {
  CertificateService, createCertificateRoutes, CERTIFICATE_ROUTES,
} from "../modules/certificate/index.js";
import {
  ChildSafetyService, createChildSafetyRoutes, CHILD_SAFETY_ROUTES,
} from "../modules/safety/child-safety/index.js";
import {
  CourseCatalogService, createCourseCatalogRoutes,
  COURSE_CATALOG_ROUTES,
} from "../modules/learning/course-catalog/index.js";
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

export const INSTITUTION_RESULT_ROUTE_PERMISSIONS = permissionsFor(
  INSTITUTION_RESULT_ROUTES, (method, path) => {
    if (path.endsWith("/audit")) return "tenant.audit.read";
    return method === "GET"
      ? "tenant.exam.read" : "tenant.exam.manage";
  });
export const QUESTION_BANK_ROUTE_PERMISSIONS = permissionsFor(
  QUESTION_BANK_ROUTES, (method, path) => {
    if (path.endsWith("/audit")) return "tenant.audit.read";
    if (path.includes("/exam-selections"))
      return "tenant.exam.manage";
    return method === "GET"
      ? "tenant.exam.read" : "tenant.exam.manage";
  });
export const CERTIFICATE_ROUTE_PERMISSIONS = permissionsFor(
  CERTIFICATE_ROUTES, (method, path) => {
    if (path === "/api/v1/certificates/verify") return "public";
    if (path.endsWith("/audit")) return "tenant.audit.read";
    if (method === "GET") return "tenant.resource.read";
    if (path === "/api/v1/certificates/completions")
      return "tenant.resource.create";
    return "tenant.resource.publish";
  });
export const CHILD_SAFETY_ROUTE_PERMISSIONS = permissionsFor(
  CHILD_SAFETY_ROUTES, (method, path) => {
    if (path.endsWith("/audit")) return "tenant.audit.read";
    if (method === "POST" &&
        (path === "/api/v1/child-safety/reports" ||
         path === "/api/v1/child-safety/guardian-links"))
      return "authenticated";
    if (method === "GET" || path.endsWith("/contact-check"))
      return "tenant.institution.read";
    return "tenant.institution.manage";
  });
export const COURSE_CATALOG_ROUTE_PERMISSIONS = permissionsFor(
  COURSE_CATALOG_ROUTES, (method, path) => {
    if (path.endsWith("/audit")) return "tenant.audit.read";
    if (path.endsWith("/review")) return "tenant.resource.publish";
    if (method === "GET" || path.endsWith("/enroll") ||
        path.endsWith("/drop") || path.endsWith("/complete"))
      return "tenant.resource.read";
    if (method === "POST" &&
        path === "/api/v1/course-catalog/courses")
      return "tenant.resource.create";
    return "tenant.resource.update";
  });

function buildWiring({ deps, Service, createRoutes, specs,
  permissions, portsBound, publicSpecs = new Set(),
  defaultRole = "student" }) {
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
    let res;
    if (publicSpecs.has(`${method} ${specPath}`)) {
      // Public verify: no session/tenant; caller key is a hash of
      // the server-resolved client address, never the raw address.
      const callerKey = createHash("sha256")
        .update(String(ctx.ip ?? "unknown")).digest("hex");
      res = await handle({ method, path, actor: null,
        body: ctx.body ?? {}, query: cleanQuery, callerKey });
    } else {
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
      res = await handle({ method, path, actor,
        tenantId: actor.tenantId, body: ctx.body ?? {},
        query: cleanQuery });
    }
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

export function createInstitutionResultWiring(deps = {}) {
  return buildWiring({ deps, Service: InstitutionResultService,
    createRoutes: createInstitutionResultRoutes,
    specs: INSTITUTION_RESULT_ROUTES,
    permissions: INSTITUTION_RESULT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      marksPull: false,
    }) });
}

export function createQuestionBankWiring(deps = {}) {
  return buildWiring({ deps, Service: QuestionBankService,
    createRoutes: createQuestionBankRoutes,
    specs: QUESTION_BANK_ROUTES,
    permissions: QUESTION_BANK_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      imageStorage: false,
    }) });
}

export function createCertificateWiring(deps = {}) {
  return buildWiring({ deps, Service: CertificateService,
    createRoutes: createCertificateRoutes,
    specs: CERTIFICATE_ROUTES,
    permissions: CERTIFICATE_ROUTE_PERMISSIONS,
    publicSpecs: new Set(["POST /api/certificates/verify"]),
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      pdf: false,
      completionAutoLink: false,
    }) });
}

export function createChildSafetyWiring(deps = {}) {
  return buildWiring({ deps, Service: ChildSafetyService,
    createRoutes: createChildSafetyRoutes,
    specs: CHILD_SAFETY_ROUTES,
    permissions: CHILD_SAFETY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      safetyOfficerGrant: false,
      evidenceStorage: false,
      guardianVerification: false,
      notificationDelivery: false,
    }) });
}

export function createCourseCatalogWiring(deps = {}) {
  return buildWiring({ deps, Service: CourseCatalogService,
    createRoutes: createCourseCatalogRoutes,
    specs: COURSE_CATALOG_ROUTES,
    permissions: COURSE_CATALOG_ROUTE_PERMISSIONS,
    defaultRole: "learner",
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      entitlements: Boolean(deps.entitlements),
      ageClaims: deps.ageClaimsBound === true,
      contentStorage: false,
    }) });
}

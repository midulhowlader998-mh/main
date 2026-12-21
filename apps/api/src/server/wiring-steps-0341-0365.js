/**
 * Steps 341-365 — teacher dashboard / student dashboard /
 * institution dashboard / mobile learning / empty states shared
 * wiring (coordinator merge; all five teams finished with no
 * collision, module tests 21+29+34+25+22 = 131/131 counted by
 * the coordinator).
 *
 * Spec paths translate to /api/v1: teacher dashboard 3 (exactly
 * the spec paths), student dashboard 3 (exactly the spec
 * paths), institution dashboard 4 (the 3 spec paths plus the
 * design-bound widget-layout PUT, which carries only the
 * caller's own layout), mobile learning 10 (the 3 spec paths
 * plus the design-bound devices/preferences/sync/push routes),
 * empty states 2 (the spec context route plus the design-bound
 * platform-admin template catalog; no write route exists) —
 * 22 operations, each exactly once; catalog stays 49
 * (learning/institution/platform already discovered), router
 * 1498 -> 1520. Hard delete: mobile device revoke only (the
 * session row is status-revoked inside the module, push
 * subscriptions for that device are dropped).
 *
 * Gates (existing catalog codes only, no new RBAC code; gate
 * necessary not sufficient, each module re-checks its role
 * table per request): the four tenant surfaces use
 * tenant.resource.read — member (student), viewer (guardian),
 * manager (staff/teacher proof) and owner/admin all hold it,
 * and the module refuses the roles its table excludes (only a
 * teacher-proof manager or institution admin/owner opens the
 * teacher dashboard; only the learner or a verified guardian
 * opens the student dashboard; institution aggregates are
 * owner/admin, a teacher sees only own classes, student/
 * guardian/ops get nothing; mobile home is learner/teacher/
 * verified-guardian summary). Empty-state templates are
 * "authenticated" (any signed-in role, per spec) and the admin
 * catalog is platform.system.configure, held only by
 * platform_admin, whose role is derived from that same grant.
 * Platform ops read-all is not bound over tenant routes, so
 * ops never sees tenant data here.
 *
 * Actor role derives from the session-bound tenant membership,
 * re-read per request (wiring.js): owner/admin keep their
 * names, manager->staff, member->student, viewer->guardian,
 * and a manager with real teacher proof acts as teacher
 * (steps 241-265 rule). Per-module mapping in wiring.js:
 * teacher dashboard admin->institution_admin, owner/teacher
 * keep their names; student dashboard and mobile keep
 * student/guardian/teacher; institution dashboard
 * owner->institution_owner, admin->institution_admin, teacher
 * keeps the name and carries own classIds, institutionId is
 * the tenant itself (the classes/results/admission stores key
 * institutionId to the tenant id; a different selector is
 * NOT_FOUND, never another institution's data). Guardian
 * child links are verified-only everywhere in this cycle
 * (child-safety verified links plus active guardian-link
 * links; class-derived child ids are NOT used).
 * body/query role/tenant claims are stripped.
 *
 * Ports bound by wiring.js to real existing stores (every
 * number counted from recorded rows, never invented; a
 * section whose source cannot honestly answer stays blocked
 * with a null count): auditSink (teacher/student/institution/
 * mobile) to the per-tenant audit chain; teacher assignments
 * to subject teacher-assignments + class teacher memberships,
 * roster to class student memberships, marking to submitted
 * assessment attempts with unmarked written answers plus
 * practice pending_review answers (attributed only when the
 * learner sits in exactly one of the scoped classes — an
 * attempt carries no class link, so ambiguous rows are not
 * assigned a guessed class), weakTopics to mistake-notebook
 * entries of the class's learners, results to published
 * institution result sheets; student enrollments/progress to
 * the course-catalog enrollment store (active only,
 * pending_payment opens nothing), streak to the streak store,
 * mistakes to the mistake notebook, languagePath to the
 * language-learning store, guardianLinks to verified links;
 * institution sources enrollment/teachers/classes to class
 * memberships + subject assignments, courses to the course
 * catalog, results to published result sheets (assessed =
 * passed+failed sheet entries), admissions to the admission
 * store (pending = submitted/under_review/documents_required/
 * waitlisted, approved = offered/accepted/enrolled);
 * mobile lessonCatalog to course-catalog enrollments/lessons
 * (teacher: own courses) with lesson state from recorded
 * completion/evidence rows, guardianLinks to verified links.
 * Small-group suppression (k=5, incl. secondary suppression)
 * stays inside the teacher/institution modules and is not
 * bypassed by any port.
 *
 * Honestly unbound by default: teacher upcoming (routine
 * slots are a weekly pattern, not dated upcoming items) and
 * widgets (no teacher widget store; the declared default
 * order is echoed as source:"default"); mobile
 * progressRecorder (lesson completion is evidence-derived in
 * the lesson store — a client completion claim is never
 * recorded as completion here, so sync events stay pending),
 * deviceRegistry (no device registry store; registration is
 * honest 503) and pushPort (no push provider; honest 503);
 * empty-state list facts (the live route resolves the
 * template for a context; it does not recount a list it was
 * not given, and portsBound says listFacts:false). Every JSON
 * answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  TeacherDashboardService, createTeacherDashboardRoutes,
  TEACHER_DASHBOARD_ROUTES,
} from "../modules/learning/teacher-dashboard/index.js";
import {
  StudentDashboardService, createStudentDashboardRoutes,
  STUDENT_DASHBOARD_ROUTES,
} from "../modules/learning/student-dashboard/index.js";
import {
  InstitutionDashboardService, createInstitutionDashboardRoutes,
  INSTITUTION_DASHBOARD_ROUTES,
} from "../modules/institution/institution-dashboard/index.js";
import {
  MobileLearningService, createMobileLearningRoutes,
  MOBILE_LEARNING_ROUTES,
} from "../modules/learning/mobile-learning/index.js";
import {
  createEmptyStateService, createEmptyStateRoutes,
  EMPTY_STATE_ROUTES,
} from "../modules/platform/empty-states/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  const livePath = specPath.replace(/^\/api\//, "/api/v1/")
    .replace(/\{([A-Za-z]+)\}/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs, gateFor = () => "tenant.resource.read") {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, gateFor(method, livePath)];
  })));
}

export const TEACHER_DASHBOARD_ROUTE_PERMISSIONS =
  permissionsFor(TEACHER_DASHBOARD_ROUTES);
export const STUDENT_DASHBOARD_ROUTE_PERMISSIONS =
  permissionsFor(STUDENT_DASHBOARD_ROUTES);
export const INSTITUTION_DASHBOARD_ROUTE_PERMISSIONS =
  permissionsFor(INSTITUTION_DASHBOARD_ROUTES);
export const MOBILE_LEARNING_ROUTE_PERMISSIONS =
  permissionsFor(MOBILE_LEARNING_ROUTES);
export const EMPTY_STATE_ROUTE_PERMISSIONS =
  permissionsFor(EMPTY_STATE_ROUTES, (_method, livePath) =>
    livePath.startsWith("/api/v1/admin/")
      ? "platform.system.configure" : "authenticated");

function buildWiring({ deps, createService, createRoutes, specs,
  permissions, portsBound, tenantRequired = true,
  defaultRole = "student" }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath.replace(/\{([A-Za-z]+)\}/g,
      (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, teacherId: _ti,
      itemCount: _ic, permission: _p, loadStatus: _ls,
      ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, id: ctx.accountId,
          userId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: defaultRole, classIds: [], isOps: false };
    if (tenantRequired && !actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    const body = { ...(ctx.body ?? {}) };
    delete body.role;
    delete body.tenantId;
    // Institution selector defaults to the actor's own tenant;
    // an explicit different selector reaches the module and is
    // refused there (NOT_FOUND), never silently re-scoped.
    if (specPath.startsWith("/api/dashboard/institution") &&
        cleanQuery.institutionId === undefined &&
        body.institutionId === undefined && actor.tenantId)
      cleanQuery.institutionId = actor.tenantId;
    const res = await handle({ method, path, actor,
      tenantId: actor.tenantId ?? null, body,
      query: cleanQuery,
      headers: { "x-device-token": ctx.headers?.["x-device-token"] },
      facts: typeof deps.factsFor === "function"
        ? deps.factsFor(ctx, actor)
        : { itemCount: 0, filterActive: false,
            permission: "granted", loadStatus: "ok" } });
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

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createTeacherDashboardWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, factsFor: _f,
        ...opts } = d;
      return new TeacherDashboardService(opts);
    },
    createRoutes: createTeacherDashboardRoutes,
    specs: TEACHER_DASHBOARD_ROUTES,
    permissions: TEACHER_DASHBOARD_ROUTE_PERMISSIONS,
    defaultRole: "teacher",
    portsBound: Object.freeze({
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
      assignments: bound(deps, "assignments"),
      roster: bound(deps, "roster"),
      marking: bound(deps, "marking"),
      weakTopics: bound(deps, "weakTopics"),
      results: bound(deps, "results"),
      upcoming: bound(deps, "upcoming"),
      widgets: bound(deps, "widgets"),
    }) });
}

export function createStudentDashboardWiring(deps = {}) {
  const port = (key) => Boolean(deps[key] ?? deps.service?.ports?.[key]);
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, factsFor: _f,
        ...opts } = d;
      return new StudentDashboardService(opts);
    },
    createRoutes: createStudentDashboardRoutes,
    specs: STUDENT_DASHBOARD_ROUTES,
    permissions: STUDENT_DASHBOARD_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof (deps.auditSink ?? deps.service?.ports?.auditSink)
        === "function",
      enrollments: port("enrollments"),
      progress: port("progress"),
      streak: port("streak"),
      mistakes: port("mistakes"),
      languagePath: port("languagePath"),
      guardianLinks: port("guardianLinks"),
    }) });
}

export function createInstitutionDashboardWiring(deps = {}) {
  const source = (key) =>
    typeof (deps.sources?.[key] ?? deps.service?.sources?.[key])
      === "function";
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, factsFor: _f,
        ...opts } = d;
      return new InstitutionDashboardService(opts);
    },
    createRoutes: createInstitutionDashboardRoutes,
    specs: INSTITUTION_DASHBOARD_ROUTES,
    permissions: INSTITUTION_DASHBOARD_ROUTE_PERMISSIONS,
    defaultRole: "institution_admin",
    portsBound: Object.freeze({
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
      enrollment: source("enrollment"),
      teachers: source("teachers"),
      classes: source("classes"),
      courses: source("courses"),
      results: source("results"),
      admissions: source("admissions"),
    }) });
}

export function createMobileLearningWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, factsFor: _f,
        ...opts } = d;
      return new MobileLearningService(opts);
    },
    createRoutes: createMobileLearningRoutes,
    specs: MOBILE_LEARNING_ROUTES,
    permissions: MOBILE_LEARNING_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
      lessonCatalog: bound(deps, "lessonCatalog"),
      progressRecorder: bound(deps, "progressRecorder"),
      deviceRegistry: bound(deps, "deviceRegistry"),
      pushPort: bound(deps, "pushPort"),
      guardianLinks: bound(deps, "guardianLinks"),
    }) });
}

export function createEmptyStateWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => createEmptyStateService({
      extraTemplates: d.extraTemplates ?? [],
      legacyTemplates: d.legacyTemplates ?? [],
    }),
    createRoutes: createEmptyStateRoutes,
    specs: EMPTY_STATE_ROUTES,
    permissions: EMPTY_STATE_ROUTE_PERMISSIONS,
    tenantRequired: false,
    defaultRole: "member",
    portsBound: Object.freeze({
      templateRegistry: true,
      listFacts: typeof deps.factsFor === "function",
      audit: false,
    }) });
}

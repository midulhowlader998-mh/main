/**
 * Steps 316-340 — practice / mistake notebook / streak /
 * AI teacher / guardian link shared wiring (coordinator merge
 * of two colliding streams).
 *
 * Winners by counted evidence + spec fit, one per topic:
 * practice = learning/practice (26/26, exactly the three spec
 * paths), mistake notebook = learning/mistake-notebook (36/36,
 * exactly the three spec paths; spec folder mistake-book is
 * this module), streak = learning/streak (36/36; the three
 * spec paths plus the design-bound settings/pauses/teacher
 * summary routes, each tested), AI teacher = ai/ai-teacher
 * (15/15 after coordinator repair: unified route table,
 * payload actor/lesson/exam claims dropped, unknown age is a
 * minor never invented, audit sink with rollback; spec folder
 * learning/ai-teacher is this module), guardian link =
 * safety/guardian-link (16/16; the colliding safety/parent-link
 * 13/13 retired out of the repo). Spec paths translate to
 * /api/v1 under learning (practice 3, mistakes 3, streak +
 * activity 7, ai-teacher 6) and guardian (15) — 34 operations,
 * each exactly once; catalog stays 49 (learning/ai/safety
 * already discovered), router 1464 -> 1498. Hard deletes:
 * streak pause cancel only; guardian DELETE unlinks by status
 * change, rows are never hard-deleted.
 *
 * Gates (existing catalog codes only, no new RBAC code; gate
 * necessary not sufficient, each module re-checks its role
 * table per request): every operation tenant.resource.read —
 * member (student), viewer (guardian), manager (staff/teacher
 * proof) and owner/admin all hold it, and the module refuses
 * the roles its table excludes (e.g. only learners practice,
 * ask the AI teacher, set streak goals/pauses; only student/
 * guardian parties move guardian links; admin/ops get no
 * mistake notebook or streak). safety_officer is NOT bound to
 * self-registered accounts, so the guardian evidence decision
 * and ai-teacher oversight beyond teacher/admin mapping stay
 * honestly FORBIDDEN live until a staff grant exists.
 *
 * Actor role derives from the session-bound tenant membership,
 * re-read per request (wiring.js): owner/admin keep their
 * names, manager->staff, member->student, viewer->guardian,
 * and a manager with real teacher proof acts as teacher
 * (steps 241-265 rule). Per-module mapping in wiring.js:
 * practice/mistake/streak keep student/teacher/guardian,
 * admin->institution_admin, owner/staff keep their names
 * (practice admin aggregate; mistake/streak refuse admin/ops
 * individual data); ai-teacher student/staff->learner,
 * guardian->parent, owner/admin->admin, teacher keeps the
 * name; guardian-link keeps student/guardian/owner/admin.
 * Age claims bind from the child-safety store (profile birth
 * year + verified guardian link; no profile = unknown age,
 * never invented — practice fails closed for children on
 * undeclared sets, ai-teacher treats unknown as a minor).
 * Guardian child links are verified-only everywhere in this
 * cycle (child-safety verified links plus this cycle's active
 * guardian-link links; class-derived child ids are NOT used).
 * body/query role/tenant are stripped. Platform ops read-all
 * is not bound over tenant routes.
 *
 * Ports bound by wiring.js: auditSink (all five) to the
 * per-tenant audit chain; practice guardianLinks/roster,
 * mistake guardianLinks/teacherScope and streak guardianLinks/
 * teacherScope to verified links / real class teacher
 * membership; mistake attempts to the real practice-answer
 * and released assessment-answer stores (answer keys only
 * where the assessment reveal policy already allows the
 * learner to see them); streak activityVerifier to the real
 * practice-session / assessment-attempt / mistake-review /
 * practice-answer stores (sourceRef is the recorded row id;
 * anything else is honestly not verified). Honestly unbound
 * by default: practice questionSource (503, no invented
 * questions) and writtenGrader (written answers stay
 * pending_review), streak learnerProfiles (declared
 * Asia/Dhaka default, echoed in the answer), ai-teacher
 * provider (503, NEVER canned answers as AI), lessonSource
 * (503 unbound lesson; child-safety safe messages still
 * served) and examState (direct-answer requests still
 * downgrade to hint-only), guardian evidencePort (evidence
 * path 503). Every JSON answer from this file carries
 * portsBound.
 */
import { HttpError } from "./errors.js";
import {
  PracticeSessionService, createPracticeRoutes, PRACTICE_ROUTES,
} from "../modules/learning/practice/index.js";
import {
  MistakeNotebookService, createMistakeNotebookRoutes,
  MISTAKE_NOTEBOOK_ROUTES,
} from "../modules/learning/mistake-notebook/index.js";
import {
  StreakService, createStreakRoutes, STREAK_ROUTES,
} from "../modules/learning/streak/index.js";
import {
  AiTeacherService, createAiTeacherRoutes, AI_TEACHER_ROUTES,
} from "../modules/ai/ai-teacher/index.js";
import {
  GuardianLinkService, createGuardianLinkRoutes,
  GUARDIAN_LINK_ROUTES,
} from "../modules/safety/guardian-link/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  const livePath = specPath.replace(/^\/api\//, "/api/v1/")
    .replace(/\{([A-Za-z]+)\}/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, "tenant.resource.read"];
  })));
}

export const PRACTICE_ROUTE_PERMISSIONS =
  permissionsFor(PRACTICE_ROUTES);
export const MISTAKE_NOTEBOOK_ROUTE_PERMISSIONS =
  permissionsFor(MISTAKE_NOTEBOOK_ROUTES);
export const STREAK_ROUTE_PERMISSIONS =
  permissionsFor(STREAK_ROUTES);
export const AI_TEACHER_ROUTE_PERMISSIONS =
  permissionsFor(AI_TEACHER_ROUTES);
export const GUARDIAN_LINK_ROUTE_PERMISSIONS =
  permissionsFor(GUARDIAN_LINK_ROUTES);

function buildWiring({ deps, Service, createRoutes, specs,
  permissions, portsBound, defaultRole = "student" }) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, lessonSource, examState,
      ...opts } = deps;
    service = new Service(opts);
  }
  const handle = createRoutes(service, {
    lessonSource: deps.lessonSource, examState: deps.examState,
  });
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
          linkedChildIds: [], classIds: [], sectionIds: [] };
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

export function createPracticeWiring(deps = {}) {
  return buildWiring({ deps, Service: PracticeSessionService,
    createRoutes: createPracticeRoutes, specs: PRACTICE_ROUTES,
    permissions: PRACTICE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      questionSource: Boolean(deps.questionSource),
      writtenGrader: Boolean(deps.writtenGrader),
      guardianLinks: Boolean(deps.guardianLinks),
      roster: Boolean(deps.roster),
      ageClaims: deps.ageClaimsBound === true,
    }) });
}

export function createMistakeNotebookWiring(deps = {}) {
  return buildWiring({ deps, Service: MistakeNotebookService,
    createRoutes: createMistakeNotebookRoutes,
    specs: MISTAKE_NOTEBOOK_ROUTES,
    permissions: MISTAKE_NOTEBOOK_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      attempts: Boolean(deps.attempts),
      guardianLinks: Boolean(deps.guardianLinks),
      teacherScope: Boolean(deps.teacherScope),
    }) });
}

export function createStreakWiring(deps = {}) {
  return buildWiring({ deps, Service: StreakService,
    createRoutes: createStreakRoutes, specs: STREAK_ROUTES,
    permissions: STREAK_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      activityVerifier: Boolean(deps.activityVerifier),
      guardianLinks: Boolean(deps.guardianLinks),
      teacherScope: Boolean(deps.teacherScope),
      learnerProfiles: Boolean(deps.learnerProfiles),
    }) });
}

export function createAiTeacherWiring(deps = {}) {
  return buildWiring({ deps, Service: AiTeacherService,
    createRoutes: createAiTeacherRoutes, specs: AI_TEACHER_ROUTES,
    permissions: AI_TEACHER_ROUTE_PERMISSIONS,
    defaultRole: "learner",
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      provider: Boolean(deps.provider),
      lessonSource: typeof deps.lessonSource === "function",
      examState: typeof deps.examState === "function",
      ageClaims: deps.ageClaimsBound === true,
    }) });
}

export function createGuardianLinkWiring(deps = {}) {
  return buildWiring({ deps, Service: GuardianLinkService,
    createRoutes: createGuardianLinkRoutes,
    specs: GUARDIAN_LINK_ROUTES,
    permissions: GUARDIAN_LINK_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      evidencePort: Boolean(deps.evidencePort),
    }) });
}

/**
 * Steps 716-740 — accessibility checks / mockup /
 * QA strategy / automated testing / regression shared
 * wiring (coordinator merge; all five teams finished
 * with no collision in their own files, module tests
 * 27+32+32+37+34 = 162/162 counted by the
 * coordinator).
 *
 * Spec paths translate to /api/v1: accessibility
 * checks 16, mockup 19, QA strategy 24, automated
 * testing 19, regression 15 — 93 operations, each
 * exactly once; catalog stays 49 (developer already
 * discovered, no phantom module name), router
 * 2716 -> 2809. Exact and parameter-pattern
 * collisions against the live surface were counted
 * and are zero, and internal collisions are zero too,
 * so no family needed a prefix. Internal literal
 * segments (accessibility audits/reports/publish-gate/
 * tasks/preferences/screen, mockup screen/criteria/
 * gate-check/admin, QA policy/plans/screen, testing
 * suites/runs/status/screen, regression suites/runs/
 * subjects/screen) mount before
 * :reportId/:taskId/:slug/:version/:caseKey/:id/
 * :subjectId segments so a literal is never captured
 * as an id, slug or version. The mockup DELETE is
 * the module's own soft-remove (deleted flag, body
 * lifted, history kept); the QA DELETE removes a
 * draft/rejected plan case record only.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is a
 * reviewer, security reviewer, qa, qa_reviewer or
 * super admin by claim — accessibility waive,
 * mockup review, QA plan review/sign-off and defect
 * verify/reopen/waive, automated quarantine/release,
 * regression baseline, and every audit/stats surface
 * refuse tenant users, so nothing self-approves,
 * self-verifies or self-publishes past a gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin act as tenant_admin on the
 * accessibility surface and everyone else as member
 * there (reports, gate, tasks and own preferences
 * read; audits and task work need tenant_admin).
 * Privileged members (owner/admin/staff/teacher) act
 * as developer on the mockup, QA strategy, automated
 * testing and regression surfaces; a plain member
 * reads only approved mockups there and carries no
 * role on the QA/testing/regression surfaces, so is
 * refused. Age band and age class come from the
 * child-safety store per request (adult/minor/unknown
 * and child/teen/adult/unknown); unknown age is never
 * proven adult. No adult, money or ops claim in body
 * or query reaches a module as authority (each route
 * factory overwrites tenant/actor from the host
 * context, and the modules reject claim fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): accessibility is static-only (every
 * report/gate/list carries staticOnly true with
 * deviceVerified, screenReaderVerified and
 * keyboardVerified false, and no report answers
 * NO_REPORT with the publish gate closed); mockup
 * image port (criteria and every version declare
 * screenshot null, unbound_pending, isScreenshot
 * false, attach answers honest 503
 * IMAGE_PORT_UNBOUND, and the implementation gate
 * stays closed until a reviewer approves); QA
 * execution port (declared coverage is never executed
 * coverage, cases stay not_executed, recording a
 * result answers honest 503 EXECUTION_UNBOUND, and
 * the exit gate stays unmet); automated testing
 * runner (a run stays pending with verdict, counts
 * and coverage null, reason runner_unbound, and the
 * merge gate stays closed); regression runner (a run
 * is not_run with real zero counts, no baseline can
 * be set from it, and the release gate stays closed
 * fail-closed). Every JSON answer from this file
 * carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  AccessibilityChecksService, createAccessibilityRoutes,
  ACCESSIBILITY_ROUTES,
} from "../modules/developer/accessibility-checks/index.js";
import {
  MockupService, createMockupRoutes, MOCKUP_ROUTES,
} from "../modules/developer/mockup/index.js";
import {
  QaStrategyService, createQaStrategyRoutes,
  QA_STRATEGY_ROUTES,
} from "../modules/developer/qa-strategy/index.js";
import {
  AutomatedTestingService, createAutomatedTestingRoutes,
  AUTOMATED_TESTING_ROUTES,
} from "../modules/developer/automated-testing/index.js";
import {
  RegressionService, createRegressionRoutes,
  REGRESSION_ROUTES,
} from "../modules/developer/regression/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { ACCESSIBILITY_ROUTES as ACCESSIBILITY_CHECKS_ROUTES,
  MOCKUP_ROUTES, QA_STRATEGY_ROUTES,
  AUTOMATED_TESTING_ROUTES, REGRESSION_ROUTES };

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  let livePath = specPath.startsWith("/api/")
    ? specPath.replace(/^\/api\//, "/api/v1/")
    : `/api/v1${specPath}`;
  livePath = livePath
    .replace(/\{([A-Za-z]+)\}/g, ":$1")
    .replace(/:([A-Za-z]+)/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, "tenant.resource.read"];
  })));
}


export const ACCESSIBILITY_CHECKS_ROUTE_PERMISSIONS =
  permissionsFor(ACCESSIBILITY_ROUTES);
export const MOCKUP_ROUTE_PERMISSIONS =
  permissionsFor(MOCKUP_ROUTES);
export const QA_STRATEGY_ROUTE_PERMISSIONS =
  permissionsFor(QA_STRATEGY_ROUTES);
export const AUTOMATED_TESTING_ROUTE_PERMISSIONS =
  permissionsFor(AUTOMATED_TESTING_ROUTES);
export const REGRESSION_ROUTE_PERMISSIONS =
  permissionsFor(REGRESSION_ROUTES);

function buildWiring({ deps, createService, createRoutes,
  specs, permissions, portsBound }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath
      .replace(/\{([A-Za-z]+)\}/g,
        (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""))
      .replace(/:([A-Za-z]+)/g,
        (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ownerId: _o, accountId: _a,
      actorId: _ai, adultVerified: _av, ageBand: _ab,
      ageClass: _ac, audience: _au, isBot: _ib, scopeId: _sc,
      guardianConsent: _gc, isPlatformAdmin: _ipa,
      isAdmin: _ia, isOps: _io, isReviewer: _ir,
      isAdult: _iad, isMinor: _im, ageRestricted: _ar,
      staffGrant: _sg, developerSlug: _ds,
      ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "member", ageBand: "unknown", ageClass: "unknown",
          audience: "unknown", guardianConsent: false };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    // Idempotency only via its header, client IP only
    // host-resolved; no other header reaches a module.
    const idempotencyKey = ctx.headers?.["idempotency-key"] ??
      ctx.headers?.["Idempotency-Key"];
    const ageBand = ["adult", "minor", "unknown"]
      .includes(actor.ageBand) ? actor.ageBand : "unknown";
    const ageClass = ["child", "teen", "adult", "unknown"]
      .includes(actor.ageClass) ? actor.ageClass : "unknown";
    const res = await handle({ method, path,
      body: { ...(ctx.body ?? {}) }, query: cleanQuery,
      headers: {
        ...(typeof idempotencyKey === "string"
          ? { "idempotency-key": idempotencyKey } : {}),
      },
      ip: typeof ctx.ip === "string" && ctx.ip ? ctx.ip : null,
      subject: { subjectId: ctx.accountId, ageBand },
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role: actor.role ?? "member",
        // Staff grant is never bound here: reviewer/
        // qa/super-admin power cannot be claimed by a
        // tenant user.
        staffGrant: false,
        audience: actor.audience === "adult" ? "adult" : "unknown",
        ageBand,
        ageClass,
        guardianConsent: actor.guardianConsent === true,
        accountSuspended: actor.accountSuspended === true,
        ...(typeof actor.developerSlug === "string" &&
            actor.developerSlug
          ? { developerSlug: actor.developerSlug } : {}),
        ...(typeof actor.scopeId === "string" && actor.scopeId
          ? { scopeId: actor.scopeId } : {}) } });
    if (res.status >= 400 && res.body?.error && !res.body?.data) {
      const err = res.body.error;
      if (err && typeof err === "object") {
        if (err.messages && !err.message)
          err.message = { ...err.messages };
        if (err.detail !== undefined && err.details === undefined)
          err.details = err.detail;
      }
      throw migrationHttpError(res);
    }
    const headers = res.headers ? { ...res.headers } : undefined;
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body)) {
      const wrapped = "data" in res.body ? res.body
        : { data: res.body };
      return { status: res.status, headers,
        body: { ...wrapped, portsBound } };
    }
    return { status: res.status, headers, body: res.body };
  };
  // Static segments before :slug/:id segments, segment
  // by segment, stable within each class, so
  // mockup/screen (and criteria/gate-check/admin) is
  // never captured as a slug.
  const literalFirst = (a, b) => {
    const A = translate(a).livePath.split("/");
    const B = translate(b).livePath.split("/");
    for (let i = 0; i < Math.min(A.length, B.length); i++) {
      const pa = A[i].startsWith(":");
      const pb = B[i].startsWith(":");
      if (pa !== pb) return pa ? 1 : -1;
    }
    return 0;
  };
  const ordered = [...specs].sort(literalFirst);
  const routes = ordered.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const optsOf = (deps) => {
  const { service: _s, resolveActor: _r, ...opts } = deps;
  return opts;
};

export function createAccessibilityChecksWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) =>
      new AccessibilityChecksService(optsOf(d)),
    createRoutes: createAccessibilityRoutes,
    specs: ACCESSIBILITY_ROUTES,
    permissions: ACCESSIBILITY_CHECKS_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      // Static declaration checks only: no device,
      // screen-reader or keyboard verification exists
      // here, and no report keeps the gate closed.
      staticOnly: true,
      deviceVerified: false,
      screenReaderVerified: false,
      keyboardVerified: false,
      // Reviewer/super-admin grant absent = denied;
      // waive and audit/stats refuse tenant users.
      reviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createMockupWiring(deps = {}) {
  const port = deps.imagePort ?? deps.service?.imagePort;
  return buildWiring({ deps,
    createService: (d) => new MockupService(optsOf(d)),
    createRoutes: createMockupRoutes,
    specs: MOCKUP_ROUTES,
    permissions: MOCKUP_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      imagePort: typeof port === "function",
      // No screenshot exists here: screenshot stays
      // null and unbound_pending in the module, attach
      // answers honest 503, and the gate stays closed
      // until a reviewer approves.
      screenshotAvailable: false,
      reviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createQaStrategyWiring(deps = {}) {
  const port = deps.executionPort
    ?? deps.service?.executionPort;
  return buildWiring({ deps,
    createService: (d) => new QaStrategyService(optsOf(d)),
    createRoutes: createQaStrategyRoutes,
    specs: QA_STRATEGY_ROUTES,
    permissions: QA_STRATEGY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      executionPort: Boolean(port &&
        typeof port.verify === "function"),
      // Reviewer/security/qa/super-admin grant absent
      // = denied; plan review/sign-off and defect
      // verify/reopen/waive refuse tenant users, cases
      // stay not_executed and the exit gate unmet.
      qa: false,
      reviewer: false,
      securityReviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createAutomatedTestingWiring(deps = {}) {
  const port = deps.runner ?? deps.service?.runner;
  return buildWiring({ deps,
    createService: (d) =>
      new AutomatedTestingService(optsOf(d)),
    createRoutes: createAutomatedTestingRoutes,
    specs: AUTOMATED_TESTING_ROUTES,
    permissions: AUTOMATED_TESTING_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      runner: Boolean(port &&
        typeof port.run === "function"),
      // Qa-reviewer/super-admin grant absent = denied;
      // quarantine/release and audit/stats refuse
      // tenant users, a run stays pending with null
      // verdict/counts/coverage and the gate closed.
      qaReviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createRegressionWiring(deps = {}) {
  const port = deps.runner ?? deps.service?.runner;
  return buildWiring({ deps,
    createService: (d) => new RegressionService(optsOf(d)),
    createRoutes: createRegressionRoutes,
    specs: REGRESSION_ROUTES,
    permissions: REGRESSION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      runner: Boolean(port &&
        typeof port.run === "function"),
      // Qa-reviewer/super-admin grant absent = denied;
      // baseline and audit/stats refuse tenant users, a
      // run is not_run with real zero counts and the
      // release gate stays closed fail-closed.
      qaReviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

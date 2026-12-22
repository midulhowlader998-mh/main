/**
 * Steps 741-765 — role verification / defect list /
 * release process / incident handling / alerting
 * shared wiring (coordinator merge; all five teams
 * finished with no collision in their own files,
 * module tests 34+26+33+36+35 = 164/164 counted by
 * the coordinator).
 *
 * Spec paths translate to /api/v1: role verification
 * 11, defect list 21, release process 19, incident
 * handling 22, alerting 13 — 86 operations, each
 * exactly once; catalog stays 49 (developer and
 * platform already discovered, no phantom module
 * name), router 2809 -> 2895. Exact and
 * parameter-pattern collisions against the live
 * surface were counted and are zero, and internal
 * collisions are zero too, so no family needed a
 * prefix. Internal literal segments (role grants/
 * verify/matrix/screen, defect policy/defects/
 * summary/publish-gate/screen, release candidates/
 * screen, incident status/screen, alerting alerts/
 * rules/health/summary/evaluate-all) mount before
 * :id/:releaseId/:gate/:actionId/:alertRef/:ruleKey
 * segments so a literal is never captured as an id.
 * No DELETE exists in this cycle.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is a
 * super_admin, qa, architect, reviewer, security
 * reviewer, incident commander, child-safety
 * officer or ops manager by claim — grant decisions,
 * defect triage/verify/reopen/waive/severity
 * decisions, release approval, commander work,
 * child-safety clearance, postmortem approval, alert
 * rule writes and every audit/stats surface refuse
 * tenant users, so nothing self-approves,
 * self-verifies or self-publishes past a gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * everyone acts as member on the role-verification
 * surface (own grant requests and own verify only);
 * privileged members (owner/admin/staff/teacher)
 * act as developer on the defect and release
 * surfaces, as support on the incident surface and
 * as ops_operator on the alerting surface; a plain
 * member carries no defect/release/incident/alerting
 * role and is refused there. Age band and age class
 * come from the child-safety store per request
 * (adult/minor/unknown and child/teen/adult/
 * unknown); unknown age is never proven adult. No
 * adult, money or ops claim in body or query reaches
 * a module as authority (each route factory
 * overwrites tenant/actor from the host context, and
 * the modules reject claim fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the role-verification authority port
 * (evidenceVerified false, verify always answers
 * granted false with authority_unbound, and no
 * tenant user can decide a grant anyway); the
 * defect verification port (verify-close is refused
 * for tenant developers and answers honest 503
 * VERIFICATION_UNBOUND in the module, the publish
 * gate stays fail-closed on open critical/high or
 * an unregistered scope); the release evidence port
 * (attested gates are never evidence-verified,
 * delivery stays declarative with live false and
 * appliedCount null, approval refuses tenant
 * developers so no rollout starts); the incident
 * notification port (every notification stays
 * not_sent/port_unbound, a child-safety incident is
 * floored to high severity with clearance pending
 * and cannot be resolved or closed by tenant
 * support); the alerting signal and notification
 * ports (health stays unknown with null values, no
 * alert fires on an invented signal, nothing is
 * sent). Every JSON answer from this file carries
 * portsBound.
 */
import { HttpError } from "./errors.js";
import {
  RoleVerificationService, createRoleVerificationRoutes,
  ROLE_VERIFICATION_ROUTES,
} from "../modules/developer/role-verification/index.js";
import {
  DefectListService, createDefectListRoutes,
  DEFECT_LIST_ROUTES,
} from "../modules/developer/defect-list/index.js";
import {
  ReleaseProcessService, createReleaseProcessRoutes,
  RELEASE_PROCESS_ROUTES,
} from "../modules/developer/release-process/index.js";
import {
  IncidentHandlingService, createIncidentHandlingRoutes,
  INCIDENT_HANDLING_ROUTES,
} from "../modules/platform/incident-handling/index.js";
import {
  AlertingService, createAlertingRoutes, ALERTING_ROUTES,
} from "../modules/platform/alerting/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { ROLE_VERIFICATION_ROUTES, DEFECT_LIST_ROUTES,
  RELEASE_PROCESS_ROUTES, INCIDENT_HANDLING_ROUTES,
  ALERTING_ROUTES };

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



export const ROLE_VERIFICATION_ROUTE_PERMISSIONS =
  permissionsFor(ROLE_VERIFICATION_ROUTES);
export const DEFECT_LIST_ROUTE_PERMISSIONS =
  permissionsFor(DEFECT_LIST_ROUTES);
export const RELEASE_PROCESS_ROUTE_PERMISSIONS =
  permissionsFor(RELEASE_PROCESS_ROUTES);
export const INCIDENT_HANDLING_ROUTE_PERMISSIONS =
  permissionsFor(INCIDENT_HANDLING_ROUTES);
export const ALERTING_ROUTE_PERMISSIONS =
  permissionsFor(ALERTING_ROUTES);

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
  // Static segments before :id segments, segment by
  // segment, stable within each class, so incident
  // status/screen (and the other literals) is never
  // captured as an id.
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

export function createRoleVerificationWiring(deps = {}) {
  const bound = typeof deps.authorityVerifier === "function"
    || deps.service?.authorityBound === true;
  return buildWiring({ deps,
    createService: (d) =>
      new RoleVerificationService(optsOf(d)),
    createRoutes: createRoleVerificationRoutes,
    specs: ROLE_VERIFICATION_ROUTES,
    permissions: ROLE_VERIFICATION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      authorityVerifier: bound,
      // Evidence is a reference only, never verified
      // here; with the authority port unbound verify
      // always denies (authority_unbound).
      evidenceVerified: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDefectListWiring(deps = {}) {
  const port = deps.verificationPort
    ?? deps.service?.verificationPort;
  return buildWiring({ deps,
    createService: (d) => new DefectListService(optsOf(d)),
    createRoutes: createDefectListRoutes,
    specs: DEFECT_LIST_ROUTES,
    permissions: DEFECT_LIST_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      verificationPort: Boolean(port &&
        typeof port.verify === "function"),
      // Qa/architect/reviewer/security/super-admin
      // grant absent = denied; triage, verify-close,
      // reopen, waive, severity decisions and
      // audit/stats refuse tenant developers, and the
      // publish gate stays fail-closed.
      qa: false,
      architect: false,
      reviewer: false,
      securityReviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createReleaseProcessWiring(deps = {}) {
  const port = deps.evidencePort ?? deps.service?.evidencePort;
  return buildWiring({ deps,
    createService: (d) =>
      new ReleaseProcessService(optsOf(d)),
    createRoutes: createReleaseProcessRoutes,
    specs: RELEASE_PROCESS_ROUTES,
    permissions: RELEASE_PROCESS_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      evidencePort: Boolean(port &&
        (typeof port === "function" ||
          typeof port.verify === "function")),
      // Delivery is declarative only: live stays false
      // and appliedCount null; reviewer/security/
      // super-admin grant absent = denied, so approval
      // refuses tenant developers and no rollout starts.
      live: false,
      reviewer: false,
      securityReviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createIncidentHandlingWiring(deps = {}) {
  const bound = typeof deps.notificationPort === "function"
    || deps.service?.notificationBound === true;
  return buildWiring({ deps,
    createService: (d) =>
      new IncidentHandlingService(optsOf(d)),
    createRoutes: createIncidentHandlingRoutes,
    specs: INCIDENT_HANDLING_ROUTES,
    permissions: INCIDENT_HANDLING_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      notificationPort: bound,
      // Commander/security/child-safety-officer/
      // super-admin grant absent = denied; triage,
      // clearance, postmortem approval and audit/stats
      // refuse tenant support, notifications stay
      // not_sent, and a child-safety incident keeps
      // its high-severity floor with clearance pending.
      incidentCommander: false,
      securityReviewer: false,
      childSafetyOfficer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createAlertingWiring(deps = {}) {
  const signal = deps.signalPort ?? deps.service?.signalPort;
  const notify = deps.notificationPort
    ?? deps.service?.notificationPort;
  return buildWiring({ deps,
    createService: (d) => new AlertingService(optsOf(d)),
    createRoutes: createAlertingRoutes,
    specs: ALERTING_ROUTES,
    permissions: ALERTING_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      signalPort: typeof signal === "function",
      notificationPort: typeof notify === "function",
      // Ops-manager/super-admin grant absent = denied;
      // rule writes and audit/stats refuse tenant
      // operators, health stays unknown with null
      // values and nothing is sent.
      opsManager: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

/**
 * Steps 816-840 — load test / security audit /
 * privacy / data deletion / data export shared
 * wiring (coordinator merge; all five teams
 * finished with no collision in their own files,
 * module tests 21+20+32+27+28 = 128/128 counted by
 * the coordinator).
 *
 * Spec paths translate to /api/v1: load test 17,
 * security audit 23, privacy 29, data deletion 17,
 * data export 10 — 96 operations, each exactly
 * once; catalog stays 49 (platform already
 * discovered, no phantom module name), router
 * 3057 -> 3153. Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface were counted and are zero, so no
 * family needed a prefix and the old surface is
 * untouched. Inside the new surface exact and
 * pattern collisions are zero and there is exactly
 * one literal/parameter overlap (privacy
 * requests/queue against requests/:id), resolved
 * by mounting literal segments before parameter
 * segments so "queue" is never captured as an id;
 * the same ordering keeps every other literal
 * (plans/screen, runs/screen, purposes/notices/
 * notice/me/consents/screen, requests/screen/ops,
 * jobs/screen, audit/stats) ahead of
 * :planKey/:runKey/:key/:version/:id/:requestId/
 * :exportId segments. Exactly one DELETE exists
 * in this cycle (data-export job deletion).
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is a super_admin,
 * qa, verifier, auditor, privacy_ops, module_owner
 * or ops_observer by claim — capacity approval/
 * conditional-accept/block/revoke, audit scan/
 * check/finding/exception/close, purpose/notice
 * writing and request queue/assign/verify/fulfil,
 * deletion approval/execution/exceptions/ops and
 * export audit/stats all refuse tenant users, so
 * nothing self-approves, self-verifies or
 * self-publishes past a gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin act as tenant_admin on all five
 * surfaces, everyone else is member. Age band and
 * age class come from the child-safety store per
 * request (adult/minor/unknown and
 * child/teen/adult/unknown); unknown age is never
 * proven adult, so the privacy membership carries
 * childAccount true unless the child-safety class
 * is adult — optional consent from a child or
 * unknown-age account stays blocked
 * (CHILD_CONSENT_BLOCKED), guardian consent is
 * never proven here, and legalAdvice stays false.
 * No adult, capacity, secure, legal, deleted,
 * exported or staff claim in body or query reaches
 * a module as authority (each route factory
 * overwrites tenant/actor from the host context,
 * and the modules reject claim fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere,
 * honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the load-test runnerPort (runs stay
 * not_executed/runner_unbound, metrics null,
 * capacity unknown, no capacity claim); the
 * security-audit scannerPort (automated checks
 * stay unknown/port_unbound, secureClaim false,
 * no external audit or certification); the privacy
 * identity/fulfilment/notification ports (identity
 * unknown/port_unbound, nothing fulfilled or sent,
 * legalAdvice false); the data-deletion
 * deletionExecutorPort (execution stays pending,
 * deletionClaim not_deleted, no certificate); the
 * data-export collector/storage/delivery ports
 * (jobs stay pending, download honest 503, no
 * file or link). Every JSON answer from this file
 * carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  LoadTestService, createLoadTestRoutes,
  LOAD_TEST_ROUTES,
} from "../modules/platform/load-test/index.js";
import {
  SecurityAuditService, createSecurityAuditRoutes,
  SECURITY_AUDIT_ROUTES,
} from "../modules/platform/security-audit/index.js";
import {
  PrivacyService, createPrivacyRoutes,
  PRIVACY_ROUTES,
} from "../modules/platform/privacy/index.js";
import {
  DataDeletionService, createDataDeletionRoutes,
  DATA_DELETION_ROUTES,
} from "../modules/platform/data-deletion/index.js";
import {
  DataExportService, createDataExportRoutes,
  DATA_EXPORT_ROUTES,
} from "../modules/platform/data-export/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { LOAD_TEST_ROUTES, SECURITY_AUDIT_ROUTES,
  PRIVACY_ROUTES, DATA_DELETION_ROUTES,
  DATA_EXPORT_ROUTES };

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

export const LOAD_TEST_ROUTE_PERMISSIONS =
  permissionsFor(LOAD_TEST_ROUTES);
export const SECURITY_AUDIT_ROUTE_PERMISSIONS =
  permissionsFor(SECURITY_AUDIT_ROUTES);
export const PRIVACY_ROUTE_PERMISSIONS =
  permissionsFor(PRIVACY_ROUTES);
export const DATA_DELETION_ROUTE_PERMISSIONS =
  permissionsFor(DATA_DELETION_ROUTES);
export const DATA_EXPORT_ROUTE_PERMISSIONS =
  permissionsFor(DATA_EXPORT_ROUTES);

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
      adultAttested: _aa, membership: _mem,
      childAccount: _ca, isChild: _ic,
      capacity: _cap, capacityProven: _cp,
      secureClaim: _sec, externalAudit: _ext,
      legalAdvice: _leg, legalBasisProven: _lbp,
      deleted: _del, deletionClaim: _dc,
      exported: _exp, verified: _ver,
      qa: _qa, auditor: _aud, privacyOps: _po,
      moduleOwner: _mo, opsObserver: _oo,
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
    const role = actor.role ?? "member";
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
        role,
        // Staff grant is never bound here and never
        // minted from a self-claimed identity:
        // super-admin/qa/verifier/auditor/privacy-ops/
        // module-owner/ops-observer power cannot be
        // claimed by a tenant user, so staff work
        // stays denied.
        staffGrant: false,
        // Adult proof only from the child-safety
        // store band; unknown age is not adult.
        adultAttested: ageBand === "adult",
        // Privacy membership is the host-verified
        // tenant membership (resolveActor re-reads
        // it per request), carrying the child-safety
        // age class. Unknown age is never proven
        // adult, so childAccount holds unless the
        // class is adult and optional consent stays
        // blocked for child/unknown-age accounts.
        membership: { tenantId: actor.tenantId,
          actorId: ctx.accountId, role, status: "active",
          ageBand: ageClass === "child" ? "under_13"
            : ageClass === "teen" ? "13_17" : ageBand,
          childAccount: ageClass !== "adult" },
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
  // segment, stable within each class, so privacy
  // requests/queue (and the other literals) is never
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

export function createLoadTestWiring(deps = {}) {
  const runner = deps.runnerPort ?? deps.service?.runnerPort;
  return buildWiring({ deps,
    createService: (d) => new LoadTestService(optsOf(d)),
    createRoutes: createLoadTestRoutes,
    specs: LOAD_TEST_ROUTES,
    permissions: LOAD_TEST_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      runnerPort: typeof runner === "function",
      // Qa/verifier/super-admin grant absent =
      // denied; approval, conditional-accept, block
      // and audit/stats refuse tenant users, runs
      // stay not_executed and capacity unknown.
      qa: false,
      verifier: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSecurityAuditWiring(deps = {}) {
  const scanner = deps.scannerPort ?? deps.service?.scannerPort;
  return buildWiring({ deps,
    createService: (d) => new SecurityAuditService(optsOf(d)),
    createRoutes: createSecurityAuditRoutes,
    specs: SECURITY_AUDIT_ROUTES,
    permissions: SECURITY_AUDIT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      scannerPort: typeof scanner === "function",
      // Auditor/verifier/super-admin grant absent =
      // denied; scan, checks, findings, exception
      // and close refuse tenant users, automated
      // checks stay unknown and secureClaim false.
      auditor: false,
      verifier: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createPrivacyWiring(deps = {}) {
  const identity = deps.identityPort
    ?? deps.service?.identityPort;
  const fulfilment = deps.fulfilmentPort
    ?? deps.service?.fulfilmentPort;
  const notify = deps.notificationPort
    ?? deps.service?.notificationPort;
  return buildWiring({ deps,
    createService: (d) => new PrivacyService(optsOf(d)),
    createRoutes: createPrivacyRoutes,
    specs: PRIVACY_ROUTES,
    permissions: PRIVACY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      identityPort: typeof identity === "function",
      fulfilmentPort: typeof fulfilment === "function",
      notificationPort: typeof notify === "function",
      // Privacy-ops/module-owner/super-admin grant
      // absent = denied; purpose/notice writing and
      // request queue/assign/verify/fulfil refuse
      // tenant users, child/unknown-age optional
      // consent stays blocked, legalAdvice false.
      privacyOps: false,
      moduleOwner: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDataDeletionWiring(deps = {}) {
  const executor = deps.deletionExecutorPort
    ?? deps.service?.deletionExecutorPort;
  return buildWiring({ deps,
    createService: (d) => new DataDeletionService(optsOf(d)),
    createRoutes: createDataDeletionRoutes,
    specs: DATA_DELETION_ROUTES,
    permissions: DATA_DELETION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      deletionExecutorPort: typeof executor === "function",
      // Privacy-ops/super-admin grant absent =
      // denied; approval, execution, exceptions and
      // ops/audit/stats refuse tenant users,
      // execution stays pending and not_deleted.
      privacyOps: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDataExportWiring(deps = {}) {
  const collector = deps.collectorPort
    ?? deps.service?.collectorPort;
  const storage = deps.storagePort ?? deps.service?.storagePort;
  const delivery = deps.deliveryPort
    ?? deps.service?.deliveryPort;
  return buildWiring({ deps,
    createService: (d) => new DataExportService(optsOf(d)),
    createRoutes: createDataExportRoutes,
    specs: DATA_EXPORT_ROUTES,
    permissions: DATA_EXPORT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      collectorPort: typeof collector === "function",
      storagePort: Boolean(storage)
        && typeof storage.put === "function"
        && typeof storage.delete === "function",
      deliveryPort: typeof delivery === "function",
      // Ops-observer/super-admin grant absent =
      // denied; audit/stats refuse tenant users,
      // jobs stay pending and download is honest
      // 503 with no file or link.
      opsObserver: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

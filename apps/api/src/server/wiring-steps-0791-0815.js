/**
 * Steps 791-815 — support desk / proof gate / pilot
 * readiness / pricing test / feedback collection
 * shared wiring (coordinator merge; all five teams
 * finished with no collision in their own files,
 * module tests 28+27+28+25+18 = 126/126 counted by
 * the coordinator).
 *
 * Spec paths translate to /api/v1: support desk 24,
 * proof gate 18, pilot readiness 23, pricing test
 * 15, feedback collection 13 — 93 operations, each
 * exactly once; catalog stays 49 (platform already
 * discovered, no phantom module name), router
 * 2964 -> 3057. Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface were counted and are zero, so no
 * family needed a prefix and the old surface is
 * untouched. Inside the new surface exact and
 * pattern collisions are zero and there is exactly
 * one literal/parameter overlap (feedback
 * items/mine against items/:id), resolved by
 * mounting literal segments before parameter
 * segments so "mine" is never captured as an id;
 * the same ordering keeps every other literal
 * (tickets/articles/screen, gates/screen,
 * cohorts/me/screen, summary/experiments/payments,
 * items/queue/stats/screen, audit/stats) ahead of
 * :id/:slug/:gateKey/:ref segments. No DELETE
 * exists in this cycle (POST and GET only).
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is a super_admin,
 * support_lead, support_agent, verifier, qa,
 * ops_staff, pricing_ops, finance_observer,
 * triage_ops or module_owner by claim — ticket
 * assignment/status/escalation/internal notes,
 * article writing, gate check/pass/block/revoke,
 * cohort creation/invitation/checklist/open/close,
 * experiment creation/start/decision/results,
 * feedback triage/queue/link-duplicate and every
 * audit/stats surface refuse tenant users, so
 * nothing self-approves, self-verifies or
 * self-publishes past a gate. Four-eyes in the
 * proof gate therefore cannot be satisfied by the
 * gate creator or evidence submitter here.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin act as tenant_admin on the support
 * desk, proof gate and feedback surfaces (own-tenant
 * tickets, gate definition, suppressed aggregates)
 * and as read-only observer on pilot readiness;
 * everyone else is member (pilot_member on pilot
 * readiness, own invitations/consent only). On the
 * pricing test everyone is member (buyer): the
 * experiment surfaces are staff work and stay
 * denied. Age band and age class come from the
 * child-safety store per request (adult/minor/
 * unknown and child/teen/adult/unknown); unknown
 * age is never proven adult, so adultAttested is
 * true only on a child-safety adult band and the
 * pricing-test distribution (quote) refuses
 * unknown-age members with ADULT_ONLY — children
 * are never targeted. Feedback membership carries
 * the same child-safety age class, so known child
 * accounts keep the module's child protections.
 * No adult, money, staff, grant or rating claim in
 * body or query reaches a module as authority
 * (each route factory overwrites tenant/actor from
 * the host context, and the modules reject claim
 * fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere,
 * honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the support staff-grant checker,
 * notification port and attachment storage
 * (notification not_sent, attachments not_stored
 * and download 503, rating null until a requester
 * rates); the proof-gate evidenceVerifierPort
 * (evidence stays unverified/port_unbound, the
 * gate is fail-closed and nothing passes or
 * releases); the pilot evidence port (checklist
 * passed claims stay unknown, readiness not_ready,
 * realPilotProven false, pilot 0); the pricing
 * staff-grant and payment ports (experiment work
 * denied, checkout payment pending/port_unbound
 * and never paid, no settled revenue); the
 * feedback notification port (not_sent/port_unbound,
 * k=5 suppression with count null below five
 * distinct reporters, rating null). Every JSON
 * answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  SupportDeskService, createSupportDeskRoutes,
  SUPPORT_DESK_ROUTES,
} from "../modules/platform/support-desk/index.js";
import {
  ProofGateService, createProofGateRoutes,
  PROOF_GATE_ROUTES,
} from "../modules/platform/proof-gate/index.js";
import {
  PilotReadinessService, createPilotReadinessRoutes,
  PILOT_READINESS_ROUTES,
} from "../modules/platform/pilot-readiness/index.js";
import {
  PricingTestService, createPricingTestRoutes,
  PRICING_TEST_ROUTES,
} from "../modules/platform/pricing-test/index.js";
import {
  FeedbackCollectionService,
  createFeedbackCollectionRoutes,
  FEEDBACK_COLLECTION_ROUTES,
} from "../modules/platform/feedback-collection/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { SUPPORT_DESK_ROUTES, PROOF_GATE_ROUTES,
  PILOT_READINESS_ROUTES, PRICING_TEST_ROUTES,
  FEEDBACK_COLLECTION_ROUTES };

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

export const SUPPORT_DESK_ROUTE_PERMISSIONS =
  permissionsFor(SUPPORT_DESK_ROUTES);
export const PROOF_GATE_ROUTE_PERMISSIONS =
  permissionsFor(PROOF_GATE_ROUTES);
export const PILOT_READINESS_ROUTE_PERMISSIONS =
  permissionsFor(PILOT_READINESS_ROUTES);
export const PRICING_TEST_ROUTE_PERMISSIONS =
  permissionsFor(PRICING_TEST_ROUTES);
export const FEEDBACK_COLLECTION_ROUTE_PERMISSIONS =
  permissionsFor(FEEDBACK_COLLECTION_ROUTES);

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
      childAccount: _ca, isChild: _ic, rating: _rating,
      paid: _paid, settled: _settled, verified: _verified,
      evidenceVerified: _ev, realPilotProven: _rpp,
      notification: _notif, supportAgent: _sa,
      supportLead: _sl, verifier: _ver, pricingOps: _po,
      triageOps: _to, moduleOwner: _mo,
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
        // super-admin/support/verifier/qa/ops/pricing/
        // triage power cannot be claimed by a tenant
        // user, so staff work stays denied.
        staffGrant: false,
        // Adult proof only from the child-safety
        // store band; unknown age is not adult, so
        // pricing-test distribution stays blocked.
        adultAttested: ageBand === "adult",
        // Feedback membership is the host-verified
        // tenant membership (resolveActor re-reads
        // it per request), carrying the child-safety
        // age class for child protections.
        membership: { tenantId: actor.tenantId,
          actorId: ctx.accountId, role, status: "active",
          ageBand: ageClass === "child" ? "under_13"
            : ageClass === "teen" ? "13_17" : ageBand,
          childAccount: ageClass === "child"
            || ageClass === "teen" },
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
  // segment, stable within each class, so feedback
  // items/mine (and the other literals) is never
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

export function createSupportDeskWiring(deps = {}) {
  const checker = deps.staffGrantChecker
    ?? deps.service?.staffGrantChecker;
  const notify = deps.notificationPort
    ?? deps.service?.notificationPort;
  const storage = deps.attachmentStorage
    ?? deps.service?.attachmentStorage;
  return buildWiring({ deps,
    createService: (d) => new SupportDeskService(optsOf(d)),
    createRoutes: createSupportDeskRoutes,
    specs: SUPPORT_DESK_ROUTES,
    permissions: SUPPORT_DESK_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      staffGrantChecker: typeof checker === "function",
      notificationPort: Boolean(notify),
      attachmentStorage: Boolean(storage),
      // Support-lead/agent/super-admin grant absent =
      // denied; assignment, status, escalation,
      // internal notes, article writing and
      // audit/stats refuse tenant users, notification
      // stays not_sent and attachments not_stored.
      supportLead: false,
      supportAgent: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createProofGateWiring(deps = {}) {
  const port = deps.evidenceVerifierPort
    ?? deps.service?.evidenceVerifierPort;
  return buildWiring({ deps,
    createService: (d) => new ProofGateService(optsOf(d)),
    createRoutes: createProofGateRoutes,
    specs: PROOF_GATE_ROUTES,
    permissions: PROOF_GATE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      evidenceVerifierPort: typeof port === "function",
      // Verifier/qa/super-admin grant absent = denied
      // (four-eyes cannot be self-satisfied); with
      // the verifier port unbound evidence stays
      // unverified/port_unbound and the gate is
      // fail-closed — nothing passes or releases.
      verifier: false,
      qa: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createPilotReadinessWiring(deps = {}) {
  const port = deps.evidencePort ?? deps.service?.evidencePort;
  return buildWiring({ deps,
    createService: (d) => new PilotReadinessService(optsOf(d)),
    createRoutes: createPilotReadinessRoutes,
    specs: PILOT_READINESS_ROUTES,
    permissions: PILOT_READINESS_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      evidencePort: typeof port?.verify === "function",
      // Ops-staff/super-admin grant absent = denied;
      // cohort creation, invitation, checklist and
      // open/close refuse tenant users, checklist
      // passed claims stay unknown without the
      // evidence port, readiness stays not_ready and
      // no real pilot is proven (pilot 0).
      opsStaff: false,
      superAdmin: false,
      staffGrant: false,
      realPilotProven: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createPricingTestWiring(deps = {}) {
  const grant = deps.staffGrantPort
    ?? deps.service?.staffGrantPort;
  const payment = deps.paymentPort ?? deps.service?.paymentPort;
  const secret = deps.quoteSecret ?? deps.service?.quoteSecret;
  return buildWiring({ deps,
    createService: (d) => new PricingTestService(optsOf(d)),
    createRoutes: createPricingTestRoutes,
    specs: PRICING_TEST_ROUTES,
    permissions: PRICING_TEST_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      staffGrantPort: typeof grant === "function",
      paymentPort: typeof payment === "function",
      quoteSecretBound: typeof secret === "string"
        && secret.length >= 16,
      // Pricing-ops/finance-observer/super-admin
      // grant absent = denied; experiment creation,
      // start, decision, results and audit/stats
      // refuse tenant users, unknown age is not
      // adult proof so distribution is blocked, and
      // checkout stays pending — never paid.
      pricingOps: false,
      financeObserver: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createFeedbackCollectionWiring(deps = {}) {
  const notify = deps.notificationPort
    ?? deps.service?.notificationPort;
  return buildWiring({ deps,
    createService: (d) =>
      new FeedbackCollectionService(optsOf(d)),
    createRoutes: createFeedbackCollectionRoutes,
    specs: FEEDBACK_COLLECTION_ROUTES,
    permissions: FEEDBACK_COLLECTION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      notificationPort: typeof notify === "function",
      // Triage-ops/module-owner/super-admin grant
      // absent = denied; queue, triage,
      // link-duplicate and audit refuse tenant
      // users, notification stays not_sent, k=5
      // suppression holds and rating stays null.
      triageOps: false,
      moduleOwner: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

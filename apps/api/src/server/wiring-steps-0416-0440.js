/**
 * Steps 416-440 — earning ledger / creator payout / review /
 * freelance work / proposal shared wiring (coordinator merge;
 * all five teams finished with no collision, module tests
 * 33+42+30+36+19 = 160/160 counted by the coordinator).
 *
 * Spec paths translate to /api/v1: earning ledger 18, creator
 * payout 21, review 24, freelance work 24, proposal 13 — 100
 * operations, each exactly once; catalog stays 49
 * (earning/creator/freelance already discovered), router
 * 1657 -> 1757. DELETE is review withdraw / response
 * withdraw / helpful unvote only; no money, review-history or
 * job record is hard-deleted. Routes mount static segments
 * before :id segments (payout screen, review mine, job
 * search) so a literal segment is never captured as an id;
 * wiring.js additionally registers freelance work + proposal
 * after the marketplace modules so GET /api/v1/jobs/:id can
 * never shadow the jobs board/employers/my-* literals.
 *
 * Gates (existing catalog codes only, no new RBAC code; gate
 * necessary not sufficient, each module re-checks its own
 * table per request): all five tenant surfaces use
 * tenant.resource.read. Platform ops read-all is not bound
 * over tenant routes, so ops never sees tenant data here and
 * no tenant user is platform ops: earning-ledger ops routes
 * (adjustments/reconcile/audit) and its internal posting
 * routes (ledger_system), and review purchase-refunded
 * (system), refuse every signed-in user — money is never
 * posted, adjusted or marked refunded by a user claim.
 * Creator-payout and freelance-work follow their own module
 * tables inside the tenant (institution_admin/owner act as
 * payout ops; owner moderates others' jobs, self-moderation
 * refused in the module). Review moderator /
 * review_moderator is not bound to self-registered accounts,
 * so the moderation queue refuses tenant users until a real
 * moderator grant exists.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js): owner/admin
 * keep their names, manager->staff, member->student,
 * viewer->guardian, and a manager with real teacher proof
 * acts as teacher (steps 241-265 rule). Per-module mapping
 * in wiring.js: earning ledger admin->institution_admin,
 * owner keeps the name, everyone else creator (own ledger
 * only); creator payout admin->institution_admin, owner
 * keeps the name, everyone else creator, with age claims
 * bound from the child-safety store (unknown age never
 * invented); review admin->institution_admin, owner keeps
 * the name, staff/teacher->creator, student/guardian keep
 * their names; freelance work admin->institution_admin,
 * owner keeps the name, everyone else client, and
 * adultVerified only when the child-safety store records an
 * age of 18+ (unknown age is not adult verification, so
 * publishing stays honestly blocked); proposal uses the
 * session account id only. body/query role/tenant claims
 * are stripped.
 *
 * Ports bound by wiring.js to real existing stores (every
 * number counted from recorded rows, never invented):
 * earning-ledger/creator-payout/review/freelance-work audit
 * sinks to the per-tenant audit chain (fail-closed inside
 * each module; review/freelance undotted actions namespaced
 * review./freelance.); proposal jobPort to the freelance-
 * work store (recorded client is the job owner, recorded
 * budget/deadline/currency; only a published job is open);
 * freelance-work proposalStats counted through the proposal
 * service's own participant list for the job owner (live
 * proposals only); creator-profile review summary (steps
 * 406-410 port) to published review rows for that seller
 * (counted, average null when none).
 *
 * Honestly unbound by default: creator-payout identity/KYC,
 * ledger hold and licensed provider (method add and payout
 * request answer honest 503 KYC_UNAVAILABLE, balance is
 * null-unknown, dispatch can never mark anything paid);
 * review purchase verification and reputation (review
 * creation honest 503 PURCHASE_VERIFICATION_UNAVAILABLE,
 * aggregate count 0 / average null, reputation outbox stays
 * pending); freelance-work payment verification, escrow,
 * completion and proposer consent (publish/start/complete
 * honest 503, job stays draft, never escrow-funded or
 * hired); proposal escrow, reputation and portfolio
 * (acceptance honest 503 ESCROW_UNAVAILABLE, no contract,
 * reputation null, proof labelled unverified_no_port).
 * Proposal audit is internal append-only (no auditSink port
 * in the module), so auditChain is false there. Every JSON
 * answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  EarningLedgerService, createEarningLedgerRoutes,
  EARNING_LEDGER_ROUTES,
} from "../modules/earning/earning-ledger/index.js";
import {
  CreatorPayoutService, createCreatorPayoutRoutes,
  CREATOR_PAYOUT_ROUTES,
} from "../modules/creator/creator-payout/index.js";
import {
  ReviewService, createReviewRoutes, REVIEW_ROUTES,
} from "../modules/creator/review/index.js";
import {
  FreelanceWorkService, createFreelanceWorkRoutes,
  FREELANCE_WORK_ROUTES,
} from "../modules/freelance/freelance-work/index.js";
import {
  createProposalService, createProposalRoutes, ERROR_TEXT,
} from "../modules/freelance/proposal/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

// The proposal module exports no route list; these are its
// handler's exact spec paths (routes.js), counted 13.
export const PROPOSAL_ROUTES = Object.freeze([
  "POST /api/jobs/{id}/proposals",
  "GET /api/jobs/{id}/proposals",
  "GET /api/jobs/{id}/proposals/compare",
  "GET /api/proposals/write-screen",
  "GET /api/proposals/{id}",
  "GET /api/proposals/{id}/accept-screen",
  "POST /api/proposals/{id}/revise",
  "POST /api/proposals/{id}/discuss",
  "POST /api/proposals/{id}/counter",
  "POST /api/proposals/{id}/counter/respond",
  "POST /api/proposals/{id}/accept",
  "POST /api/proposals/{id}/withdraw",
  "POST /api/proposals/{id}/reject",
]);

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

export const EARNING_LEDGER_ROUTE_PERMISSIONS =
  permissionsFor(EARNING_LEDGER_ROUTES);
export const CREATOR_PAYOUT_ROUTE_PERMISSIONS =
  permissionsFor(CREATOR_PAYOUT_ROUTES);
export const REVIEW_ROUTE_PERMISSIONS =
  permissionsFor(REVIEW_ROUTES);
export const FREELANCE_WORK_ROUTE_PERMISSIONS =
  permissionsFor(FREELANCE_WORK_ROUTES);
export const PROPOSAL_ROUTE_PERMISSIONS =
  permissionsFor(PROPOSAL_ROUTES);

function buildWiring({ deps, createService, createRoutes, specs,
  permissions, portsBound, defaultRole = "creator",
  proposalContext = false }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath.replace(/\{([A-Za-z]+)\}/g,
      (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ownerId: _o, accountId: _a,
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
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    const body = { ...(ctx.body ?? {}) };
    delete body.role;
    delete body.tenantId;
    delete body.actorId;
    const res = proposalContext
      ? await handle({ method, path, body,
          context: { tenantId: actor.tenantId,
            actorId: ctx.accountId, locale: cleanQuery.locale } })
      : await handle({ method, path, actor,
          tenantId: actor.tenantId ?? null, body,
          query: cleanQuery,
          headers: { "x-device-token": ctx.headers?.["x-device-token"] } });
    if (res.status >= 400 && res.body?.error && !res.body?.data) {
      const err = res.body?.error;
      if (err && typeof err === "object") {
        // Proposal errors carry a single-locale message string;
        // restore the module's bn/en pair so neither is lost.
        if (typeof err.message === "string" &&
            ERROR_TEXT[err.code])
          err.message = { ...ERROR_TEXT[err.code] };
        if (err.detail !== undefined && err.details === undefined)
          err.details = err.detail;
      }
      throw migrationHttpError(res);
    }
    const headers = res.headers
      ? { ...res.headers,
          ...(res.headers.location
            ? { location: String(res.headers.location)
                .replace(/^\/api\//, "/api/v1/") } : {}) }
      : undefined;
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body))
      return { status: res.status, headers,
        body: { ...res.body, portsBound } };
    return { status: res.status, headers, body: res.body };
  };
  // Static segments before :id segments, stable within each
  // class, so /me/payouts/screen, /reviews/mine and
  // /jobs/search are never captured as an id.
  const paramCount = (spec) =>
    (translate(spec).livePath.match(/:/g) ?? []).length;
  const ordered = [...specs].sort(
    (a, b) => paramCount(a) - paramCount(b));
  const routes = ordered.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);
const auditBound = (deps) =>
  typeof (deps.auditSink ?? deps.service?.auditSink) === "function";

export function createEarningLedgerWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new EarningLedgerService(opts);
    },
    createRoutes: createEarningLedgerRoutes,
    specs: EARNING_LEDGER_ROUTES,
    permissions: EARNING_LEDGER_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: auditBound(deps),
      // Internal posting is ledger_system-only and ops routes
      // need platform ops; neither is bound to a tenant user.
      userPosting: false,
      opsSurface: false,
    }) });
}

export function createCreatorPayoutWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new CreatorPayoutService(opts);
    },
    createRoutes: createCreatorPayoutRoutes,
    specs: CREATOR_PAYOUT_ROUTES,
    permissions: CREATOR_PAYOUT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: auditBound(deps),
      identity: bound(deps, "identity"),
      ledger: bound(deps, "ledger"),
      provider: bound(deps, "provider"),
      notifier: bound(deps, "notifier"),
    }) });
}

export function createReviewWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new ReviewService(opts);
    },
    createRoutes: createReviewRoutes,
    specs: REVIEW_ROUTES,
    permissions: REVIEW_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: auditBound(deps),
      purchasePort: bound(deps, "purchasePort") ||
        bound(deps, "entitlements"),
      reputationPort: bound(deps, "reputationPort"),
      // review_moderator is not bound to self-registered
      // accounts; moderation refuses tenant users.
      moderatorGrant: false,
    }) });
}

export function createFreelanceWorkWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new FreelanceWorkService(opts);
    },
    createRoutes: createFreelanceWorkRoutes,
    specs: FREELANCE_WORK_ROUTES,
    permissions: FREELANCE_WORK_ROUTE_PERMISSIONS,
    defaultRole: "client",
    portsBound: Object.freeze({
      audit: auditBound(deps),
      paymentVerification: bound(deps, "paymentVerification"),
      escrow: bound(deps, "escrow"),
      completion: bound(deps, "completion"),
      proposalStats: bound(deps, "proposalStats"),
      proposerConsent: bound(deps, "proposerConsent"),
    }) });
}

export function createProposalWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createProposalService(opts);
    },
    createRoutes: createProposalRoutes,
    specs: PROPOSAL_ROUTES,
    permissions: PROPOSAL_ROUTE_PERMISSIONS,
    proposalContext: true,
    portsBound: Object.freeze({
      jobPort: bound(deps, "jobPort"),
      escrowPort: bound(deps, "escrowPort"),
      reputationPort: bound(deps, "reputationPort"),
      portfolioPort: bound(deps, "portfolioPort"),
      internalAudit: true,
      auditChain: false,
    }) });
}

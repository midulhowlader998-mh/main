/**
 * Steps 441-465 — escrow status / dispute / reputation link /
 * portfolio items / personal project shared wiring
 * (coordinator merge; all five teams finished with no
 * collision, module tests 30+36+30+22+21 = 139/139 counted
 * by the coordinator).
 *
 * Spec paths translate to /api/v1: escrow status 20, dispute
 * 20, reputation link 17, portfolio items 19, personal
 * project 20 — 96 operations, each exactly once; catalog
 * stays 49 (freelance/reputation/portfolio already
 * discovered), router 1757 -> 1853. One collision: the
 * reputation-link ingest spec POST /api/reputation/events
 * is already the live reputation-core route, so the link
 * ingest mounts at POST /api/v1/reputation/link/events and
 * the live route stays intact (steps 166-190 precedent).
 * The portfolio-reports spec paths would also collide in
 * OpenAPI operationIds with the live portfolio/reports
 * routes (hyphen and slash both normalise to underscore),
 * so they mount under /api/v1/portfolio-item-reports;
 * every other spec path translates unchanged. DELETE is
 * personal-project delete / share revoke / link revoke
 * only; no money, dispute, reputation or portfolio history
 * is hard-deleted. Routes mount static segments before :id
 * segments (escrow ops overview, reputation me/compare/
 * flagged, portfolio reorder, project list-screen/
 * shared-link) so a literal segment is never captured as
 * an id.
 *
 * Gates (existing catalog codes only, no new RBAC code; gate
 * necessary not sufficient, each module re-checks its own
 * table per request): all five tenant surfaces use
 * tenant.resource.read. Platform ops read-all is not bound
 * over tenant routes, so no tenant user is escrow/dispute
 * ops, a dispute mediator/decider, a reputation moderator/
 * ingestor or a portfolio moderator: actorRole is "member"
 * and isModerator/isOps are false for every tenant user
 * until a real staff/moderator grant exists. Escrow ops
 * overview and dispute-resolution approval, dispute
 * decider assignment / appeal-window close / execution,
 * reputation ingestion / flag moderation / appeal decision
 * / formula switch and portfolio report resolution /
 * moderation restore therefore refuse tenant users — money
 * and reputation are never moved or judged by a user claim.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js); body/query
 * role/tenant claims never reach a module as authority
 * (each route factory overwrites tenant/actor from the
 * host context, and reputation-link forwards fake
 * score/identity fields only so the service rejects them).
 * Portfolio item creation overrides any body creatorSlug
 * with the actor's recorded creator-profile slug
 * (wiring.js resolveCreatorSlug); no recorded slug is an
 * honest 409, never a squatted or impersonated slug.
 *
 * Ports bound by wiring.js to real existing stores (every
 * number counted from recorded rows, never invented):
 * reputation-link audit sink to the per-tenant audit chain
 * (fail-closed inside the module; undotted actions
 * namespaced reputation_link.) and its slugPort to the
 * creator-profile store (published profiles only, recorded
 * owner is the subject; no profile is an honest 404, score
 * null / state new when no event is counted); personal-
 * project userDirectory to real tenant membership (a share
 * recipient must be a recorded member of the same tenant).
 * Escrow, dispute, portfolio-items and personal-project
 * audits are internal append-only (no auditSink port in
 * those modules), so auditChain is false there.
 *
 * Honestly unbound by default: escrow contract and provider
 * ports (creation honest 503 CONTRACT_UNAVAILABLE, list
 * counted-empty, nothing is ever held/released/refunded);
 * dispute contract, escrow freeze/settle/unfreeze and
 * evidence scan ports (opening honest 503, list
 * counted-empty, a decision could never read paid);
 * reputation-link source verification (ingestion refuses
 * tenant users and would answer honest 503, score null,
 * never invented); portfolio file and verified-work ports
 * (platform-completed claim and media honest 503, badge
 * null, self-declared work labelled as such); personal-
 * project file scanner (attachment scanStatus
 * unverified_no_port, downloadAllowed false). Every JSON
 * answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  createEscrowStatusService, createEscrowStatusRoutes,
  ERROR_TEXT as ESCROW_ERROR_TEXT,
} from "../modules/freelance/escrow-status/index.js";
import {
  createDisputeService, createDisputeRoutes,
  ERROR_TEXT as DISPUTE_ERROR_TEXT,
} from "../modules/freelance/dispute/index.js";
import {
  ReputationLinkService, createReputationLinkRoutes,
  REPUTATION_LINK_ROUTES,
} from "../modules/reputation/reputation-link/index.js";
import {
  createPortfolioItemService, createPortfolioItemRoutes,
  ERROR_TEXT as PORTFOLIO_ERROR_TEXT,
} from "../modules/portfolio/portfolio-items/index.js";
import {
  createPersonalProjectService, createPersonalProjectRoutes,
  ERROR_TEXT as PROJECT_ERROR_TEXT,
} from "../modules/portfolio/personal-project/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

// These modules export no route list; these are their
// handlers' exact spec paths (routes.js), counted
// 20 + 20 + 19 + 20. Reputation link exports its own list.
export const ESCROW_STATUS_ROUTES = Object.freeze([
  "POST /api/escrow",
  "GET /api/escrow",
  "GET /api/escrow/ops/overview",
  "GET /api/escrow/{id}",
  "GET /api/escrow/{id}/screen",
  "GET /api/escrow/{id}/audit",
  "GET /api/escrow/{id}/ledger",
  "POST /api/escrow/{id}/fund",
  "POST /api/escrow/{id}/release",
  "POST /api/escrow/{id}/refund",
  "POST /api/escrow/{id}/milestones/{mid}/deliver",
  "POST /api/escrow/{id}/milestones/{mid}/approve",
  "POST /api/escrow/{id}/milestones/{mid}/refund-consent",
  "POST /api/escrow/{id}/milestones/{mid}/dispute",
  "POST /api/escrow/{id}/milestones/{mid}/dispute/resolve-propose",
  "POST /api/escrow/{id}/milestones/{mid}/dispute/resolve-approve",
  "POST /api/escrow/{id}/split/propose",
  "POST /api/escrow/{id}/split/respond",
  "POST /api/escrow/{id}/cancel",
  "POST /api/escrow/{id}/sync",
]);

export const DISPUTE_ROUTES = Object.freeze([
  "POST /api/disputes",
  "GET /api/disputes",
  "GET /api/disputes/{id}",
  "GET /api/disputes/{id}/review-screen",
  "GET /api/disputes/{id}/decision-screen",
  "POST /api/disputes/{id}/respond",
  "POST /api/disputes/{id}/evidence",
  "POST /api/disputes/{id}/assign-decider",
  "POST /api/disputes/{id}/review",
  "POST /api/disputes/{id}/reopen-evidence",
  "POST /api/disputes/{id}/decide",
  "POST /api/disputes/{id}/acknowledge",
  "POST /api/disputes/{id}/close-appeal-window",
  "POST /api/disputes/{id}/execute",
  "POST /api/disputes/{id}/appeal",
  "POST /api/disputes/{id}/assign-appeal-decider",
  "POST /api/disputes/{id}/decide-appeal",
  "POST /api/disputes/{id}/settlement",
  "POST /api/disputes/{id}/settlement/respond",
  "POST /api/disputes/{id}/withdraw",
]);

export const PORTFOLIO_ITEM_ROUTES = Object.freeze([
  "POST /api/me/portfolio",
  "GET /api/me/portfolio",
  "POST /api/me/portfolio/reorder",
  "GET /api/creators/{slug}/portfolio",
  "GET /api/portfolio-items/{id}",
  "PATCH /api/portfolio-items/{id}",
  "POST /api/portfolio-items/{id}/publish",
  "POST /api/portfolio-items/{id}/hide",
  "POST /api/portfolio-items/{id}/archive",
  "POST /api/portfolio-items/{id}/media",
  "POST /api/portfolio-items/{id}/media/{mediaId}/remove",
  "GET /api/portfolio-items/{id}/media/{mediaId}/access",
  "POST /api/portfolio-items/{id}/report",
  "POST /api/portfolio-reports/{id}/withdraw",
  "POST /api/portfolio-reports/{id}/resolve",
  "POST /api/portfolio-items/{id}/moderation/restore",
  "POST /api/portfolio-items/{id}/moderation/clear-rights",
  "GET /api/portfolio-reports",
  "GET /api/portfolio-audit",
]);

export const PERSONAL_PROJECT_ROUTES = Object.freeze([
  "POST /api/me/projects",
  "GET /api/me/projects",
  "GET /api/me/projects/list-screen",
  "POST /api/me/projects/shared-link/access",
  "GET /api/me/projects/{id}",
  "GET /api/me/projects/{id}/detail-screen",
  "GET /api/me/projects/{id}/share-screen",
  "GET /api/me/projects/{id}/export",
  "GET /api/me/projects/{id}/audit",
  "PATCH /api/me/projects/{id}",
  "DELETE /api/me/projects/{id}",
  "POST /api/me/projects/{id}/restore",
  "POST /api/me/projects/{id}/purge",
  "POST /api/me/projects/{id}/tasks",
  "PATCH /api/me/projects/{id}/tasks/{taskId}",
  "POST /api/me/projects/{id}/attachments",
  "POST /api/me/projects/{id}/share",
  "DELETE /api/me/projects/{id}/share/{recipientId}",
  "POST /api/me/projects/{id}/link",
  "DELETE /api/me/projects/{id}/link",
]);

// Live-path override for the one spec path that collides
// with a live route (see header): reputation-core owns
// POST /api/v1/reputation/events.
const LIVE_OVERRIDES = Object.freeze({
  "POST /api/reputation/events":
    "/api/v1/reputation/link/events",
  "POST /api/portfolio-reports/{id}/withdraw":
    "/api/v1/portfolio-item-reports/:id/withdraw",
  "POST /api/portfolio-reports/{id}/resolve":
    "/api/v1/portfolio-item-reports/:id/resolve",
  "GET /api/portfolio-reports":
    "/api/v1/portfolio-item-reports",
});

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  const livePath = LIVE_OVERRIDES[spec]
    ?? specPath.replace(/^\/api\//, "/api/v1/")
      .replace(/\{([A-Za-z]+)\}/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, "tenant.resource.read"];
  })));
}

export const ESCROW_STATUS_ROUTE_PERMISSIONS =
  permissionsFor(ESCROW_STATUS_ROUTES);
export const DISPUTE_ROUTE_PERMISSIONS =
  permissionsFor(DISPUTE_ROUTES);
export const REPUTATION_LINK_ROUTE_PERMISSIONS =
  permissionsFor(REPUTATION_LINK_ROUTES);
export const PORTFOLIO_ITEM_ROUTE_PERMISSIONS =
  permissionsFor(PORTFOLIO_ITEM_ROUTES);
export const PERSONAL_PROJECT_ROUTE_PERMISSIONS =
  permissionsFor(PERSONAL_PROJECT_ROUTES);

function buildWiring({ deps, createService, createRoutes, specs,
  permissions, portsBound, actorContext = false,
  errorText = null, prepareBody = null }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath.replace(/\{([A-Za-z]+)\}/g,
      (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ownerId: _o, accountId: _a,
      actorId: _ai, ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, id: ctx.accountId,
          userId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "member", classIds: [], isOps: false };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    let body = { ...(ctx.body ?? {}) };
    if (prepareBody)
      body = await prepareBody({ ctx, actor, method, specPath,
        body, query: cleanQuery });
    const res = actorContext
      ? await handle({ method, path, body, query: cleanQuery,
          actor: { tenantId: actor.tenantId,
            userId: ctx.accountId, role: actor.role ?? "member",
            isOps: actor.isOps === true } })
      : await handle({ method, path, body,
          context: { tenantId: actor.tenantId,
            actorId: ctx.accountId,
            actorRole: actor.role ?? "member",
            isModerator: actor.isModerator === true,
            locale: cleanQuery.locale } });
    if (res.status >= 400 && res.body?.error && !res.body?.data) {
      const err = res.body.error;
      if (err && typeof err === "object") {
        // Context modules carry a single-locale message
        // string; restore the module's bn/en pair so
        // neither is lost.
        if (typeof err.message === "string" &&
            errorText?.[err.code])
          err.message = { ...errorText[err.code] };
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
  // class, so /escrow/ops/overview, /reputation/me,
  // /me/portfolio/reorder and /me/projects/list-screen are
  // never captured as an id.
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

export function createEscrowStatusWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createEscrowStatusService(opts);
    },
    createRoutes: createEscrowStatusRoutes,
    specs: ESCROW_STATUS_ROUTES,
    permissions: ESCROW_STATUS_ROUTE_PERMISSIONS,
    errorText: ESCROW_ERROR_TEXT,
    portsBound: Object.freeze({
      contractPort: bound(deps, "contractPort"),
      providerPort: bound(deps, "providerPort"),
      // Escrow ops is not bound to tenant users; the ops
      // overview and dispute-resolution approval refuse them.
      opsSurface: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDisputeWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createDisputeService(opts);
    },
    createRoutes: createDisputeRoutes,
    specs: DISPUTE_ROUTES,
    permissions: DISPUTE_ROUTE_PERMISSIONS,
    errorText: DISPUTE_ERROR_TEXT,
    portsBound: Object.freeze({
      contractPort: bound(deps, "contractPort"),
      escrowPort: bound(deps, "escrowPort"),
      scanPort: bound(deps, "scanPort"),
      // Dispute ops/mediator is not bound to tenant users;
      // decider assignment and execution refuse them.
      opsSurface: false,
      mediatorGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createReputationLinkWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new ReputationLinkService(opts);
    },
    createRoutes: createReputationLinkRoutes,
    specs: REPUTATION_LINK_ROUTES,
    permissions: REPUTATION_LINK_ROUTE_PERMISSIONS,
    actorContext: true,
    portsBound: Object.freeze({
      audit: auditBound(deps),
      sourcePort: bound(deps, "sourcePort"),
      slugPort: bound(deps, "slugPort"),
      // Reputation moderator/ingestor is not bound to
      // tenant users; ingestion and moderation refuse them.
      moderatorGrant: false,
      ingestorGrant: false,
    }) });
}

export function createPortfolioItemWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r,
        resolveCreatorSlug: _slug, ...opts } = d;
      return createPortfolioItemService(opts);
    },
    createRoutes: createPortfolioItemRoutes,
    specs: PORTFOLIO_ITEM_ROUTES,
    permissions: PORTFOLIO_ITEM_ROUTE_PERMISSIONS,
    errorText: PORTFOLIO_ERROR_TEXT,
    // Item creation carries the actor's recorded creator
    // slug only; a body slug is overwritten, and no recorded
    // slug is an honest refusal, never impersonation.
    prepareBody: async ({ ctx, actor, method, specPath, body }) => {
      if (method !== "POST" || specPath !== "/api/me/portfolio")
        return body;
      const slug = typeof deps.resolveCreatorSlug === "function"
        ? await deps.resolveCreatorSlug(ctx, actor) : null;
      if (!slug)
        throw new HttpError(409, "CREATOR_PROFILE_REQUIRED",
          "create a creator profile with a slug before adding portfolio items",
          "পোর্টফোলিও যোগের আগে slug-সহ ক্রিয়েটর প্রোফাইল তৈরি করুন",
          { reason: "creator_profile_required" });
      return { ...body, creatorSlug: slug };
    },
    portsBound: Object.freeze({
      filePort: bound(deps, "filePort"),
      verifiedWorkPort: bound(deps, "verifiedWorkPort"),
      creatorSlug: typeof deps.resolveCreatorSlug === "function",
      // Portfolio moderator is not bound to tenant users;
      // report resolution and moderation refuse them.
      moderatorGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createPersonalProjectWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createPersonalProjectService(opts);
    },
    createRoutes: createPersonalProjectRoutes,
    specs: PERSONAL_PROJECT_ROUTES,
    permissions: PERSONAL_PROJECT_ROUTE_PERMISSIONS,
    errorText: PROJECT_ERROR_TEXT,
    // The module reads list filters from the body; forward
    // only those two query fields, nothing else.
    prepareBody: ({ method, specPath, body, query }) => {
      if (method !== "GET" || specPath !== "/api/me/projects")
        return body;
      return { ...body,
        ...(query.status !== undefined
          ? { status: query.status } : {}),
        ...(query.query !== undefined
          ? { query: query.query } : {}) };
    },
    portsBound: Object.freeze({
      userDirectory: bound(deps, "userDirectory"),
      fileScanner: bound(deps, "fileScanner"),
      internalAudit: true,
      auditChain: false,
    }) });
}

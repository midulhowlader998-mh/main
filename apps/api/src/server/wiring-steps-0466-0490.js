/**
 * Steps 466-490 — affiliate / coupon / bundle / community
 * group / forum shared wiring (coordinator merge; all five
 * teams finished with no collision, module tests
 * 20+23+34+30+24 = 131/131 counted by the coordinator).
 *
 * Spec paths translate to /api/v1: affiliate 17, coupon 9,
 * bundle 22, community group 10, forum 29 — 87 operations,
 * each exactly once; catalog stays 49 (earning/shop/
 * community already discovered), router 1853 -> 1940. One
 * collision family: the community-group spec paths
 * /api/v1/community/groups... are already the live
 * community module's routes (create/list/join/leave/posts/
 * members), so the member-chosen group surface mounts
 * under /api/v1/community/member-groups and every live
 * community route stays intact (steps 441-465 precedent).
 * Every other spec path translates unchanged. DELETE is
 * affiliate-link disable (a state change, history kept),
 * forum topic delete and forum reply delete (tombstones
 * inside the module) only; no money, coupon, bundle or
 * group history is hard-deleted. Routes mount static
 * segments before :id segments (affiliate list-screen,
 * coupon audit/screen, bundle mine/library/ledger/audit,
 * forum categories/screen, topics/search/suggest-similar,
 * moderation/*) so a literal segment is never captured
 * as an id.
 *
 * Gates (existing catalog codes only, no new RBAC code;
 * gate necessary not sufficient, each module re-checks its
 * own table per request): all five tenant surfaces use
 * tenant.resource.read. The bundle module's proposed
 * internal codes are NOT catalog codes and are never
 * granted as such: shop.audit.read maps to the existing
 * tenant.audit.read, and shop.bundle.dispute.resolve /
 * shop.bundle.entitlement.moderate map to the existing
 * tenant.content.moderate, re-read per request through
 * the host canCheck seam (wiring.js rbac.can in the bound
 * tenant) — no documented necessity for a new code, so
 * none was created. Platform ops is not bound over tenant
 * routes: no tenant user is affiliate ops, a platform
 * coupon creator (seller-borne coupons only), a forum
 * moderator/platform moderator or a community moderator
 * by claim.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js); body/query
 * role/tenant/actor/adult claims never reach a module as
 * authority (each route factory overwrites tenant/actor
 * from the host context).
 *
 * Ports bound by wiring.js to real existing stores: the
 * coupon audit sink to the per-tenant audit chain
 * (fail-closed inside the module; undotted actions
 * namespaced coupon.). Affiliate, bundle, community-group
 * and forum audits are internal append-only (no auditSink
 * port in those modules), so auditChain is false there.
 *
 * Honestly unbound by default (blocked, never fake
 * success): affiliate catalog, sale verifier, refund
 * verifier and identity-risk ports (link creation honest
 * 503 CATALOG_UNAVAILABLE, conversion honest 503
 * SALE_UNVERIFIED once a real click exists, earnings
 * counted-empty, no commission is ever invented); coupon
 * catalog/order/ledger ports (quote honest 503
 * CATALOG_UNAVAILABLE, redemption honest 503
 * ORDER_UNAVAILABLE, a seller coupon row itself is real
 * but redeems nothing); bundle catalog/consent/payment/
 * entitlement/refund/notify ports (creation honest 503
 * CATALOG_PORT_UNBOUND, published/mine/library/ledger
 * counted-empty, nothing is ever entitled or paid);
 * adult verification for community group and forum (no
 * verified-adult source is bound, so adultVerified is
 * false and ageBand is "unknown" for every tenant user —
 * group creation/list honest 403 ADULT_ONLY, forum
 * writing honest 403 AGE_RESTRICTED, public forum reads
 * stay counted-empty); forum membership checker,
 * reputation ledger, search index and author-activity
 * checker (private-group categories fail closed,
 * reputation/search state not_connected). Every JSON
 * answer from this file carries portsBound.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { HttpError } from "./errors.js";
import {
  createAffiliateService, createAffiliateRoutes,
  ERROR_TEXT as AFFILIATE_ERROR_TEXT,
} from "../modules/earning/affiliate/index.js";
import {
  CouponService, createCouponRoutes, COUPON_ROUTES,
} from "../modules/shop/coupon/index.js";
import {
  BundleService, createBundleRoutes, BUNDLE_ROUTES,
} from "../modules/shop/bundle/index.js";
import {
  createCommunityGroupService, createCommunityGroupRoutes,
} from "../modules/community/community-group/index.js";
import {
  createForumService, createForumRoutes,
  ERROR_TEXT as FORUM_ERROR_TEXT,
} from "../modules/community/forum/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

// These modules export no route list; these are their
// handlers' exact spec paths (routes.js), counted
// 17 + 10 + 29. Coupon and bundle export their own lists.
export const AFFILIATE_ROUTES = Object.freeze([
  "POST /api/me/affiliate-links",
  "GET /api/me/affiliate-links",
  "GET /api/me/affiliate-links/list-screen",
  "GET /api/me/affiliate-earnings",
  "GET /api/me/affiliate-earnings/screen",
  "GET /api/me/affiliate-earnings/export",
  "GET /api/me/affiliate/audit",
  "POST /api/affiliate/clicks",
  "POST /api/affiliate/disclosure",
  "POST /api/affiliate/conversions",
  "GET /api/me/affiliate-links/{linkId}",
  "DELETE /api/me/affiliate-links/{linkId}",
  "POST /api/affiliate/conversions/{conversionId}/finalize",
  "POST /api/affiliate/conversions/{conversionId}/refund",
  "GET /api/me/affiliate/seller-summary",
  "GET /api/ops/affiliate/review-queue",
  "POST /api/ops/affiliate/conversions/{conversionId}/review",
]);

export const COMMUNITY_GROUP_ROUTES = Object.freeze([
  "POST /api/v1/community/groups",
  "GET /api/v1/community/groups",
  "GET /api/v1/community/groups/{id}",
  "POST /api/v1/community/groups/{id}/join",
  "POST /api/v1/community/groups/{id}/leave",
  "GET /api/v1/community/groups/{id}/posts",
  "POST /api/v1/community/groups/{id}/posts",
  "GET /api/v1/community/groups/{id}/members",
  "POST /api/v1/community/groups/{id}/reports",
  "POST /api/v1/community/groups/{id}/moderate",
]);

export const FORUM_ROUTES = Object.freeze([
  "POST /api/forum/categories",
  "GET /api/forum/categories",
  "GET /api/forum/categories/screen",
  "POST /api/forum/categories/{categoryId}/archive",
  "GET /api/forum/categories/{categoryId}/topics",
  "GET /api/forum/categories/{categoryId}/topics/screen",
  "POST /api/forum/topics/suggest-similar",
  "POST /api/forum/topics",
  "GET /api/forum/search",
  "GET /api/forum/topics/{topicId}",
  "GET /api/forum/topics/{topicId}/screen",
  "PATCH /api/forum/topics/{topicId}",
  "DELETE /api/forum/topics/{topicId}",
  "POST /api/forum/topics/{topicId}/replies",
  "POST /api/forum/topics/{topicId}/moderate",
  "POST /api/forum/topics/{topicId}/report",
  "PATCH /api/forum/replies/{replyId}",
  "DELETE /api/forum/replies/{replyId}",
  "POST /api/forum/replies/{replyId}/vote",
  "POST /api/forum/replies/{replyId}/accept",
  "POST /api/forum/replies/{replyId}/unaccept",
  "POST /api/forum/replies/{replyId}/moderate",
  "POST /api/forum/replies/{replyId}/report",
  "GET /api/forum/moderation/reports",
  "POST /api/forum/moderation/reports/{reportId}/decide",
  "POST /api/forum/moderation/reports/{reportId}/appeal",
  "POST /api/forum/moderation/appeals/{appealId}/decide",
  "GET /api/forum/moderation/safety-flags",
  "GET /api/forum/moderation/audit",
]);

// Live-path override for the spec family that collides
// with live routes (see header): the live community module
// owns /api/v1/community/groups...; the member-chosen
// group surface mounts under member-groups. The module
// still receives its own spec path in dispatch.
function translate(spec) {
  const [method, specPath] = spec.split(" ");
  const livePath = specPath.startsWith("/api/v1/community/groups")
    ? specPath.replace("/api/v1/community/groups",
        "/api/v1/community/member-groups")
        .replace(/\{([A-Za-z]+)\}/g, ":$1")
    : specPath.replace(/^\/api\//, "/api/v1/")
        .replace(/\{([A-Za-z]+)\}/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, "tenant.resource.read"];
  })));
}

export const AFFILIATE_ROUTE_PERMISSIONS =
  permissionsFor(AFFILIATE_ROUTES);
export const COUPON_ROUTE_PERMISSIONS =
  permissionsFor(COUPON_ROUTES);
export const BUNDLE_ROUTE_PERMISSIONS =
  permissionsFor(BUNDLE_ROUTES);
export const COMMUNITY_GROUP_ROUTE_PERMISSIONS =
  permissionsFor(COMMUNITY_GROUP_ROUTES);
export const FORUM_ROUTE_PERMISSIONS =
  permissionsFor(FORUM_ROUTES);

// The bundle module's proposed internal codes map onto
// existing catalog gates only (see header); an unmapped
// code is denied, never granted.
export const BUNDLE_GATE_MAP = Object.freeze({
  "shop.audit.read": "tenant.audit.read",
  "shop.bundle.dispute.resolve": "tenant.content.moderate",
  "shop.bundle.entitlement.moderate":
    "tenant.content.moderate",
});

// Per-request actor context for the bundle can() seam:
// the module asks can(accountId, code) with no tenant, so
// the bound tenant travels in async-local storage set by
// the delegate below, never in a shared mutable map.
const actorContext = new AsyncLocalStorage();

function buildWiring({ deps, createService, createRoutes, specs,
  permissions, portsBound, style = "context",
  errorText = null, prepareBody = null }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath.replace(/\{([A-Za-z]+)\}/g,
      (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ownerId: _o, accountId: _a,
      actorId: _ai, adultVerified: _av, ageBand: _ab,
      isModerator: _im, isPlatformModerator: _ipm,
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
    const run = () => {
      if (style === "dispatch")
        return handle.dispatch({
          tenantId: actor.tenantId, actorId: ctx.accountId,
          adultVerified: actor.adultVerified === true,
          locale: cleanQuery.locale,
        }, method, path, body);
      if (style === "actor")
        return handle({ method, path, query: cleanQuery, body,
          actor: { tenantId: actor.tenantId,
            accountId: ctx.accountId,
            role: actor.role ?? "member" } });
      return handle({ method, path, body,
        context: { tenantId: actor.tenantId,
          actorId: ctx.accountId,
          actorRole: actor.role ?? "member",
          role: actor.role ?? "member",
          isModerator: actor.isModerator === true,
          isPlatformModerator:
            actor.isPlatformModerator === true,
          ageBand: actor.ageBand ?? "unknown",
          adultVerified: actor.adultVerified === true,
          locale: cleanQuery.locale } });
    };
    const res = await actorContext.run(
      { accountId: ctx.accountId, tenantId: actor.tenantId },
      run);
    if (res.status >= 400 && res.body?.error && !res.body?.data) {
      const err = res.body.error;
      if (err && typeof err === "object") {
        // Modules carry messageBn/messageEn or a single-
        // locale string; restore the bn/en pair so neither
        // is lost.
        if (err.messageBn || err.messageEn)
          err.message = { bn: err.messageBn ?? err.messageEn,
            en: err.messageEn ?? err.messageBn };
        else if (typeof err.message === "string" &&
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
        !("html" in res.body)) {
      // Dispatch modules answer the data itself; the rest
      // answer { data }. Both gain portsBound honestly.
      const wrapped = "data" in res.body ? res.body
        : { data: res.body };
      return { status: res.status, headers,
        body: { ...wrapped, portsBound } };
    }
    return { status: res.status, headers, body: res.body };
  };
  // Static segments before :id segments, stable within each
  // class, so /bundles/mine, /forum/topics/search and
  // /me/affiliate-links/list-screen are never captured
  // as an id.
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

export function createAffiliateWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createAffiliateService(opts);
    },
    createRoutes: createAffiliateRoutes,
    specs: AFFILIATE_ROUTES,
    permissions: AFFILIATE_ROUTE_PERMISSIONS,
    errorText: AFFILIATE_ERROR_TEXT,
    portsBound: Object.freeze({
      catalog: bound(deps, "catalog"),
      saleVerifier: bound(deps, "saleVerifier"),
      refundVerifier: bound(deps, "refundVerifier"),
      identityRisk: bound(deps, "identityRisk"),
      // Affiliate ops is not bound to tenant users; the
      // review queue and review refuse them.
      opsSurface: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCouponWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new CouponService(opts);
    },
    createRoutes: createCouponRoutes,
    specs: COUPON_ROUTES,
    permissions: COUPON_ROUTE_PERMISSIONS,
    style: "actor",
    portsBound: Object.freeze({
      catalogPort: bound(deps, "catalogPort"),
      orderPort: bound(deps, "orderPort"),
      ledgerPort: bound(deps, "ledgerPort"),
      audit: auditBound(deps),
      // No tenant user creates platform-borne coupons or
      // reads the coupon audit as platform ops.
      platformCoupon: false,
      opsSurface: false,
    }) });
}

export function createBundleWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, canCheck,
        ...opts } = d;
      return new BundleService({ ...opts,
        can: (accountId, code) => {
          const existing = BUNDLE_GATE_MAP[code];
          if (!existing || typeof canCheck !== "function")
            return false;
          const store = actorContext.getStore();
          if (!store || store.accountId !== accountId)
            return false;
          return canCheck(accountId, existing,
            store.tenantId) === true;
        } });
    },
    createRoutes: createBundleRoutes,
    specs: BUNDLE_ROUTES,
    permissions: BUNDLE_ROUTE_PERMISSIONS,
    style: "actor",
    portsBound: Object.freeze({
      catalogPort: bound(deps, "catalogPort"),
      consentPort: bound(deps, "consentPort"),
      paymentPort: bound(deps, "paymentPort"),
      entitlementPort: bound(deps, "entitlementPort"),
      refundPort: bound(deps, "refundPort"),
      notifyPort: bound(deps, "notifyPort"),
      // Proposed bundle codes ride existing catalog gates
      // only (tenant.audit.read / tenant.content.moderate).
      existingGateMapping:
        typeof deps.canCheck === "function" ||
        Boolean(deps.service),
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCommunityGroupWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createCommunityGroupService(opts);
    },
    createRoutes: createCommunityGroupRoutes,
    specs: COMMUNITY_GROUP_ROUTES,
    permissions: COMMUNITY_GROUP_ROUTE_PERMISSIONS,
    style: "dispatch",
    portsBound: Object.freeze({
      // No verified-adult source is bound by default;
      // adultVerified stays false and the surface answers
      // honest ADULT_ONLY (see header).
      adultVerified: deps.adultVerifiedBound === true,
      notificationDelivery: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createForumWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createForumService(opts);
    },
    createRoutes: createForumRoutes,
    specs: FORUM_ROUTES,
    permissions: FORUM_ROUTE_PERMISSIONS,
    errorText: FORUM_ERROR_TEXT,
    // The module reads list/search filters from the body;
    // forward only those query fields, nothing else.
    prepareBody: ({ method, body, query }) => {
      if (method !== "GET") return body;
      return { ...body,
        ...(query.query !== undefined
          ? { query: query.query } : {}),
        ...(query.solved !== undefined
          ? { solved: query.solved === "true" } : {}),
        ...(query.limit !== undefined
          ? { limit: Number(query.limit) } : {}) };
    },
    portsBound: Object.freeze({
      // No verified-adult source is bound by default;
      // ageBand stays "unknown" and writing answers honest
      // AGE_RESTRICTED (see header).
      adultVerified: deps.adultVerifiedBound === true,
      membershipChecker: bound(deps, "membershipChecker"),
      reputationLedger: bound(deps, "reputationLedger"),
      searchIndex: bound(deps, "searchIndex"),
      authorActivityChecker:
        bound(deps, "authorActivityChecker"),
      // Forum moderator is not bound to tenant users;
      // moderation, reports queue and safety flags refuse
      // them.
      moderatorGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

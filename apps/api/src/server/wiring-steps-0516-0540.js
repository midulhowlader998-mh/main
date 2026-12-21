/**
 * Steps 516-540 — ads structure / analytics core /
 * multi-vendor / membership / online booking shared
 * wiring (coordinator merge; all five teams finished
 * with no collision, module tests 32+22+46+34+26 =
 * 160/160 counted by the coordinator).
 *
 * Spec paths translate to /api/v1: ads structure 19,
 * analytics core 9, multi-vendor 24, membership 20,
 * online booking 17 — 89 operations, each exactly once;
 * catalog stays 49 (ads/analytics/shop/billing/booking
 * already discovered), router 2017 -> 2106. Collision
 * families, live surfaces kept intact: the existing ads
 * surface already owns POST /api/v1/ads/campaigns/:id/
 * submit|pause and GET .../report (and the campaigns
 * collection shape), so the whole ads-structure family
 * mounts under /api/v1/ads-structure/... with its admin
 * queue under /api/v1/admin/ads-structure/...; the
 * existing analytics surface already owns POST
 * /api/v1/analytics/events, so the analytics-core family
 * mounts under /api/v1/analytics-core/.... Multi-vendor
 * (/sellers, /seller, /marketplace/split, /internal/
 * multi-vendor, /admin/sellers), membership
 * (/memberships, /admin/memberships) and online booking
 * (/online-booking, /admin/online-booking) collide with
 * nothing live and keep their spec paths under /api/v1.
 * The module still receives its own spec path in
 * dispatch. No DELETE route exists in this cycle — no
 * campaign, event, vendor, membership or booking history
 * is hard-deleted. Routes mount static segments before
 * :id segments (ads serve/impressions/click/hide,
 * sellers apply/me, admin sellers applications/screen,
 * memberships plans/me/audit, online-booking
 * availability/my-bookings) so a literal segment is
 * never captured as an id or slug.
 *
 * Gates (existing catalog codes only, no new RBAC code;
 * gate necessary not sufficient, each module re-checks
 * its own table per request): all five tenant surfaces
 * use tenant.resource.read. Staff grant absent =
 * denied: no tenant user is an ads reviewer or platform
 * admin, an analytics internal service/director/super
 * admin/seller, a marketplace admin or internal
 * service, a membership platform admin/billing manager,
 * or a booking platform admin by claim — those paths
 * refuse tenant users until a real staff grant exists.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js): ads
 * owner/admin/staff advertise, other members view, and
 * the audience is "adult" only when the child-safety
 * store proves adult age — unknown/child audience is
 * served nothing; analytics owner/admin read as
 * institution_admin, a proven teacher reads scoped
 * (no scope source is bound, so scoped reads fail
 * closed in the module), other members are refused;
 * multi-vendor owner/admin/staff sell, other members
 * buy/apply; membership owner/admin act as
 * institution_admin, other members as member; booking
 * owner/admin act as institution_admin, a proven
 * teacher provides, other members learn, with age band
 * and guardian consent from the child-safety store.
 * Body/query role/tenant/actor/money/adult/ops claims
 * never reach a module as authority (each route factory
 * overwrites tenant/actor from the host context).
 *
 * Ports bound by wiring.js to real existing stores: the
 * ads audit port, the analytics audit sink and the
 * multi-vendor audit sink bind to the per-tenant audit
 * chain (fail-closed inside each module; an unauditable
 * state change or read does not happen). Membership and
 * booking audits are internal append-only (no audit
 * sink port in those modules), so auditChain is false
 * there.
 *
 * Honestly unbound by default (blocked, never fake
 * success): ads paymentPort (funding/start honest 503
 * PAYMENT_NOT_BOUND, budgets are caps not collected
 * money) and bot signal (no bot verdict is claimed);
 * analytics event producers and teacher/seller scope
 * source (reads count recorded events only — an empty
 * ledger is a counted zero, never an estimate);
 * multi-vendor orderPort/refundPort/payoutPort (sale
 * and refund recording refuse tenant users as internal
 * paths, payout honest PAYOUT_UNAVAILABLE, balance
 * counted from the recorded ledger only); membership
 * paymentPort/refundPort (join stays pending_payment
 * with zero entitlement, confirmation honest 503, no
 * plan can be created without a platform grant so the
 * plan list is counted-empty); booking paymentPort/
 * refundPort (paid confirmation honest
 * PAYMENT_PORT_UNBOUND, refunds stay pending/owed,
 * never a fake confirmation). Every JSON answer from
 * this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  AdsStructureService, createAdsStructureRoutes,
  ADS_STRUCTURE_ROUTES,
} from "../modules/ads/ads-structure/index.js";
import {
  AnalyticsCoreService, createAnalyticsCoreRoutes,
  ANALYTICS_CORE_ROUTES,
} from "../modules/analytics/analytics-core/index.js";
import {
  MultiVendorService, createMultiVendorRoutes,
  MULTI_VENDOR_ROUTES,
} from "../modules/shop/multi-vendor/index.js";
import {
  MembershipService, createMembershipRoutes,
} from "../modules/billing/membership/index.js";
import {
  createOnlineBookingService, createOnlineBookingRoutes,
  ONLINE_BOOKING_ROUTES,
} from "../modules/booking/online-booking/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

// Membership exports no route list; these are its
// handler's exact spec paths (routes.js), counted 20.
export const MEMBERSHIP_ROUTES = Object.freeze([
  "GET /api/memberships/plans",
  "POST /api/admin/memberships/plans",
  "PATCH /api/admin/memberships/plans/{id}",
  "POST /api/memberships/join",
  "POST /api/memberships/confirm-payment",
  "POST /api/memberships/renew",
  "POST /api/memberships/cancel",
  "POST /api/memberships/resume",
  "POST /api/memberships/change-plan",
  "POST /api/memberships/refund/request",
  "POST /api/memberships/refund/confirm",
  "POST /api/memberships/renewal-failure",
  "POST /api/memberships/suspend",
  "POST /api/memberships/reinstate",
  "POST /api/memberships/seats/assign",
  "POST /api/memberships/seats/revoke",
  "GET /api/memberships/me/entitlements",
  "GET /api/memberships/{id}",
  "GET /api/memberships",
  "GET /api/memberships/audit",
]);

export { ADS_STRUCTURE_ROUTES, ANALYTICS_CORE_ROUTES,
  MULTI_VENDOR_ROUTES, ONLINE_BOOKING_ROUTES };

// Live-path overrides for the collision families (see
// header). The module still receives its own spec path
// in dispatch.
function translate(spec, family) {
  const [method, specPath] = spec.split(" ");
  let livePath;
  if (family === "ads-structure")
    livePath = specPath.startsWith("/admin/ads")
      ? specPath.replace("/admin/ads",
          "/api/v1/admin/ads-structure")
      : specPath.replace(/^\/ads/, "/api/v1/ads-structure");
  else if (family === "analytics-core")
    livePath = specPath.replace(/^\/analytics/,
      "/api/v1/analytics-core");
  else if (specPath.startsWith("/api/"))
    livePath = specPath.replace(/^\/api\//, "/api/v1/");
  else
    livePath = `/api/v1${specPath}`;
  livePath = livePath
    .replace(/\{([A-Za-z]+)\}/g, ":$1")
    .replace(/:([A-Za-z]+)/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs, family) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec, family);
    return [`${method} ${livePath}`, "tenant.resource.read"];
  })));
}

export const ADS_STRUCTURE_ROUTE_PERMISSIONS =
  permissionsFor(ADS_STRUCTURE_ROUTES, "ads-structure");
export const ANALYTICS_CORE_ROUTE_PERMISSIONS =
  permissionsFor(ANALYTICS_CORE_ROUTES, "analytics-core");
export const MULTI_VENDOR_ROUTE_PERMISSIONS =
  permissionsFor(MULTI_VENDOR_ROUTES, "multi-vendor");
export const MEMBERSHIP_ROUTE_PERMISSIONS =
  permissionsFor(MEMBERSHIP_ROUTES, "membership");
export const ONLINE_BOOKING_ROUTE_PERMISSIONS =
  permissionsFor(ONLINE_BOOKING_ROUTES, "online-booking");

function buildWiring({ deps, family, createService, createRoutes,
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
      audience: _au, isBot: _ib, scopeId: _sc,
      guardianConsent: _gc, isPlatformAdmin: _ipa,
      isOps: _io, ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "member", ageBand: "unknown", audience: "unknown",
          guardianConsent: false };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    const res = await handle({ method, path,
      body: { ...(ctx.body ?? {}) }, query: cleanQuery,
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role: actor.role ?? "member",
        audience: actor.audience === "adult" ? "adult" : "unknown",
        ageBand: ["adult", "minor", "unknown"]
          .includes(actor.ageBand) ? actor.ageBand : "unknown",
        guardianConsent: actor.guardianConsent === true,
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
    const headers = res.headers
      ? { ...res.headers,
          ...(res.headers.location
            ? { location: String(res.headers.location)
                .replace(/^\/api\//, "/api/v1/") } : {}) }
      : undefined;
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body)) {
      const wrapped = "data" in res.body ? res.body
        : { data: res.body };
      return { status: res.status, headers,
        body: { ...wrapped, portsBound } };
    }
    return { status: res.status, headers, body: res.body };
  };
  // Static segments before :id/:slug segments, stable
  // within each class, so /sellers/apply, /sellers/me,
  // /memberships/plans and /online-booking/my-bookings
  // are never captured as an id or slug.
  const paramCount = (spec) =>
    (translate(spec, family).livePath.match(/:/g) ?? []).length;
  const ordered = [...specs].sort(
    (a, b) => paramCount(a) - paramCount(b));
  const routes = ordered.map((spec) => {
    const { method, specPath, livePath } = translate(spec, family);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createAdsStructureWiring(deps = {}) {
  const auditBound = Boolean(deps.auditPort?.record);
  return buildWiring({ deps, family: "ads-structure",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new AdsStructureService(opts);
    },
    createRoutes: createAdsStructureRoutes,
    specs: ADS_STRUCTURE_ROUTES,
    permissions: ADS_STRUCTURE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: auditBound,
      paymentPort: bound(deps, "paymentPort"),
      // No bot-detection signal is bound; no bot verdict
      // is claimed for or against any viewer.
      botSignal: false,
      // Reviewer/platform grant absent = denied.
      reviewerGrant: false,
      platformAdmin: false,
      auditChain: auditBound,
    }) });
}

export function createAnalyticsCoreWiring(deps = {}) {
  const auditBound = typeof deps.audit === "function";
  return buildWiring({ deps, family: "analytics-core",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new AnalyticsCoreService(opts);
    },
    createRoutes: createAnalyticsCoreRoutes,
    specs: ANALYTICS_CORE_ROUTES,
    permissions: ANALYTICS_CORE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: auditBound,
      // No host event producer is bound; reads count the
      // recorded ledger only, never an estimate.
      eventProducers: false,
      // No teacher/seller scope source is bound; scoped
      // roles fail closed in the module.
      scopeSource: false,
      internalService: false,
      superAdmin: false,
      auditChain: auditBound,
    }) });
}

export function createMultiVendorWiring(deps = {}) {
  const auditBound = typeof deps.auditSink === "function";
  return buildWiring({ deps, family: "multi-vendor",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new MultiVendorService(opts);
    },
    createRoutes: createMultiVendorRoutes,
    specs: MULTI_VENDOR_ROUTES,
    permissions: MULTI_VENDOR_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: auditBound,
      orderPort: bound(deps, "orderPort"),
      refundPort: bound(deps, "refundPort"),
      payoutPort: bound(deps, "payoutPort"),
      // Marketplace-admin/internal grant absent = denied.
      marketplaceAdmin: false,
      internalService: false,
      auditChain: auditBound,
    }) });
}

export function createMembershipWiring(deps = {}) {
  return buildWiring({ deps, family: "membership",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new MembershipService(opts);
    },
    createRoutes: createMembershipRoutes,
    specs: MEMBERSHIP_ROUTES,
    permissions: MEMBERSHIP_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      paymentPort: bound(deps, "paymentPort"),
      refundPort: bound(deps, "refundPort"),
      // Platform/billing grant absent = denied; no plan
      // is created by claim, nothing activates unpaid.
      platformAdmin: false,
      billingManager: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createOnlineBookingWiring(deps = {}) {
  return buildWiring({ deps, family: "online-booking",
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createOnlineBookingService(opts);
    },
    createRoutes: createOnlineBookingRoutes,
    specs: ONLINE_BOOKING_ROUTES,
    permissions: ONLINE_BOOKING_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      paymentPort: bound(deps, "paymentPort"),
      refundPort: bound(deps, "refundPort"),
      // Platform grant absent = denied; paid confirmation
      // and refunds stay honestly pending unbound.
      platformAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

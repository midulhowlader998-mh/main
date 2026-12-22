/**
 * Steps 591-615 — rollback / revenue share / mini-app
 * structure / mini-app permissions / mini-app market
 * shared wiring (coordinator merge; all five teams
 * finished with no collision in their own files,
 * module tests 34+29+26+26+28 = 143/143 counted by
 * the coordinator).
 *
 * Spec paths translate to /api/v1: rollback 13,
 * revenue share 17, mini-app structure 15, mini-app
 * permissions 16, mini-app market 20 — 81 operations,
 * each exactly once; catalog stays 49 (developer
 * already discovered), router 2293 -> 2374. No route
 * collides with any live surface (exact and
 * parameter-pattern overlap both counted zero; the
 * older miniapps surface lives under /miniapps, no
 * hyphen). Two internal collisions were counted and
 * resolved by prefixing the newer family: structure
 * and permissions both claim POST .../developer/
 * mini-apps, and the structure GET .../mini-apps/
 * :slug pattern would capture the permissions
 * installations list, so the permissions developer
 * family (3 operations) mounts under /api/v1/
 * developer/mini-app-permissions/mini-apps/... and
 * its installations family (5 operations) under
 * /api/v1/mini-apps/permissions/installations/...;
 * the structure surface keeps its canonical paths
 * and the module still receives its own spec path in
 * dispatch. One DELETE route exists in this cycle —
 * consent-grant revoke, a state change; no release,
 * deployment, execution, ledger entry, payout,
 * mini-app, version, installation, consent/call
 * history, listing, review or report is hard-deleted.
 * Routes mount static segments before :id/:slug
 * segments (rollback screen, revenue statement/
 * entries/rules/payouts, mini-apps screen, market
 * categories/private/my-reports/my-installs/
 * developers) so a literal segment is never captured
 * as an id or slug.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is a rollback
 * reviewer or super admin, a revenue finance manager
 * or super admin (rule proposal/approval, sale,
 * refund, clawback settlement and payout processing
 * all refuse the developer), a mini-app reviewer,
 * security operator or super admin (structure review
 * and copy-hold release, permissions review/disable
 * and writes toggle all refuse the owner too), or a
 * market manager or super admin (listing sync,
 * withdraw, review hide and report resolution are
 * manager-only and denied) by claim.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * privileged members (owner/admin/staff/teacher)
 * develop on the rollback release surface and own
 * sites on its deployment surface (path-derived, so
 * the rollback safety path stays reachable), act as
 * developer on revenue share and the market, and as
 * mini_app_developer on the structure/permissions
 * developer surfaces; every member is a tenant_user
 * on the structure public surface, a user on the
 * permissions consent surface, and a member (the
 * catalogue consumer role, no manager power) on the
 * market; other members carry no developer-module
 * role on the rollback/revenue surfaces and are
 * refused there. Age band and guardian consent come
 * from the child-safety store per request; the market
 * receives child/teen/adult/unknown and enforces its
 * age ratings — unknown age is never proven adult,
 * so an unproven-age member sees everyone-rated
 * listings only. Body/query role/tenant/actor/money/
 * adult/ops claims never reach a module as authority
 * (each route factory overwrites tenant/actor from
 * the host context, and the modules reject claim
 * fields in the body).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): rollback deploymentPort (the rollback
 * safety path itself stays reachable and answers
 * honest 503 PORT_UNBOUND, current version and
 * revision untouched, failed attempt in history);
 * revenue verifiedSalePort/verifiedRefundPort/
 * payoutPort (no entry without a verified sale, no
 * clawback without a verified refund, payout never
 * paid without provider proof — statement stays
 * counted-empty, earnings zero); mini-app runtime
 * port (launch of a published app would answer honest
 * 503 RUNTIME_UNBOUND; nothing publishes here anyway
 * because review needs a grant nobody holds);
 * permissions handlers/hostApi (a granted call would
 * answer honest 503 HANDLER_UNBOUND; nothing installs
 * here anyway because review needs a grant nobody
 * holds); market entitlementChecker/installPort/
 * installVerifier (paid entitlement stays pending,
 * install honest 503 INSTALL_UNBOUND with no install
 * record, ratings unavailable with null average/count,
 * reviews refused — no fake owned, installed or
 * counts). Every JSON answer from this file carries
 * portsBound.
 */
import { HttpError } from "./errors.js";
import {
  RollbackService, createRollbackRoutes, ROLLBACK_ROUTES,
} from "../modules/developer/rollback/index.js";
import {
  RevenueShareService, createRevenueShareRoutes,
  REVENUE_SHARE_ROUTES,
} from "../modules/developer/revenue-share/index.js";
import {
  MiniAppStructureService, createMiniAppStructureRoutes,
  MINI_APP_STRUCTURE_ROUTES,
} from "../modules/developer/mini-app-structure/index.js";
import {
  createMiniAppPermissionService,
  createMiniAppPermissionRoutes,
  MINI_APP_PERMISSION_ROUTES,
} from "../modules/developer/mini-app-permissions/index.js";
import {
  MiniAppMarketService, createMiniAppMarketRoutes,
  MINI_APP_MARKET_ROUTES,
} from "../modules/developer/mini-app-market/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { ROLLBACK_ROUTES, REVENUE_SHARE_ROUTES,
  MINI_APP_STRUCTURE_ROUTES, MINI_APP_PERMISSION_ROUTES,
  MINI_APP_MARKET_ROUTES };

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  let livePath;
  if (specPath.startsWith("/developer/mini-apps")) {
    // Permissions developer family: prefixed so its
    // declare never shadows the structure surface's
    // canonical POST /developer/mini-apps.
    livePath = specPath.replace(/^\/developer\/mini-apps/,
      "/api/v1/developer/mini-app-permissions/mini-apps");
  } else if (specPath.startsWith("/mini-apps/installations")) {
    // Permissions installations family: prefixed so
    // the list is never captured as the structure
    // surface's GET /mini-apps/:slug.
    livePath = specPath.replace(/^\/mini-apps\/installations/,
      "/api/v1/mini-apps/permissions/installations");
  } else {
    livePath = specPath.startsWith("/api/")
      ? specPath.replace(/^\/api\//, "/api/v1/")
      : `/api/v1${specPath}`;
  }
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

export const DEVELOPER_ROLLBACK_ROUTE_PERMISSIONS =
  permissionsFor(ROLLBACK_ROUTES);
export const REVENUE_SHARE_ROUTE_PERMISSIONS =
  permissionsFor(REVENUE_SHARE_ROUTES);
export const MINI_APP_STRUCTURE_ROUTE_PERMISSIONS =
  permissionsFor(MINI_APP_STRUCTURE_ROUTES);
export const MINI_APP_PERMISSION_ROUTE_PERMISSIONS =
  permissionsFor(MINI_APP_PERMISSION_ROUTES);
export const MINI_APP_MARKET_ROUTE_PERMISSIONS =
  permissionsFor(MINI_APP_MARKET_ROUTES);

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
      audience: _au, isBot: _ib, scopeId: _sc,
      guardianConsent: _gc, isPlatformAdmin: _ipa,
      isAdmin: _ia, isOps: _io, isReviewer: _ir,
      isFinanceManager: _ifm, isMarketManager: _imm,
      developerSlug: _ds, ...query } = ctx.query ?? {};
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
      headers: {},
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role: actor.role ?? "member",
        audience: actor.audience === "adult" ? "adult" : "unknown",
        ageBand: ["adult", "minor", "child", "teen", "unknown"]
          .includes(actor.ageBand) ? actor.ageBand : "unknown",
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
  // Static segments before :id/:slug segments, segment
  // by segment, stable within each class, so
  // /developer/rollback/screen,
  // /developer/revenue-share/statement, /mini-apps/
  // screen and /developer/mini-app-market/private are
  // never captured as an id or slug, and the market
  // developers/:developerSlug and private/:slug
  // families win over :slug/reviews and :slug/install.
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

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createDeveloperRollbackWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new RollbackService(opts);
    },
    createRoutes: createRollbackRoutes,
    specs: ROLLBACK_ROUTES,
    permissions: DEVELOPER_ROLLBACK_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      deploymentPort: bound(deps, "deploymentPort"),
      // Reviewer/super-admin grant absent = denied;
      // the rollback safety path stays reachable and
      // answers honest PORT_UNBOUND.
      reviewerGrant: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createRevenueShareWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new RevenueShareService(opts);
    },
    createRoutes: createRevenueShareRoutes,
    specs: REVENUE_SHARE_ROUTES,
    permissions: REVENUE_SHARE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      verifiedSalePort: bound(deps, "verifiedSalePort"),
      verifiedRefundPort: bound(deps, "verifiedRefundPort"),
      payoutPort: bound(deps, "payoutPort"),
      // Finance-manager/super-admin grant absent =
      // denied; no entry, clawback or paid state
      // without a verified port behind it.
      financeManager: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createMiniAppStructureWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, now: _n, ...opts } = d;
      return new MiniAppStructureService(opts);
    },
    createRoutes: createMiniAppStructureRoutes,
    specs: MINI_APP_STRUCTURE_ROUTES,
    permissions: MINI_APP_STRUCTURE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      runtimePort: bound(deps, "runtimePort"),
      // Reviewer/security/super-admin grant absent =
      // denied; nothing self-approves or self-publishes
      // and launch stays honest RUNTIME_UNBOUND.
      reviewerGrant: false,
      securityOperator: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createMiniAppPermissionWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, now: _n, ...opts } = d;
      return createMiniAppPermissionService(opts);
    },
    createRoutes: createMiniAppPermissionRoutes,
    specs: MINI_APP_PERMISSION_ROUTES,
    permissions: MINI_APP_PERMISSION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      handlers: Object.keys(deps.handlers ?? {}).length > 0,
      hostApi: Object.keys(deps.hostApi ?? {}).length > 0,
      // Reviewer/security/super-admin grant absent =
      // denied; nothing installs unreviewed and a
      // granted call stays honest HANDLER_UNBOUND.
      reviewerGrant: false,
      securityOperator: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createMiniAppMarketWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new MiniAppMarketService(opts);
    },
    createRoutes: createMiniAppMarketRoutes,
    specs: MINI_APP_MARKET_ROUTES,
    permissions: MINI_APP_MARKET_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      entitlementChecker: bound(deps, "entitlementChecker"),
      installPort: bound(deps, "installPort"),
      installVerifier: bound(deps, "installVerifier"),
      // Market-manager/super-admin grant absent =
      // denied; sync is manager-only, paid entitlement
      // stays pending, install honest INSTALL_UNBOUND
      // and ratings unavailable.
      marketManager: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

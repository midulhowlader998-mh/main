/**
 * Steps 541-565 — podcast / online event / theme
 * structure / plugin sandbox / SDK shared wiring
 * (coordinator merge; all five teams finished with no
 * collision, module tests 23+21+30+23+27 = 124/124
 * counted by the coordinator).
 *
 * Spec paths translate to /api/v1: podcast 22, online
 * event 25, theme structure 19, plugin sandbox 15, SDK
 * 16 — 97 operations, each exactly once; catalog stays
 * 49 (creator/booking/developer already discovered),
 * router 2106 -> 2203. No route collision with any live
 * surface (exact and parameter-pattern overlap both
 * counted zero), so every family keeps its spec path
 * under /api/v1; the module still receives its own spec
 * path in dispatch. No DELETE route exists in this
 * cycle — no show, episode, event, registration, theme,
 * plugin, installation or API-key history is
 * hard-deleted. Routes mount static segments before
 * :id/:slug segments (podcasts my-follows/my-progress,
 * online-events screen/my-registrations/by-slug,
 * themes screen, sdk keys/whoami/site/releases/screen/
 * usage) so a literal segment is never captured as an
 * id or slug.
 *
 * Gates (existing catalog codes only, no new RBAC code;
 * gate necessary not sufficient, each module re-checks
 * its own table per request): all five tenant surfaces
 * use tenant.resource.read. Staff grant absent =
 * denied: no tenant user is a podcast platform admin or
 * content manager, an online-event platform admin, a
 * theme/plugin reviewer, security operator or super
 * admin, or an SDK docs maintainer, reviewer or super
 * admin by claim — those paths refuse tenant users
 * until a real staff grant exists.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js): podcast
 * owner/admin manage as institution_admin, staff/teacher
 * create, other members listen; online-event owner/
 * admin act as institution_admin, staff organize, a
 * proven teacher organizes as teacher, other members
 * register as learner; theme/plugin privileged members
 * (owner/admin/staff/teacher) act as theme/plugin
 * developer on the developer-submission surface and as
 * site_owner on the site surface — submission still
 * needs a reviewer grant nobody here holds, so nothing
 * self-publishes — while other members carry no module
 * role and are refused; SDK privileged members act as
 * developer, other members are refused. Age band and
 * guardian consent come from the child-safety store per
 * request; unknown age is never proven adult, so
 * adults-only podcast audiences and event registration
 * stay closed. Body/query role/tenant/actor/money/
 * adult/ops claims never reach a module as authority
 * (each route factory overwrites tenant/actor from the
 * host context). The SDK key surface receives only the
 * Authorization header (the raw API key is verified by
 * the module against its hash, never stored or logged
 * here).
 *
 * Ports: none of the five modules exposes an audit sink
 * port (each keeps an internal append-only audit), so
 * auditChain is false everywhere, honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): podcast filePort/streamPort/entitlementPort
 * (media attach, stream grant and members-episode access
 * honest 503, episodes stay draft, nothing is served);
 * online-event paymentPort/refundPort (paid confirmation
 * honest 503 PAYMENT_PORT_UNBOUND, refunds stay
 * pending/owed); theme entitlementVerifier (paid theme
 * apply honest ENTITLEMENT_UNBOUND, nothing applied);
 * plugin handlers/hostApi (invoke honest HANDLER_UNBOUND
 * 503, granted-but-unbound capability absent from the
 * context); SDK siteInfoProvider/contentReader/
 * capabilityHandlers (honest 503 PORT_UNBOUND). Every
 * JSON answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  createPodcastService, createPodcastRoutes, PODCAST_ROUTES,
} from "../modules/creator/podcast/index.js";
import {
  createOnlineEventService, createOnlineEventRoutes,
  ONLINE_EVENT_ROUTES,
} from "../modules/booking/online-event/index.js";
import {
  ThemeStructureService, createThemeStructureRoutes,
  THEME_STRUCTURE_ROUTES,
} from "../modules/developer/theme-structure/index.js";
import {
  createPluginSandboxService, createPluginSandboxRoutes,
  PLUGIN_SANDBOX_ROUTES,
} from "../modules/developer/plugin-sandbox/index.js";
import {
  SdkService, createSdkRoutes, SDK_ROUTES,
} from "../modules/developer/sdk/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { PODCAST_ROUTES, ONLINE_EVENT_ROUTES,
  THEME_STRUCTURE_ROUTES, PLUGIN_SANDBOX_ROUTES, SDK_ROUTES };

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

export const PODCAST_ROUTE_PERMISSIONS =
  permissionsFor(PODCAST_ROUTES);
export const ONLINE_EVENT_ROUTE_PERMISSIONS =
  permissionsFor(ONLINE_EVENT_ROUTES);
export const THEME_STRUCTURE_ROUTE_PERMISSIONS =
  permissionsFor(THEME_STRUCTURE_ROUTES);
export const PLUGIN_SANDBOX_ROUTE_PERMISSIONS =
  permissionsFor(PLUGIN_SANDBOX_ROUTES);
export const SDK_ROUTE_PERMISSIONS =
  permissionsFor(SDK_ROUTES);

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
      isAdmin: _ia, isOps: _io, ...query } = ctx.query ?? {};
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
    const authorization = ctx.headers?.authorization ??
      ctx.headers?.Authorization;
    const res = await handle({ method, path,
      body: { ...(ctx.body ?? {}) }, query: cleanQuery,
      headers: typeof authorization === "string"
        ? { authorization } : {},
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role: actor.role ?? "member",
        audience: actor.audience === "adult" ? "adult" : "unknown",
        ageBand: ["adult", "minor", "unknown"]
          .includes(actor.ageBand) ? actor.ageBand : "unknown",
        guardianConsent: actor.guardianConsent === true,
        accountSuspended: actor.accountSuspended === true,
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
  // within each class, so /podcasts/my-follows,
  // /online-events/my-registrations, /themes/screen and
  // /developer/sdk/whoami are never captured as an id.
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
const anyBound = (deps, key) => {
  const value = deps[key] ?? deps.service?.[key];
  return Boolean(value && typeof value === "object" &&
    Object.keys(value).length > 0);
};

export function createPodcastWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createPodcastService(opts);
    },
    createRoutes: createPodcastRoutes,
    specs: PODCAST_ROUTES,
    permissions: PODCAST_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      filePort: bound(deps, "filePort"),
      streamPort: bound(deps, "streamPort"),
      entitlementPort: bound(deps, "entitlementPort"),
      // Platform/content-manager grant absent = denied.
      platformAdmin: false,
      contentManager: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createOnlineEventWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createOnlineEventService(opts);
    },
    createRoutes: createOnlineEventRoutes,
    specs: ONLINE_EVENT_ROUTES,
    permissions: ONLINE_EVENT_ROUTE_PERMISSIONS,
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

export function createThemeStructureWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new ThemeStructureService(opts);
    },
    createRoutes: createThemeStructureRoutes,
    specs: THEME_STRUCTURE_ROUTES,
    permissions: THEME_STRUCTURE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      entitlementVerifier: bound(deps, "entitlementVerifier"),
      // Reviewer/super-admin grant absent = denied; a
      // submitted theme never self-publishes.
      reviewerGrant: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createPluginSandboxWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createPluginSandboxService(opts);
    },
    createRoutes: createPluginSandboxRoutes,
    specs: PLUGIN_SANDBOX_ROUTES,
    permissions: PLUGIN_SANDBOX_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      handlers: anyBound(deps, "handlers"),
      hostApi: anyBound(deps, "hostApi"),
      // Reviewer/security/super-admin grant absent =
      // denied; invoke stays honest HANDLER_UNBOUND.
      reviewerGrant: false,
      securityOperator: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSdkWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new SdkService(opts);
    },
    createRoutes: createSdkRoutes,
    specs: SDK_ROUTES,
    permissions: SDK_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      siteInfoProvider: bound(deps, "siteInfoProvider"),
      contentReader: bound(deps, "contentReader"),
      capabilityHandlers: anyBound(deps, "capabilityHandlers"),
      // Docs/reviewer/super-admin grant absent = denied;
      // site/content/capability stay honest PORT_UNBOUND.
      docsMaintainer: false,
      reviewerGrant: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

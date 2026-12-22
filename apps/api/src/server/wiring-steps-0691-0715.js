/**
 * Steps 691-715 — update system / support forum /
 * design system / color control / mobile rules shared
 * wiring (coordinator merge; all five teams finished
 * with no collision in their own files, module tests
 * 32+30+27+28+31 = 148/148 counted by the
 * coordinator).
 *
 * Spec paths translate to /api/v1: update system 15,
 * support forum 29, design system 18, color control
 * 21, mobile rules 21 — 104 operations, each exactly
 * once; catalog stays 49 (developer already
 * discovered, no phantom module name), router
 * 2612 -> 2716. Exact and parameter-pattern
 * collisions against the live surface were counted
 * and are zero, and internal collisions are zero too,
 * so no family needed a prefix. Internal literal
 * segments (update releases/availability/screen,
 * support categories/questions/search/screen/
 * suggest-similar, design versions/tokens/components/
 * resolved/tenant-overrides/screen, color screen/
 * tokens/contrast-check/preview/brand/admin, mobile
 * default/profiles/screen/check/drafts/purge/
 * preferences/audit/stats) mount before
 * :releaseId/:id/:version/:slug segments so a literal
 * is never captured as an id, version or slug. The
 * support forum's two DELETE routes are the module's
 * own soft-remove (deleted flag, accepted/solved
 * marks lifted), not a hard delete of the record.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is a
 * reviewer, moderator or super admin by claim —
 * release approval, forum moderation/appeal
 * decisions, design version create/review/publish/
 * yank, palette review/yank and profile review, and
 * every audit/stats surface refuse tenant users, so
 * nothing self-approves or self-publishes past a
 * review gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * privileged members (owner/admin/staff/teacher) act
 * as developer on the update, support and mobile
 * surfaces; owner/admin act as tenant_admin on the
 * design and color surfaces (tenant overrides, brand
 * subset) and everyone else as member there, who can
 * read resolved tokens and check contrast but cannot
 * write overrides or palettes. A plain member carries
 * no role on the update/support/mobile surfaces and
 * is refused. Age band and age class come from the
 * child-safety store per request (adult/minor/unknown
 * and child/teen/adult/unknown); unknown age is never
 * proven adult, and the support forum is adult-only,
 * so an unknown-age tenant user is refused there
 * (AGE_RESTRICTED) rather than admitted by claim. No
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
 * success): update registry port (an unknown artifact
 * answers known:false with updateAvailable and
 * mandatorySecurity null, never "no update"; every
 * release reports live:false, declarative_only, with
 * appliedCount unknown); support moderator grant
 * checker and external search index (moderator work
 * answers honest 503 MODERATOR_GRANT_UNBOUND for an
 * adult moderator and the index reports
 * not_connected; live, unknown age is refused before
 * either is reached); design materialization (no
 * published version answers honest
 * NO_PUBLISHED_VERSION, resolved tokens report
 * live:false, and contrast/touch/text gates block
 * submit); color materialization (brand assignment
 * is a record with live:false and
 * materialization pending_unbound, and the contrast
 * gate blocks create/apply on failing pairs); mobile
 * sync port (draft sync answers honest 503 with the
 * draft kept saved, and every check reports
 * deviceVerified:false, declarative_static_only).
 * Every JSON answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  UpdateSystemService, createUpdateSystemRoutes,
  UPDATE_SYSTEM_ROUTES,
} from "../modules/developer/update-system/index.js";
import {
  createSupportForumService, createSupportForumRoutes,
  SUPPORT_FORUM_ROUTES,
} from "../modules/developer/support-forum/index.js";
import {
  DesignSystemService, createDesignSystemRoutes,
  DESIGN_SYSTEM_ROUTES,
} from "../modules/developer/design-system/index.js";
import {
  ColorControlService, createColorControlRoutes,
  COLOR_CONTROL_ROUTES,
} from "../modules/developer/color-control/index.js";
import {
  MobileRulesService, createMobileRulesRoutes,
  MOBILE_RULES_ROUTES,
} from "../modules/developer/mobile-rules/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { UPDATE_SYSTEM_ROUTES, SUPPORT_FORUM_ROUTES,
  DESIGN_SYSTEM_ROUTES, COLOR_CONTROL_ROUTES,
  MOBILE_RULES_ROUTES };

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


export const UPDATE_SYSTEM_ROUTE_PERMISSIONS =
  permissionsFor(UPDATE_SYSTEM_ROUTES);
export const SUPPORT_FORUM_ROUTE_PERMISSIONS =
  permissionsFor(SUPPORT_FORUM_ROUTES);
export const DESIGN_SYSTEM_ROUTE_PERMISSIONS =
  permissionsFor(DESIGN_SYSTEM_ROUTES);
export const COLOR_CONTROL_ROUTE_PERMISSIONS =
  permissionsFor(COLOR_CONTROL_ROUTES);
export const MOBILE_RULES_ROUTE_PERMISSIONS =
  permissionsFor(MOBILE_RULES_ROUTES);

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
        // moderator/super-admin power cannot be
        // claimed by a tenant user.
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
  // color-control/brand (and screen/tokens/admin) is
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

export function createUpdateSystemWiring(deps = {}) {
  const port = deps.registryPort
    ?? deps.service?.registryPort;
  return buildWiring({ deps,
    createService: (d) => new UpdateSystemService(optsOf(d)),
    createRoutes: createUpdateSystemRoutes,
    specs: UPDATE_SYSTEM_ROUTES,
    permissions: UPDATE_SYSTEM_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      registryPort: Boolean(port &&
        (typeof port === "function" ||
          typeof port.lookup === "function")),
      // Reviewer/super-admin grant absent = denied; an
      // unknown artifact stays known:false with null
      // answers, never "no update", and delivery stays
      // declarative with live:false.
      reviewer: false,
      superAdmin: false,
      staffGrant: false,
      deliveryLive: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSupportForumWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => createSupportForumService(optsOf(d)),
    createRoutes: createSupportForumRoutes,
    specs: SUPPORT_FORUM_ROUTES,
    permissions: SUPPORT_FORUM_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      moderatorGrantChecker:
        typeof deps.moderatorGrantChecker === "function",
      searchIndex: Boolean(deps.searchIndex),
      // Moderator/super-admin grant absent = denied;
      // the forum is adult-only and unknown age is
      // refused, never treated as adult. Moderator
      // work without the checker is honest 503
      // MODERATOR_GRANT_UNBOUND in the module.
      moderator: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDesignSystemWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => new DesignSystemService(optsOf(d)),
    createRoutes: createDesignSystemRoutes,
    specs: DESIGN_SYSTEM_ROUTES,
    permissions: DESIGN_SYSTEM_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      // No materialization port exists in the module:
      // resolved tokens are a record only and live
      // stays false; with nothing published the answer
      // is honest NO_PUBLISHED_VERSION.
      materializationPort: false,
      // Reviewer/super-admin grant absent = denied;
      // version create/review/publish/yank and
      // audit/stats refuse tenant users, and the
      // contrast gate blocks a failing submit.
      reviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createColorControlWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => new ColorControlService(optsOf(d)),
    createRoutes: createColorControlRoutes,
    specs: COLOR_CONTROL_ROUTES,
    permissions: COLOR_CONTROL_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      // No materialization port exists in the module:
      // a brand assignment is a record with live:false
      // and materialization pending_unbound.
      materializationPort: false,
      // Reviewer/super-admin grant absent = denied;
      // palette review/yank and audit/stats refuse
      // tenant users, and the contrast gate blocks
      // create/apply on failing pairs.
      reviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createMobileRulesWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => new MobileRulesService(optsOf(d)),
    createRoutes: createMobileRulesRoutes,
    specs: MOBILE_RULES_ROUTES,
    permissions: MOBILE_RULES_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      syncPort: typeof (deps.syncPort
        ?? deps.service?.syncPort) === "function",
      // Reviewer/super-admin grant absent = denied;
      // draft sync without the port is honest 503 with
      // the draft kept, and no check is ever
      // device-verified here.
      reviewer: false,
      superAdmin: false,
      staffGrant: false,
      deviceVerified: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

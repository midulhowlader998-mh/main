/**
 * Steps 891-915 — magazine / landing page /
 * company site / gallery / CV site shared wiring
 * (coordinator merge; module tests 32+25+31+31+30
 * = 149/149 counted by the coordinator, no
 * collision in their own files).
 *
 * Spec paths translate to /api/v1: magazine 23,
 * landing page 18, company site 21, gallery 23,
 * CV site 21 — 106 operations, each exactly once;
 * catalog stays 49 (platform already discovered,
 * no phantom module name), router 3345 -> 3451.
 * Exact, parameter-pattern and literal/parameter
 * overlap collisions against the live surface and
 * inside the new surface were counted and are
 * zero, so no family needed a prefix and the old
 * surface is untouched; literal-first mounting is
 * kept anyway. Exactly three DELETEs exist in this
 * cycle (gallery item withdraw, CV entry and
 * skill removal — all soft, never hard delete).
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is a staff,
 * super_admin, qa, verifier or CV moderator by
 * claim — magazine/landing/company/gallery refuse
 * staff roles outright (audit/stats tenant_admin
 * only, landing stats tenant_admin, audit rows
 * filtered to the own tenant in all five), and CV
 * audit/stats/reinstate refuse everyone here
 * because the moderator role is never minted.
 * Nothing self-approves or self-publishes past a
 * gate (magazine four-eyes and landing
 * self-publish refusal stay in the modules).
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin act as tenant_admin on magazine,
 * landing page, company site and gallery, everyone
 * else is member on magazine and gallery and
 * viewer on landing page and company site; on CV
 * site every tenant member is cv_owner of their
 * own CV only. Age band and age class come from
 * the child-safety store per request
 * (adult/minor/unknown and child/teen/adult/
 * unknown); unknown age is never proven adult —
 * audience class is bound in the issue/page/site/
 * album definition itself, child-directed and
 * minor-depicting content stays behind the
 * modules' child-safety rules, entitled reading
 * stays behind the entitlement ports, and a CV
 * adult declaration is never age verification
 * (ageVerified false, claims
 * self_declared_unverified). No published,
 * entitled, stored, scanned, sent, verified or
 * staff claim in body or query reaches a module
 * as authority (each route factory overwrites
 * tenant/actor from the host context, and the
 * modules reject claim fields). Conversion rate
 * is never invented (landing conversionRate null).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere,
 * honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the magazine publish/entitlement ports
 * (issues stay publish_pending, never public,
 * entitled bodies withheld); the landing-page
 * publish/lead/entitlement ports (pages stay
 * publish_pending, leads not_sent, restricted
 * content withheld, conversionRate null); the
 * company-site publish/domain/storage/contact
 * ports (sites stay publish_pending, never public,
 * contact notification pending); the gallery
 * storage/scan/variant ports (items stay
 * pending_storage/pending_scan, mediaRef null,
 * albums cannot publish empty); the CV-site
 * publish/export ports (CVs stay publish_pending,
 * never public, export_pending with no file,
 * claims self_declared_unverified). Every JSON
 * answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  MagazineService, createMagazineRoutes,
  MAGAZINE_ROUTES,
} from "../modules/platform/magazine/index.js";
import {
  LandingPageService, createLandingPageRoutes,
  LANDING_PAGE_ROUTES,
} from "../modules/platform/landing-page/index.js";
import {
  CompanySiteService, createCompanySiteRoutes,
  COMPANY_SITE_ROUTES,
} from "../modules/platform/company-site/index.js";
import {
  GalleryService, createGalleryRoutes,
  GALLERY_ROUTES,
} from "../modules/platform/gallery/index.js";
import {
  CvSiteService, createCvSiteRoutes,
  CV_SITE_ROUTES,
} from "../modules/platform/cv-site/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { MAGAZINE_ROUTES, LANDING_PAGE_ROUTES,
  COMPANY_SITE_ROUTES, GALLERY_ROUTES, CV_SITE_ROUTES };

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

export const MAGAZINE_ROUTE_PERMISSIONS =
  permissionsFor(MAGAZINE_ROUTES);
export const LANDING_PAGE_ROUTE_PERMISSIONS =
  permissionsFor(LANDING_PAGE_ROUTES);
export const COMPANY_SITE_ROUTE_PERMISSIONS =
  permissionsFor(COMPANY_SITE_ROUTES);
export const GALLERY_ROUTE_PERMISSIONS =
  permissionsFor(GALLERY_ROUTES);
export const CV_SITE_ROUTE_PERMISSIONS =
  permissionsFor(CV_SITE_ROUTES);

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
      imported: _imp, merged: _mer, rendered: _ren,
      verified: _ver, reconciled: _rec, matched: _mat,
      published: _pub, entitled: _ent, indexed: _idx,
      confirmed: _con, sourceBound: _sb, storageBound: _stb,
      truthPortBound: _tpb, publishPortBound: _ppb,
      entitlementPortBound: _epb, ownerPortBound: _opb,
      filePortBound: _fpb, contentPortBound: _cpb,
      indexPortBound: _ipb, auditChain: _ach,
      opsObserver: _oo, docKeeper: _dk, qa: _qa,
      superAdmin: _sa, moderated: _mod, stored: _sto,
      sent: _sen, readerCount: _rc, views: _vw,
      installed: _ins, applied: _app, submitted: _sub,
      notificationSent: _ns, publishPortBound: _ppb2,
      moderationPortBound: _mpb, submissionPortBound: _spb,
      notificationPortBound: _npb, assetVerifyPortBound: _avb,
      applyPortBound: _apb, leadPortBound: _lpb,
      domainPortBound: _dpb, contactPortBound: _cpb2,
      scanPortBound: _spb2, variantPortBound: _vpb,
      exportPortBound: _xpb, conversionRate: _cr,
      claimStatus: _cs, ageVerified: _agv,
      adultDeclared: _ad, moderator: _mod2,
      mediaRef: _mr, fileRef: _fr, publicationRef: _pr,
      domainRef: _dr, deliveryRef: _dlr,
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
        // super-admin/ops-observer power cannot be
        // claimed by a tenant user, so staff work
        // stays denied.
        staffGrant: false,
        // Adult proof only from the child-safety
        // store band; unknown age is not adult.
        adultAttested: ageBand === "adult",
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
  // segment, stable within each class, so literals
  // (screen, audit, stats) are never captured as ids.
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



export function createMagazineWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  const entitlement = deps.entitlementPort
    ?? deps.service?.entitlementPort;
  return buildWiring({ deps,
    createService: (d) => new MagazineService(optsOf(d)),
    createRoutes: createMagazineRoutes,
    specs: MAGAZINE_ROUTES,
    permissions: MAGAZINE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      entitlementPort: typeof entitlement === "function",
      // Staff roles are refused by the module itself;
      // issues stay publish_pending and entitled
      // bodies stay withheld while ports are unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createLandingPageWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  const lead = deps.leadPort ?? deps.service?.leadPort;
  const entitlement = deps.entitlementPort
    ?? deps.service?.entitlementPort;
  return buildWiring({ deps,
    createService: (d) => new LandingPageService(optsOf(d)),
    createRoutes: createLandingPageRoutes,
    specs: LANDING_PAGE_ROUTES,
    permissions: LANDING_PAGE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      leadPort: typeof lead === "function",
      entitlementPort: typeof entitlement === "function",
      // Staff roles are refused by the module itself;
      // pages stay publish_pending, leads stay
      // not_sent and conversionRate stays null while
      // ports are unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCompanySiteWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  const domain = deps.domainPort ?? deps.service?.domainPort;
  const storage = deps.storagePort ?? deps.service?.storagePort;
  const contact = deps.contactPort ?? deps.service?.contactPort;
  return buildWiring({ deps,
    createService: (d) => new CompanySiteService(optsOf(d)),
    createRoutes: createCompanySiteRoutes,
    specs: COMPANY_SITE_ROUTES,
    permissions: COMPANY_SITE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      domainPort: typeof domain === "function",
      storagePort: typeof storage === "function",
      contactPort: typeof contact === "function",
      // Staff roles are refused by the module itself;
      // sites stay publish_pending and never public,
      // contact notification stays pending while
      // ports are unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createGalleryWiring(deps = {}) {
  const storage = deps.storagePort ?? deps.service?.storagePort;
  const scan = deps.scanPort ?? deps.service?.scanPort;
  const variant = deps.variantPort ?? deps.service?.variantPort;
  return buildWiring({ deps,
    createService: (d) => new GalleryService(optsOf(d)),
    createRoutes: createGalleryRoutes,
    specs: GALLERY_ROUTES,
    permissions: GALLERY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      storagePort: typeof storage === "function",
      scanPort: typeof scan === "function",
      variantPort: typeof variant === "function",
      // Staff roles are refused by the module itself;
      // items stay pending_storage/pending_scan with
      // mediaRef null while ports are unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCvSiteWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  const exp = deps.exportPort ?? deps.service?.exportPort;
  return buildWiring({ deps,
    createService: (d) => new CvSiteService(optsOf(d)),
    createRoutes: createCvSiteRoutes,
    specs: CV_SITE_ROUTES,
    permissions: CV_SITE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      exportPort: typeof exp === "function",
      // Moderator is never minted here = denied:
      // audit/stats/reinstate refuse tenant users,
      // CVs stay publish_pending, exports stay
      // export_pending and claims stay
      // self_declared_unverified while unbound.
      moderator: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

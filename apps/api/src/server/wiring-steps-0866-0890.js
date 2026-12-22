/**
 * Steps 866-890 — page builder / form builder /
 * template library / blog / news shared wiring
 * (coordinator merge; module tests 26+32+30+30+29
 * = 147/147 counted by the coordinator, no
 * collision in their own files).
 *
 * Spec paths translate to /api/v1: page builder
 * 15, form builder 14, template library 21, blog
 * 25, news 19 — 94 operations, each exactly once;
 * catalog stays 49 (platform already discovered,
 * no phantom module name), router 3251 -> 3345.
 * Exact, parameter-pattern and literal/parameter
 * overlap collisions against the live surface and
 * inside the new surface were counted and are
 * zero, so no family needed a prefix and the old
 * surface is untouched; literal-first mounting is
 * kept anyway. Exactly one DELETE exists in this
 * cycle (template-library installation revoke).
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is a super_admin
 * or ops_observer by claim — form-builder audit/
 * stats, template-library review/suspend/reinstate/
 * review-queue/audit/stats all refuse tenant users,
 * and page-builder/blog/news refuse staff roles
 * outright (their audit/stats are tenant_admin
 * only, audit rows filtered to the own tenant).
 * Nothing self-publishes or self-approves past a
 * gate (page/blog/news four-eyes stay in the
 * modules).
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin act as tenant_admin on all five
 * surfaces, everyone else is viewer on page
 * builder and member on form builder, template
 * library, blog and news. Age band and age class
 * come from the child-safety store per request
 * (adult/minor/unknown and child/teen/adult/
 * unknown); unknown age is never proven adult —
 * audience class is bound in the page/post/article
 * definition itself, and adult_only/entitled
 * reading stays behind the entitlement ports (news
 * adult body withheld while age verification is
 * unbound). No published, moderated, entitled,
 * stored, sent, installed, applied or staff claim
 * in body or query reaches a module as authority
 * (each route factory overwrites tenant/actor from
 * the host context, and the modules reject claim
 * fields). Reader/view counts are never invented
 * (news readerCount null / not_measured).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere,
 * honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the page-builder publish/storage/
 * entitlement ports (pages stay publish_pending,
 * never public, restricted blocks withheld); the
 * form-builder submission-store/notification/file-
 * validation ports (submissions stay pending,
 * notification not_sent, file submissions refused);
 * the template-library entitlement/storage/asset-
 * verify/apply ports (installs stay
 * pending_entitlement/pending_storage, review
 * publish cannot run without staff + asset verify,
 * site apply pending_unbound); the blog publish/
 * moderation/entitlement ports (posts stay
 * publish_pending, human-approved comments stay
 * moderation_pending and invisible, restricted
 * bodies withheld, subscription notification
 * pending_unwired); the news publish port
 * (articles stay publish_pending, never public,
 * readerCount null). Every JSON answer from this
 * file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  PageBuilderService, createPageBuilderRoutes,
  PAGE_BUILDER_ROUTES,
} from "../modules/platform/page-builder/index.js";
import {
  FormBuilderService, createFormBuilderRoutes,
  FORM_BUILDER_ROUTES,
} from "../modules/platform/form-builder/index.js";
import {
  TemplateLibraryService,
  createTemplateLibraryRoutes,
  TEMPLATE_LIBRARY_ROUTES,
} from "../modules/platform/template-library/index.js";
import {
  BlogService, createBlogRoutes, BLOG_ROUTES,
} from "../modules/platform/blog/index.js";
import {
  NewsService, createNewsRoutes, NEWS_ROUTES,
} from "../modules/platform/news/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { PAGE_BUILDER_ROUTES, FORM_BUILDER_ROUTES,
  TEMPLATE_LIBRARY_ROUTES, BLOG_ROUTES, NEWS_ROUTES };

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

export const PAGE_BUILDER_ROUTE_PERMISSIONS =
  permissionsFor(PAGE_BUILDER_ROUTES);
export const FORM_BUILDER_ROUTE_PERMISSIONS =
  permissionsFor(FORM_BUILDER_ROUTES);
export const TEMPLATE_LIBRARY_ROUTE_PERMISSIONS =
  permissionsFor(TEMPLATE_LIBRARY_ROUTES);
export const BLOG_ROUTE_PERMISSIONS =
  permissionsFor(BLOG_ROUTES);
export const NEWS_ROUTE_PERMISSIONS =
  permissionsFor(NEWS_ROUTES);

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
      applyPortBound: _apb,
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


export function createPageBuilderWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  const storage = deps.storagePort ?? deps.service?.storagePort;
  const entitlement = deps.entitlementPort
    ?? deps.service?.entitlementPort;
  return buildWiring({ deps,
    createService: (d) => new PageBuilderService(optsOf(d)),
    createRoutes: createPageBuilderRoutes,
    specs: PAGE_BUILDER_ROUTES,
    permissions: PAGE_BUILDER_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      storagePort: typeof storage === "function",
      entitlementPort: typeof entitlement === "function",
      // Staff roles are refused by the module itself;
      // pages stay publish_pending and restricted
      // blocks stay withheld while ports are unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createFormBuilderWiring(deps = {}) {
  const store = deps.submissionStorePort
    ?? deps.service?.submissionStorePort;
  const notify = deps.notificationPort
    ?? deps.service?.notificationPort;
  const file = deps.fileValidationPort
    ?? deps.service?.fileValidationPort;
  return buildWiring({ deps,
    createService: (d) => new FormBuilderService(optsOf(d)),
    createRoutes: createFormBuilderRoutes,
    specs: FORM_BUILDER_ROUTES,
    permissions: FORM_BUILDER_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      submissionStorePort: typeof store === "function",
      notificationPort: typeof notify === "function",
      fileValidationPort: typeof file === "function",
      // Super-admin grant absent = denied; audit/stats
      // refuse tenant users, submissions stay pending
      // and notification stays not_sent while the
      // store/notification ports are unbound.
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createTemplateLibraryWiring(deps = {}) {
  const entitlement = deps.entitlementPort
    ?? deps.service?.entitlementPort;
  const storage = deps.storagePort ?? deps.service?.storagePort;
  const assetVerify = deps.assetVerifyPort
    ?? deps.service?.assetVerifyPort;
  const apply = deps.applyPort ?? deps.service?.applyPort;
  return buildWiring({ deps,
    createService: (d) =>
      new TemplateLibraryService(optsOf(d)),
    createRoutes: createTemplateLibraryRoutes,
    specs: TEMPLATE_LIBRARY_ROUTES,
    permissions: TEMPLATE_LIBRARY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      entitlementPort: typeof entitlement === "function",
      storagePort: Boolean(storage)
        && typeof storage.get === "function",
      assetVerifyPort: typeof assetVerify === "function",
      applyPort: typeof apply === "function",
      // Ops-observer/super-admin grant absent =
      // denied; review/suspend/reinstate/review-queue/
      // audit/stats refuse tenant users, installs stay
      // pending_entitlement/pending_storage and site
      // apply stays pending_unbound while unbound.
      opsObserver: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createBlogWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  const moderation = deps.moderationPort
    ?? deps.service?.moderationPort;
  const entitlement = deps.entitlementPort
    ?? deps.service?.entitlementPort;
  return buildWiring({ deps,
    createService: (d) => new BlogService(optsOf(d)),
    createRoutes: createBlogRoutes,
    specs: BLOG_ROUTES,
    permissions: BLOG_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      moderationPort: typeof moderation === "function",
      entitlementPort: typeof entitlement === "function",
      // Staff roles are refused by the module itself;
      // posts stay publish_pending, human-approved
      // comments stay moderation_pending and invisible,
      // restricted bodies stay withheld while unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createNewsWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  return buildWiring({ deps,
    createService: (d) => new NewsService(optsOf(d)),
    createRoutes: createNewsRoutes,
    specs: NEWS_ROUTES,
    permissions: NEWS_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      // Staff roles are refused by the module itself;
      // articles stay publish_pending and never
      // public while the publish port is unbound;
      // readerCount stays null (not measured).
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

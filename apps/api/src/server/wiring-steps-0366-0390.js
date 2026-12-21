/**
 * Steps 366-390 — bilingual / offline draft / progress report /
 * digital shop / product catalog shared wiring (coordinator
 * merge; all five teams finished with no collision, module
 * tests 27+43+30+28+21 = 149/149 counted by the coordinator).
 *
 * Spec paths translate to /api/v1: bilingual 2 (exactly the
 * spec paths), offline draft 3 (exactly the spec paths),
 * progress report 3 (exactly the spec paths), digital shop 18
 * (the 4 spec paths plus the design-bound store/settings/
 * category/listing/purchase-intent/screen routes recorded in
 * the Architect design), product catalog 23 (the 4 spec paths
 * plus the design-bound asset/review/price/lifecycle/quote/
 * history/screen routes recorded in the Architect design) —
 * 49 operations, each exactly once; catalog stays 49
 * (platform/learning/shop already discovered), router
 * 1520 -> 1569. Hard delete: product asset removal only (the
 * asset metadata row; no file bytes exist in this module).
 *
 * Gates (existing catalog codes only, no new RBAC code; gate
 * necessary not sufficient, each module re-checks its own
 * table per request): bilingual is "authenticated" (any
 * signed-in role owns a locale preference; the translation-gap
 * count is shown only to platform_admin, derived in wiring.js
 * from the platform.system.configure grant). The four tenant
 * surfaces use tenant.resource.read — member (student),
 * viewer (guardian), manager (staff/teacher proof) and
 * owner/admin all hold it, and the module refuses the roles
 * its table excludes (offline drafts are owner-only whatever
 * the role; progress reports follow the learner/guardian/
 * teacher/admin table with small-group suppression inside the
 * module; digital-shop writes are store-owner-only, seller
 * verification and listing review need the reviewer grant
 * below and never the seller themself; product creation is
 * seller/institution_admin/owner, review is a non-owner
 * institution_admin/owner — product_reviewer is not bound to
 * self-registered accounts). Platform ops read-all is not
 * bound over tenant routes, so ops never sees tenant data
 * here.
 *
 * Reviewer grant (digital shop): the module asks
 * can(accountId, "shop.seller.verify" | "shop.listing.review"
 * | "shop.store.suspend" | "shop.audit.read"). Those are
 * module-internal names, not catalog codes; wiring.js maps
 * them per request from real tenant RBAC grants —
 * tenant.content.moderate (owner/admin/manager) covers
 * verify/review/suspend, tenant.audit.read covers audit read
 * — and passes the result as actor.shopGrants. The delegate
 * below binds service.can to that one actor for the duration
 * of the (synchronous) handler call, so a grant can never be
 * read for another account or tenant. A host-injected
 * deps.can or deps.service keeps its own can() untouched.
 *
 * Actor role derives from the session-bound tenant membership,
 * re-read per request (wiring.js): owner/admin keep their
 * names, manager->staff, member->student, viewer->guardian,
 * and a manager with real teacher proof acts as teacher
 * (steps 241-265 rule). Per-module mapping in wiring.js:
 * offline draft owner/admin->institution_admin, staff->
 * creator (content staff; drafts stay owner-scoped either
 * way), student/guardian/teacher keep their names; progress
 * report admin->institution_admin, owner/student/guardian/
 * teacher keep their names, staff stays staff and is refused
 * by the module table; product catalog admin->
 * institution_admin, owner keeps the name, staff/teacher->
 * seller, student/guardian->buyer, with age claims bound
 * from the child-safety store (unknown age never invented,
 * guardian consent only from a verified link). Guardian
 * child links are verified-only (child-safety verified plus
 * active guardian-link links; class-derived child ids are
 * NOT used). body/query role/tenant claims are stripped.
 *
 * Ports bound by wiring.js to real existing stores (every
 * number counted from recorded rows, never invented):
 * progress-report auditSink and product-catalog auditSink to
 * the per-tenant audit chain (fail-closed inside both
 * modules); progress source to course-catalog enrollments
 * (active only, pending_payment opens nothing), assessment
 * source to recorded assessment attempts (released complete
 * scores only, unreleased/pending-marking counted pending,
 * never a letter grade), mistake source to mistake-notebook
 * entries, guardianLinks to verified links, teacherScope/
 * classRoster/institutionScope to class memberships plus
 * subject teacher assignments. Bilingual catalog and the
 * offline recorded queue are the modules' own stores.
 *
 * Honestly unbound by default: bilingual preference
 * durability (in-memory store, preferenceDurable:false in
 * every answer until the host binds the
 * user_locale_preferences table); offline-draft encryption
 * at rest (no key configured, encryptionAtRest:false) and
 * audit chain (the module's internal audit log is real, it
 * is not the tenant chain); digital-shop paymentPort and
 * entitlementPort (purchase intents stay pending_payment,
 * confirm is honest 503, nothing is granted or called
 * bought) and audit chain (internal audit log only);
 * progress-report fileExporter (export is honest 503
 * EXPORT_UNAVAILABLE, the failed attempt is recorded, no
 * invented file link); product-catalog entitlements and
 * fileDelivery (asset delivery is honest 503, no invented
 * URL, assetRef never leaves the server). Every JSON answer
 * from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  createBilingualService, createBilingualRoutes,
  BILINGUAL_ROUTES,
} from "../modules/platform/bilingual/index.js";
import {
  createOfflineDraftService, createOfflineDraftRoutes,
  OFFLINE_DRAFT_ROUTES,
} from "../modules/platform/offline-draft/index.js";
import {
  ProgressReportService, createProgressReportRoutes,
  PROGRESS_REPORT_ROUTES,
} from "../modules/learning/progress-report/index.js";
import {
  DigitalShopService, createDigitalShopRoutes,
  DIGITAL_SHOP_ROUTES,
} from "../modules/shop/digital-shop/index.js";
import {
  ProductCatalogService, createProductCatalogRoutes,
  PRODUCT_CATALOG_ROUTES,
} from "../modules/shop/product-catalog/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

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

export const BILINGUAL_ROUTE_PERMISSIONS =
  permissionsFor(BILINGUAL_ROUTES, () => "authenticated");
export const OFFLINE_DRAFT_ROUTE_PERMISSIONS =
  permissionsFor(OFFLINE_DRAFT_ROUTES);
export const PROGRESS_REPORT_ROUTE_PERMISSIONS =
  permissionsFor(PROGRESS_REPORT_ROUTES);
export const DIGITAL_SHOP_ROUTE_PERMISSIONS =
  permissionsFor(DIGITAL_SHOP_ROUTES);
export const PRODUCT_CATALOG_ROUTE_PERMISSIONS =
  permissionsFor(PRODUCT_CATALOG_ROUTES);

function buildWiring({ deps, createService, createRoutes, specs,
  permissions, portsBound, tenantRequired = true,
  defaultRole = "student", beforeHandle = null }) {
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
    if (tenantRequired && !actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    const body = { ...(ctx.body ?? {}) };
    delete body.role;
    delete body.tenantId;
    if (beforeHandle) beforeHandle(service, actor);
    const res = await handle({ method, path, actor,
      tenantId: actor.tenantId ?? null, body,
      query: cleanQuery,
      headers: { "x-device-token": ctx.headers?.["x-device-token"] } });
    // A >=400 answer carrying data and no error is a recorded
    // outcome, not a failure (offline-draft conflict 409 /
    // failed 422 receipts): return it intact so the receipt —
    // conflictId included — reaches the caller.
    if (res.status >= 400 && res.body?.error) {
      const err = res.body?.error;
      if (err && typeof err === "object") {
        // Digital-shop errors carry messageBn/messageEn; give
        // migrationHttpError the {bn,en} shape every other
        // module uses so neither language is lost.
        if (err.message === undefined &&
            (err.messageBn !== undefined ||
             err.messageEn !== undefined))
          err.message = { bn: err.messageBn, en: err.messageEn };
        if (err.detail !== undefined && err.details === undefined)
          err.details = err.detail;
      }
      throw migrationHttpError(res);
    }
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body))
      return { status: res.status, body: { ...res.body, portsBound } };
    return { status: res.status, body: res.body };
  };
  const routes = specs.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createBilingualWiring(deps = {}) {
  const service = deps.service ?? createBilingualService({
    extraEntries: deps.extraEntries ?? [],
    legacyEntries: deps.legacyEntries ?? [],
    ...(deps.preferenceStore
      ? { preferenceStore: deps.preferenceStore } : {}),
  });
  return buildWiring({ deps: { ...deps, service },
    createService: () => service,
    createRoutes: createBilingualRoutes,
    specs: BILINGUAL_ROUTES,
    permissions: BILINGUAL_ROUTE_PERMISSIONS,
    tenantRequired: false,
    defaultRole: "member",
    portsBound: Object.freeze({
      catalog: true,
      preferenceStore: true,
      // Honest durability flag: false while the in-memory
      // store is bound, true only for a host durable store.
      preferenceDurable: service.preferenceDurable === true,
      audit: false,
    }) });
}

export function createOfflineDraftWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createOfflineDraftService(opts);
    },
    createRoutes: createOfflineDraftRoutes,
    specs: OFFLINE_DRAFT_ROUTES,
    permissions: OFFLINE_DRAFT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      recordedQueue: true,
      encryptionAtRest: Boolean(deps.encryptionKey),
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createProgressReportWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new ProgressReportService(opts);
    },
    createRoutes: createProgressReportRoutes,
    specs: PROGRESS_REPORT_ROUTES,
    permissions: PROGRESS_REPORT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
      progressSource: bound(deps, "progressSource"),
      assessmentSource: bound(deps, "assessmentSource"),
      mistakeSource: bound(deps, "mistakeSource"),
      guardianLinks: bound(deps, "guardianLinks"),
      teacherScope: bound(deps, "teacherScope"),
      classRoster: bound(deps, "classRoster"),
      institutionScope: bound(deps, "institutionScope"),
      fileExporter: bound(deps, "fileExporter"),
    }) });
}

export function createDigitalShopWiring(deps = {}) {
  // Host-injected service/can keeps its own reviewer check;
  // otherwise can() is bound per request to the actor's real
  // tenant grants (actor.shopGrants from wiring.js).
  const hostCan = typeof deps.can === "function" ||
    Boolean(deps.service);
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new DigitalShopService(opts);
    },
    createRoutes: createDigitalShopRoutes,
    specs: DIGITAL_SHOP_ROUTES,
    permissions: DIGITAL_SHOP_ROUTE_PERMISSIONS,
    beforeHandle: hostCan ? null : (service, actor) => {
      const grants = new Set(actor.shopGrants ?? []);
      service.can = (accountId, code) =>
        accountId === actor.accountId && grants.has(code);
    },
    portsBound: Object.freeze({
      reviewerGrant: true,
      paymentPort: bound(deps, "paymentPort"),
      entitlementPort: bound(deps, "entitlementPort"),
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createProductCatalogWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new ProductCatalogService(opts);
    },
    createRoutes: createProductCatalogRoutes,
    specs: PRODUCT_CATALOG_ROUTES,
    permissions: PRODUCT_CATALOG_ROUTE_PERMISSIONS,
    defaultRole: "buyer",
    portsBound: Object.freeze({
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
      entitlements: bound(deps, "entitlements"),
      fileDelivery: bound(deps, "fileDelivery"),
    }) });
}

/**
 * Steps 766-790 — cost control / language RTL /
 * currency / country payments / legal pages shared
 * wiring (coordinator merge; all five teams finished
 * with no collision in their own files, module tests
 * 35+31+36+34+34 = 170/170 counted by the
 * coordinator).
 *
 * Spec paths translate to /api/v1: cost control 13,
 * language RTL 17, currency 12, country payments 10,
 * legal pages 17 — 69 operations, each exactly once;
 * catalog stays 49 (platform already discovered, no
 * phantom module name), router 2895 -> 2964. Exact,
 * parameter-pattern and literal/parameter overlap
 * collisions against the live surface were counted
 * and are zero, and internal collisions are zero
 * too, so no family needed a prefix. Internal literal
 * segments (cost budgets/alerts/summary/evaluate-all,
 * language locales/resolve/translations/
 * tenant-preference/me/screen, currency summary/
 * registry/settings/format/parse/calculate/rate/
 * convert, country methods/availability/initiate/
 * attempts/summary, legal versions/pages/me/screen)
 * mount before :alertRef/:proposalRef/:budgetRef/
 * :code/:country/:methodKey/:attemptRef/:slug/
 * :version segments so a literal is never captured
 * as an id. No DELETE exists in this cycle.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is an
 * ops_manager, super_admin, translator, reviewer,
 * finance_manager or payments_manager by claim —
 * budget proposal/approval/rejection, translation
 * submit/review/withdraw, locale status, quote list,
 * country method configuration, legal version
 * create/patch/submit/review/reopen/publish/withdraw
 * and every audit/stats surface refuse tenant users,
 * so nothing self-approves, self-reviews or
 * self-publishes past a gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * privileged members (owner/admin/staff/teacher) act
 * as ops_operator on the cost surface; owner/admin
 * act as tenant_admin on the language, currency and
 * legal surfaces and as institution_admin on the
 * country-payments surface; everyone else is member
 * (buyer on country payments, own attempts only) and
 * a plain member carries no cost role and is refused
 * there. Age band and age class come from the
 * child-safety store per request (adult/minor/unknown
 * and child/teen/adult/unknown); unknown age is
 * never proven adult, and the country-payments age
 * port stays unbound so age is honestly unknown
 * there. No adult, money, licence, KYC or ops claim
 * in body or query reaches a module as authority
 * (each route factory overwrites tenant/actor from
 * the host context, and the modules reject claim
 * fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the cost usage, notification and
 * enforcement ports (spend stays unknown with null
 * amounts, nothing is sent, no cap action is
 * applied, and no budget can even be proposed
 * without an ops-manager grant); the language
 * translator/reviewer/super-admin grants (only bn/en
 * are live, ar/ur/fa/he stay planned RTL with zero
 * reviewed coverage, machine text stays
 * machine_unreviewed); the currency exchange-rate
 * port (rate and conversion stay known:false with
 * rate and convertedMinor null, quoteOnly, never a
 * made-up rate); the country-payments provider,
 * licence, KYC and age ports (no method can be
 * configured or enabled, availability cannot be
 * proven, nothing is ever paid); the legal reviewer/
 * super-admin grants (no page is published, every
 * page answers not_published, legalAdvice false and
 * lawyerReviewProven false). Every JSON answer from
 * this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  CostControlService, createCostControlRoutes,
  COST_CONTROL_ROUTES,
} from "../modules/platform/cost-control/index.js";
import {
  LanguageRtlService, createLanguageRtlRoutes,
  LANGUAGE_RTL_ROUTES,
} from "../modules/platform/language-rtl/index.js";
import {
  CurrencyService, createCurrencyRoutes,
  CURRENCY_ROUTES,
} from "../modules/platform/currency/index.js";
import {
  CountryPaymentsService, createCountryPaymentsRoutes,
  COUNTRY_PAYMENTS_ROUTES,
} from "../modules/platform/country-payments/index.js";
import {
  LegalPagesService, createLegalPagesRoutes,
  LEGAL_PAGES_ROUTES,
} from "../modules/platform/legal-pages/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { COST_CONTROL_ROUTES, LANGUAGE_RTL_ROUTES,
  CURRENCY_ROUTES, COUNTRY_PAYMENTS_ROUTES,
  LEGAL_PAGES_ROUTES };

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




export const COST_CONTROL_ROUTE_PERMISSIONS =
  permissionsFor(COST_CONTROL_ROUTES);
export const LANGUAGE_RTL_ROUTE_PERMISSIONS =
  permissionsFor(LANGUAGE_RTL_ROUTES);
export const CURRENCY_ROUTE_PERMISSIONS =
  permissionsFor(CURRENCY_ROUTES);
export const COUNTRY_PAYMENTS_ROUTE_PERMISSIONS =
  permissionsFor(COUNTRY_PAYMENTS_ROUTES);
export const LEGAL_PAGES_ROUTE_PERMISSIONS =
  permissionsFor(LEGAL_PAGES_ROUTES);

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
      isFinanceManager: _ifm, isPaymentsManager: _ipm,
      isTranslator: _itr, isReviewerClaim: _irc,
      licenceVerified: _lv, kycLevel: _kyc, ageYears: _ay,
      paid: _paid, rate: _rate, exchangeRate: _xr,
      legalAdvice: _la, lawyerReviewProven: _lrp,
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
        // qa/super-admin power cannot be claimed by a
        // tenant user.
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
  // Static segments before :id segments, segment by
  // segment, stable within each class, so incident
  // status/screen (and the other literals) is never
  // captured as an id.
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

export function createCostControlWiring(deps = {}) {
  const usage = deps.usagePort ?? deps.service?.usagePort;
  const notify = deps.notificationPort
    ?? deps.service?.notificationPort;
  const enforce = deps.enforcementPort
    ?? deps.service?.enforcementPort;
  return buildWiring({ deps,
    createService: (d) => new CostControlService(optsOf(d)),
    createRoutes: createCostControlRoutes,
    specs: COST_CONTROL_ROUTES,
    permissions: COST_CONTROL_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      usagePort: typeof usage === "function",
      notificationPort: typeof notify === "function",
      enforcementPort: typeof enforce === "function",
      // Ops-manager/super-admin grant absent = denied;
      // budget proposal/approval/rejection and
      // audit/stats refuse tenant operators, spend
      // stays unknown with null amounts, nothing is
      // sent and no cap action is applied.
      opsManager: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createLanguageRtlWiring(deps = {}) {
  const locales = deps.service?.locales;
  const rtlLive = locales
    ? [...locales.values()].some((l) =>
        l.direction === "rtl" && l.status === "live")
    : false;
  return buildWiring({ deps,
    createService: (d) => new LanguageRtlService(optsOf(d)),
    createRoutes: createLanguageRtlRoutes,
    specs: LANGUAGE_RTL_ROUTES,
    permissions: LANGUAGE_RTL_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      // Translator/reviewer/super-admin grant absent =
      // denied; only bn/en are live, ar/ur/fa/he stay
      // planned RTL, machine text stays
      // machine_unreviewed and nothing self-reviews.
      rtlLive,
      translator: false,
      reviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCurrencyWiring(deps = {}) {
  const port = deps.exchangeRatePort
    ?? deps.service?.exchangeRatePort;
  return buildWiring({ deps,
    createService: (d) => new CurrencyService(optsOf(d)),
    createRoutes: createCurrencyRoutes,
    specs: CURRENCY_ROUTES,
    permissions: CURRENCY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      exchangeRatePort: typeof port === "function",
      // Finance-manager/super-admin grant absent =
      // denied; quote list and audit/stats refuse
      // tenant users, and with the rate port unbound
      // every rate/conversion stays known:false with
      // null rate and convertedMinor, quoteOnly.
      quoteOnly: true,
      financeManager: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCountryPaymentsWiring(deps = {}) {
  const provider = deps.providerPort
    ?? deps.service?.providerPort;
  const licence = deps.licencePort
    ?? deps.service?.licencePort;
  const kyc = deps.kycPort ?? deps.service?.kycPort;
  const age = deps.agePort ?? deps.service?.agePort;
  return buildWiring({ deps,
    createService: (d) =>
      new CountryPaymentsService(optsOf(d)),
    createRoutes: createCountryPaymentsRoutes,
    specs: COUNTRY_PAYMENTS_ROUTES,
    permissions: COUNTRY_PAYMENTS_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      providerPort: typeof provider === "function",
      licencePort: typeof licence === "function",
      kycPort: typeof kyc === "function",
      agePort: typeof age === "function",
      // Payments-manager/super-admin grant absent =
      // denied; method configuration and audit/stats
      // refuse tenant users, no method can be enabled
      // without a verified licence, and nothing is
      // ever paid without provider proof.
      paymentsManager: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createLegalPagesWiring(deps = {}) {
  const current = deps.service?.current;
  const published = current
    ? [...current.values()].some((v) => v != null)
    : false;
  return buildWiring({ deps,
    createService: (d) => new LegalPagesService(optsOf(d)),
    createRoutes: createLegalPagesRoutes,
    specs: LEGAL_PAGES_ROUTES,
    permissions: LEGAL_PAGES_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      // Reviewer/super-admin grant absent = denied; no
      // version can be created, reviewed or published
      // by a tenant user, so no page is published and
      // consent has nothing to bind to. The text is
      // not legal advice and no lawyer review is
      // proven.
      published,
      legalAdvice: false,
      lawyerReviewProven: false,
      reviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

/**
 * Wave 13 Dev2 — sso + ads + automation + analytics HTTP wiring.
 *
 * Permission model (only codes already in the RBAC catalog; every
 * dotted gate is proven catalog-backed at boot below, so a typo
 * fails startup instead of denying everyone as unknown_permission):
 *
 *  - sso: client registry + authorize/consent are "authenticated"
 *    (owner / end user is always the session account; another
 *    owner's client is a 404 in the module). Token / revoke /
 *    introspect are "public:signature-verified": no session, the
 *    module handler verifies client credentials (Basic or JSON
 *    body) and PKCE itself, exactly like a signed webhook. Userinfo
 *    is "public" and verifies the Bearer access token in-handler.
 *    Authorize is authenticated rather than public because public
 *    routes never see a verified session in this server; an
 *    anonymous caller gets 401 and the web UI sends them to login
 *    first, then retries. `prompt=login` is satisfied only by a
 *    host-derived fact: the session itself is younger than
 *    ssoDeps.reauthWindowMs (default 5 min, from identity's session
 *    record) — never a client-supplied flag. Userinfo claims come
 *    from identity's private profile mapped through the module's
 *    scope allowlist (name/picture/locale/email/email_verified);
 *    a caller-supplied ssoDeps.userProfileProvider overrides it.
 *    Responses keep the server envelope ({ data, requestId }), so
 *    OAuth fields live under data.*; errors keep the module code
 *    plus details.oauthError. JSON bodies only (server-wide rule);
 *    form-encoded OAuth posts are not accepted yet.
 *
 *  - ads: platform-wide advertiser accounts owned by a session
 *    account (no tenant context). Owner flows are "authenticated"
 *    with wiring-level ownership pre-checks: a non-owner probing
 *    another advertiser/campaign/ad gets the same 404 as a missing
 *    one. Review + suspension takedowns are
 *    platform.content.moderate (reviewers still cannot review
 *    their own submissions — module rule); audit reads are
 *    platform.audit.read; report/event reads for others need
 *    moderate or audit.read. Serving (GET /ads/eligible) is public
 *    and context-validated by the module (category/language/
 *    ageBand only; sensitive keys are refused loudly).
 *    Impression/click recording is authenticated: the viewer is
 *    the session account (viewerKey/viewerUserId/ipKey/isBot in
 *    the body are never read — ip comes from the resolved client
 *    IP, isBot only from an injected adsDeps.botDetector), so an
 *    anonymous click farm cannot mint billable events and the
 *    advertiser's own traffic is invalid self_traffic. Anonymous
 *    ad-event ingestion is therefore not offered. Advertiser
 *    listing is tracked in this layer (the module has no
 *    list-by-owner): advertisers created over HTTP, seeded via
 *    adsDeps.knownAdvertisers, or found in an injected service's
 *    advertisers map.
 *
 *  - automation: tenant-bound. Workflow/run/template-install
 *    powers are tenant.integration.manage (owner/admin; workflows
 *    carry secretRefs and run payloads, so member/viewer/manager
 *    get nothing), always in the session-bound tenant — body
 *    tenantId/actorId are never read and another tenant's ids are
 *    404. The catalogue and approved-template list are
 *    authenticated (own-tenant pending templates are included
 *    only for integration managers of the bound tenant). Template
 *    review is platform.content.moderate (author self-review
 *    still refused by the module); definition registration and
 *    per-tenant quota setting are platform.system.configure.
 *    Manual HTTP triggering only fires manual-trigger workflows:
 *    event/schedule/webhook workflows cannot be faked through it.
 *    Inbound webhooks are public:signature-verified under
 *    /automation/tenants/:tenantId/workflows/:id/webhook (the
 *    tenant id in the path is addressing, not authority — the
 *    HMAC signature over the raw body is; headers
 *    x-automation-signature + x-automation-event-id). Without an
 *    injected automationDeps.secretResolver the module answers
 *    NO_HANDLER 503 and nothing runs. Paid template installs need
 *    automationDeps.paymentVerifier({ accountId, tenantId,
 *    template, paymentRef }) returning the host-verified
 *    confirmation; a body paymentConfirmation is never read, so
 *    without a verifier paid installs stay 402 PAYMENT_REQUIRED.
 *    No handlers are injected by default: handlerRequired steps
 *    end no_handler, never fake success (host injects
 *    automationDeps.handlers). There is no scheduler/worker here:
 *    queued/waiting runs advance only via POST runs/:id/execute.
 *
 *  - analytics: tenant-bound, tenantId forced to the session-bound
 *    tenant on every call (body/query tenantId never read).
 *    Ingestion is tenant.integration.manage (owner/admin
 *    instrumentation; subjectId stays pseudonymous and PII is
 *    rejected by the module). Aggregation reads are
 *    tenant.audit.read (owner/admin/manager), export is
 *    tenant.data.export (owner/admin), and privacy mutations
 *    (opt-out/opt-in/erase/purge) are tenant.data.delete (owner
 *    only) because they act on arbitrary pseudonymous identities.
 *    Kill-switches never gate privacy operations (module rule).
 *
 *  - every module kill-switch: GET platform.audit.read,
 *    POST platform.kill_switch.toggle, actor = session account,
 *    disabling requires a reason (module rule).
 *
 * Persistence honesty: defaults are the modules' in-memory stores,
 * so createWiredApp({ persistent: true }) also requires injected
 * sso/ads/automation/analytics services.
 */
import { HttpError } from "./errors.js";
import { PERMISSION_BY_CODE } from "../modules/rbac/catalog.js";
import { SsoService, createSsoRoutes } from "../modules/sso/index.js";
import { AdsService } from "../modules/ads/index.js";
import { AutomationService } from "../modules/automation/index.js";
import { AnalyticsService } from "../modules/analytics/index.js";

export const GROWTH_MODULES = Object.freeze(
  ["sso", "ads", "automation", "analytics"]);

const STATUS_BY_CODE = {
  NOT_FOUND: 404, CLIENT_NOT_FOUND: 404, WORKFLOW_NOT_FOUND: 404,
  RUN_NOT_FOUND: 404, TEMPLATE_NOT_FOUND: 404,
  FORBIDDEN: 403, SELF_REVIEW: 403, SENSITIVE_TARGETING_FORBIDDEN: 403,
  SIGNATURE_INVALID: 401,
  PAYMENT_REQUIRED: 402,
  EVENT_ID_CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409,
  VERSION_CONFLICT: 409, DEFINITION_EXISTS: 409, VERSION_NOT_NEWER: 409,
  INVALID_STATE: 422, WORKFLOW_NOT_ENABLED: 422, TRIGGER_MISMATCH: 422,
  TEMPLATE_NOT_APPROVED: 422, TEMPLATE_NOT_PENDING: 422,
  RUN_TERMINAL: 422, SECRET_MAPPING_REQUIRED: 422,
  VALIDATION_FAILED: 422, PII_REJECTED: 422,
  TENANT_CAPACITY: 429,
  MODULE_DISABLED: 503, NO_HANDLER: 503, SECRET_NOT_FOUND: 503,
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  402: "পেমেন্ট প্রয়োজন",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate a module error (code only, no status) into HttpError. */
export function growthHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    const status = Number.isInteger(err.status) ? err.status
      : STATUS_BY_CODE[err.code] ??
        (err.code.endsWith("_NOT_FOUND") ? 404 : 400);
    const details = {};
    if (Array.isArray(err.errors)) details.errors = err.errors;
    if (Array.isArray(err.missing)) details.missing = err.missing;
    if (typeof err.reason === "string") details.reason = err.reason;
    if (typeof err.oauthError === "string") details.oauthError = err.oauthError;
    return new HttpError(status, err.code, String(err.message ?? err.code),
      BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const bad = (code, en) => new HttpError(400, code, en, BN_BY_STATUS[400]);
const notFound = (what) => new HttpError(404, "NOT_FOUND",
  `${what} not found`, BN_BY_STATUS[404]);

function intQuery(value, field) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw bad("INVALID_QUERY", `${field} must be an integer`);
  return n;
}

/**
 * SSO userinfo claims from identity, through the scope allowlist.
 * Shared with wiring.js: a Postgres-hydrated SsoService is injected
 * as a ready service, so the provider must be attached there too —
 * otherwise userinfo silently loses its claims in database mode.
 */
export function identityUserProfileProvider(identity) {
  return async (userId) => {
    try {
      const p = await identity.getPrivateProfile(userId);
      return {
        name: p.displayName, picture: p.avatarUrl, locale: p.locale,
        email: p.email, email_verified: p.emailVerified,
      };
    } catch {
      // Closed/unknown account: release no claims beyond sub.
      return {};
    }
  };
}

/**
 * Construct (or accept injected) sso/ads/automation/analytics
 * services and register their routes. Returns the services.
 */
export function registerGrowthModules(app, {
  identity = null, rbac, now = null,
  ssoDeps = {}, adsDeps = {}, automationDeps = {}, analyticsDeps = {},
} = {}) {
  const nowDate = now ?? (() => new Date());
  const msNow = () => nowDate().getTime();
  const isoNow = () => nowDate().toISOString();
  const canPlatform = (accountId, code) =>
    Boolean(accountId) && rbac.can(accountId, code, { tenantId: null });
  const canTenant = (ctx, code) => Boolean(ctx.accountId && ctx.tenantId) &&
    rbac.can(ctx.accountId, code, { tenantId: ctx.tenantId });

  // ---- services -----------------------------------------------------
  const { service: ssoService, reauthWindowMs = 5 * 60_000, ...ssoOpts } = ssoDeps;
  if (!Number.isFinite(reauthWindowMs) || reauthWindowMs <= 0) {
    throw new TypeError("ssoDeps.reauthWindowMs must be a positive number of ms");
  }
  const sso = ssoService ?? new SsoService({
    now: msNow,
    ...(identity && !ssoOpts.userProfileProvider
      ? { userProfileProvider: identityUserProfileProvider(identity) }
      : {}),
    ...ssoOpts,
  });
  const { service: adsService, botDetector = null, knownAdvertisers = [],
    ...adsOpts } = adsDeps;
  if (botDetector !== null && typeof botDetector !== "function") {
    throw new TypeError("adsDeps.botDetector must be a function or null");
  }
  const ads = adsService ?? new AdsService({ now: isoNow, ...adsOpts });
  const { service: automationService, paymentVerifier = null,
    ...automationOpts } = automationDeps;
  if (paymentVerifier !== null && typeof paymentVerifier !== "function") {
    throw new TypeError("automationDeps.paymentVerifier must be a function or null");
  }
  const automation = automationService ??
    new AutomationService({ now: nowDate, ...automationOpts });
  const { service: analyticsService, ...analyticsOpts } = analyticsDeps;
  const analytics = analyticsService ??
    new AnalyticsService({ now: msNow, ...analyticsOpts });

  const wrap = (status, fn) => async (ctx) => {
    try {
      const body = await fn(ctx);
      // A handler may return { __status, body } for dynamic status
      // (duplicate delivery, deduplicated run, ...).
      if (body && typeof body === "object" && Number.isInteger(body.__status)) {
        return { status: body.__status, body: body.body };
      }
      return { status, body };
    } catch (err) {
      throw growthHttpError(err);
    }
  };
  const route = (method, path, permission, status, fn) =>
    ({ method, path, permission, handler: wrap(status, fn) });
  const AUTH = "authenticated";
  const PUBLIC = "public";
  const SIGNED = "public:signature-verified";
  const MOD = "platform.content.moderate";
  const KILL = "platform.kill_switch.toggle";
  const AUDIT = "platform.audit.read";
  const CONFIGURE = "platform.system.configure";
  const INT = "tenant.integration.manage";

  const killRoutes = (prefix, service, setFlag = null) => [
    route("GET", `${prefix}/kill-switch`, AUDIT, 200,
      () => service.killSwitch.snapshot()),
    route("POST", `${prefix}/kill-switch`, KILL, 200, (ctx) => {
      if (typeof ctx.body?.enabled !== "boolean") {
        throw bad("INVALID_FIELD", "enabled must be a boolean");
      }
      const opts = { by: ctx.accountId, reason: ctx.body.reason ?? null };
      return setFlag
        ? setFlag(ctx.body.flag, ctx.body.enabled, opts)
        : service.killSwitch.set(ctx.body.flag, ctx.body.enabled, opts);
    }),
  ];

  const mount = (name, routes) => {
    for (const r of routes) {
      if (r.permission.includes(".") && r.permission !== SIGNED &&
          !PERMISSION_BY_CODE.has(r.permission)) {
        throw new TypeError(
          `growth-wiring: ${r.method} ${r.path} gate ${r.permission} ` +
          `is not in the RBAC catalog (${name})`);
      }
    }
    app.registry.registerModule({ name, routes });
  };

  // ================================ sso ===============================
  const ssoHandle = createSsoRoutes(sso);
  const reauthenticated = async (ctx) => {
    if (!identity || !ctx.accountId || !ctx.sessionId) return false;
    try {
      const sessions = await identity.listSessions(ctx.accountId, { currentSessionId: ctx.sessionId, includeEnded: false });
      const mine = sessions.find((s) => s.id === ctx.sessionId);
      return Boolean(mine) &&
        msNow() - Date.parse(mine.createdAt) <= reauthWindowMs;
    } catch {
      return false;
    }
  };
  const ssoCall = (method, subPath, { auth = true, reauth = false } = {}) =>
    async (ctx) => {
      const result = await ssoHandle({
        method,
        path: `/sso${subPath(ctx)}`,
        query: ctx.query ?? {},
        body: ctx.body ?? {},
        headers: ctx.headers ?? {},
        authUserId: auth ? ctx.accountId : null,
        reauthenticated: reauth ? await reauthenticated(ctx) : false,
      });
      if (result.status >= 400) {
        const err = new HttpError(result.status,
          result.body?.code ?? "SSO_ERROR",
          String(result.body?.error_description ?? "sso request failed"),
          BN_BY_STATUS[result.status] ?? BN_BY_STATUS[400],
          result.body?.error ? { oauthError: result.body.error } : undefined);
        if (result.headers?.["www-authenticate"]) {
          err.headers = { "www-authenticate": result.headers["www-authenticate"] };
        }
        throw err;
      }
      return { __status: result.status, body: result.body };
    };
  const SSO = "/api/v1/sso";
  mount("sso", [
    route("POST", `${SSO}/clients`, AUTH, 201, (ctx) => sso.registerClient(
      ctx.accountId,
      pick(ctx.body, ["name", "clientType", "redirectUris", "allowedScopes",
        "homepageUrl", "logoUrl"]))),
    route("GET", `${SSO}/clients`, AUTH, 200,
      (ctx) => ({ clients: sso.listClients(ctx.accountId) })),
    route("GET", `${SSO}/clients/:id`, AUTH, 200,
      (ctx) => ({ client: sso.getClient(ctx.accountId, ctx.params.id) })),
    route("PATCH", `${SSO}/clients/:id`, AUTH, 200, async (ctx) => ({
      client: await sso.updateClient(ctx.accountId, ctx.params.id,
        pick(ctx.body, ["name", "redirectUris", "allowedScopes",
          "homepageUrl", "logoUrl"])),
    })),
    route("POST", `${SSO}/clients/:id/rotate-secret`, AUTH, 200,
      (ctx) => sso.rotateClientSecret(ctx.accountId, ctx.params.id)),
    route("POST", `${SSO}/clients/:id/disable`, AUTH, 200,
      (ctx) => sso.disableClient(ctx.accountId, ctx.params.id)),
    route("POST", `${SSO}/clients/:id/enable`, AUTH, 200,
      async (ctx) => ({ client: await sso.enableClient(ctx.accountId, ctx.params.id) })),
    route("GET", `${SSO}/authorize`, AUTH, 200,
      ssoCall("GET", () => "/authorize", { reauth: true })),
    route("POST", `${SSO}/authorize/approve`, AUTH, 200,
      ssoCall("POST", () => "/authorize/approve", { reauth: true })),
    route("POST", `${SSO}/authorize/deny`, AUTH, 200,
      ssoCall("POST", () => "/authorize/deny")),
    route("POST", `${SSO}/token`, SIGNED, 200,
      ssoCall("POST", () => "/token", { auth: false })),
    route("POST", `${SSO}/revoke`, SIGNED, 200,
      ssoCall("POST", () => "/revoke", { auth: false })),
    route("POST", `${SSO}/introspect`, SIGNED, 200,
      ssoCall("POST", () => "/introspect", { auth: false })),
    route("GET", `${SSO}/userinfo`, PUBLIC, 200,
      ssoCall("GET", () => "/userinfo", { auth: false })),
    route("GET", `${SSO}/consents`, AUTH, 200,
      (ctx) => ({ consents: sso.listConsents(ctx.accountId) })),
    route("DELETE", `${SSO}/consents/:clientId`, AUTH, 200,
      (ctx) => sso.revokeConsent(ctx.accountId, ctx.params.clientId)),
    ...killRoutes(SSO, sso),
  ]);

  // ================================ ads ===============================
  const advertiserOwners = new Map(); // ownerId -> Set<advertiserId>
  const trackAdvertiser = (ownerId, id) => {
    if (!advertiserOwners.has(ownerId)) advertiserOwners.set(ownerId, new Set());
    advertiserOwners.get(ownerId).add(id);
  };
  for (const known of knownAdvertisers) {
    if (known && typeof known.id === "string" && typeof known.ownerId === "string") {
      trackAdvertiser(known.ownerId, known.id);
    }
  }
  const isAdsOps = (ctx) =>
    canPlatform(ctx.accountId, MOD) || canPlatform(ctx.accountId, AUDIT);
  // Owner-or-ops read access; everyone else sees a plain 404.
  const advertiserFor = (ctx, id, { ownerOnly = false } = {}) => {
    let adv;
    try { adv = ads.getAdvertiser(id); } catch { throw notFound("advertiser"); }
    if (adv.ownerId === ctx.accountId) return adv;
    if (!ownerOnly && isAdsOps(ctx)) return adv;
    throw notFound("advertiser");
  };
  const campaignFor = (ctx, id, opts) => {
    let campaign;
    try { campaign = ads.getCampaign(id); } catch { throw notFound("campaign"); }
    advertiserFor(ctx, campaign.advertiserId, opts);
    return campaign;
  };
  const adFor = (ctx, id, opts) => {
    let ad;
    try { ad = ads.getAd(id); } catch { throw notFound("ad"); }
    advertiserFor(ctx, ad.advertiserId, opts);
    return ad;
  };
  const ADS = "/api/v1/ads";
  const campaignAction = (action, fn) => route("POST",
    `${ADS}/campaigns/:id/${action}`, AUTH, 200, (ctx) => {
      campaignFor(ctx, ctx.params.id, { ownerOnly: true });
      return fn(ctx);
    });
  const adAction = (action, fn) => route("POST",
    `${ADS}/ads/:id/${action}`, AUTH, 200, (ctx) => {
      adFor(ctx, ctx.params.id, { ownerOnly: true });
      return fn(ctx);
    });
  mount("ads", [
    route("POST", `${ADS}/advertisers`, AUTH, 201, async (ctx) => {
      const adv = await ads.createAdvertiser({
        ownerId: ctx.accountId,
        ...pick(ctx.body, ["name", "contactEmail"]),
      });
      trackAdvertiser(ctx.accountId, adv.id);
      return adv;
    }),
    route("GET", `${ADS}/advertisers`, AUTH, 200, (ctx) => {
      const ids = new Set(advertiserOwners.get(ctx.accountId) ?? []);
      if (ads.advertisers instanceof Map) {
        for (const adv of ads.advertisers.values()) {
          if (adv.ownerId === ctx.accountId) ids.add(adv.id);
        }
      }
      const advertisers = [];
      for (const id of ids) {
        try { advertisers.push(ads.getAdvertiser(id)); } catch { /* gone */ }
      }
      return { advertisers };
    }),
    route("GET", `${ADS}/advertisers/:id`, AUTH, 200,
      (ctx) => advertiserFor(ctx, ctx.params.id)),
    route("POST", `${ADS}/advertisers/:id/suspend`, MOD, 200, (ctx) =>
      ads.suspendAdvertiser({ advertiserId: ctx.params.id,
        by: ctx.accountId, reason: ctx.body?.reason })),
    route("POST", `${ADS}/advertisers/:id/reinstate`, MOD, 200, (ctx) =>
      ads.reinstateAdvertiser({ advertiserId: ctx.params.id, by: ctx.accountId })),
    route("GET", `${ADS}/advertisers/:id/campaigns`, AUTH, 200, (ctx) => {
      advertiserFor(ctx, ctx.params.id);
      return { campaigns: ads.listCampaigns({ advertiserId: ctx.params.id }) };
    }),
    route("POST", `${ADS}/advertisers/:id/campaigns`, AUTH, 201, (ctx) => {
      advertiserFor(ctx, ctx.params.id, { ownerOnly: true });
      return ads.createCampaign({
        advertiserId: ctx.params.id, actorId: ctx.accountId,
        ...pick(ctx.body, ["name", "pricingModel", "bidMinor",
          "totalBudgetMinor", "dailyBudgetMinor", "currency", "startsAt",
          "endsAt", "targeting", "frequencyCapPerDay"]),
      });
    }),
    route("GET", `${ADS}/advertisers/:id/report`, AUTH, 200, (ctx) => {
      const adv = advertiserFor(ctx, ctx.params.id);
      return ads.advertiserReport({ advertiserId: adv.id,
        actorId: ctx.accountId, isOps: adv.ownerId !== ctx.accountId,
        from: ctx.query.from ?? null, to: ctx.query.to ?? null });
    }),
    route("GET", `${ADS}/campaigns/:id`, AUTH, 200,
      (ctx) => campaignFor(ctx, ctx.params.id)),
    route("PATCH", `${ADS}/campaigns/:id`, AUTH, 200, (ctx) => {
      campaignFor(ctx, ctx.params.id, { ownerOnly: true });
      return ads.updateCampaign({ campaignId: ctx.params.id,
        actorId: ctx.accountId,
        ...pick(ctx.body, ["name", "pricingModel", "bidMinor",
          "totalBudgetMinor", "dailyBudgetMinor", "currency", "startsAt",
          "endsAt", "targeting", "frequencyCapPerDay"]) });
    }),
    campaignAction("submit", (ctx) => ads.submitForReview(
      { campaignId: ctx.params.id, actorId: ctx.accountId })),
    campaignAction("activate", (ctx) => ads.activateCampaign(
      { campaignId: ctx.params.id, actorId: ctx.accountId })),
    campaignAction("pause", (ctx) => ads.pauseCampaign(
      { campaignId: ctx.params.id, actorId: ctx.accountId })),
    campaignAction("complete", (ctx) => ads.completeCampaign(
      { campaignId: ctx.params.id, actorId: ctx.accountId })),
    campaignAction("archive", (ctx) => ads.archiveCampaign(
      { campaignId: ctx.params.id, actorId: ctx.accountId })),
    route("POST", `${ADS}/campaigns/:id/suspend`, MOD, 200, (ctx) =>
      ads.suspendCampaign({ campaignId: ctx.params.id,
        by: ctx.accountId, reason: ctx.body?.reason })),
    route("POST", `${ADS}/campaigns/:id/reinstate`, MOD, 200, (ctx) =>
      ads.reinstateCampaign({ campaignId: ctx.params.id, by: ctx.accountId })),
    route("POST", `${ADS}/campaigns/:id/review`, MOD, 200, (ctx) =>
      ads.reviewCampaign({ campaignId: ctx.params.id,
        reviewerId: ctx.accountId,
        ...pick(ctx.body, ["decision", "reason"]) })),
    route("GET", `${ADS}/campaigns/:id/ads`, AUTH, 200, (ctx) => {
      campaignFor(ctx, ctx.params.id);
      return { ads: ads.listAds({ campaignId: ctx.params.id }) };
    }),
    route("POST", `${ADS}/campaigns/:id/ads`, AUTH, 201, (ctx) => {
      campaignFor(ctx, ctx.params.id, { ownerOnly: true });
      return ads.createAd({ campaignId: ctx.params.id,
        actorId: ctx.accountId,
        ...pick(ctx.body, ["headline", "body", "destinationUrl"]) });
    }),
    route("GET", `${ADS}/campaigns/:id/events`, AUTH, 200, (ctx) => {
      campaignFor(ctx, ctx.params.id);
      return { events: ads.listEvents({ campaignId: ctx.params.id,
        status: ctx.query.status ?? null,
        limit: intQuery(ctx.query.limit, "limit") ?? 100 }) };
    }),
    route("GET", `${ADS}/campaigns/:id/report`, AUTH, 200, (ctx) => {
      const campaign = campaignFor(ctx, ctx.params.id);
      const adv = ads.getAdvertiser(campaign.advertiserId);
      return ads.campaignReport({ campaignId: campaign.id,
        actorId: ctx.accountId, isOps: adv.ownerId !== ctx.accountId,
        from: ctx.query.from ?? null, to: ctx.query.to ?? null });
    }),
    route("GET", `${ADS}/ads/:id`, AUTH, 200, (ctx) => adFor(ctx, ctx.params.id)),
    route("PATCH", `${ADS}/ads/:id`, AUTH, 200, (ctx) => {
      adFor(ctx, ctx.params.id, { ownerOnly: true });
      return ads.updateAd({ adId: ctx.params.id,
        actorId: ctx.accountId,
        ...pick(ctx.body, ["headline", "body", "destinationUrl"]) });
    }),
    adAction("submit", (ctx) => ads.submitAd(
      { adId: ctx.params.id, actorId: ctx.accountId })),
    adAction("pause", (ctx) => ads.pauseAd(
      { adId: ctx.params.id, actorId: ctx.accountId })),
    adAction("resume", (ctx) => ads.resumeAd(
      { adId: ctx.params.id, actorId: ctx.accountId })),
    adAction("archive", (ctx) => ads.archiveAd(
      { adId: ctx.params.id, actorId: ctx.accountId })),
    route("POST", `${ADS}/ads/:id/suspend`, MOD, 200, (ctx) =>
      ads.suspendAd({ adId: ctx.params.id,
        by: ctx.accountId, reason: ctx.body?.reason })),
    route("POST", `${ADS}/ads/:id/review`, MOD, 200, (ctx) =>
      ads.reviewAd({ adId: ctx.params.id, reviewerId: ctx.accountId,
        ...pick(ctx.body, ["decision", "reason"]) })),
    route("GET", `${ADS}/review-queue`, MOD, 200,
      () => ({ queue: ads.listReviewQueue() })),
    route("GET", `${ADS}/eligible`, PUBLIC, 200, (ctx) => {
      const { limit, ...context } = ctx.query;
      return ads.eligibleAds({ context,
        limit: intQuery(limit, "limit") ?? 10 });
    }),
    ...["impression", "click"].map((type) => route("POST",
      `${ADS}/events/${type}`, AUTH, 201, async (ctx) => {
        const input = {
          eventId: ctx.body?.eventId,
          adId: ctx.body?.adId,
          impressionEventId: ctx.body?.impressionEventId ?? null,
          context: ctx.body?.context,
          // Viewer identity is the verified session, never the body.
          viewerKey: ctx.accountId,
          viewerUserId: ctx.accountId,
          ipKey: ctx.ip ?? null,
          isBot: botDetector ? Boolean(await botDetector(ctx)) : false,
        };
        const event = await (type === "impression"
          ? ads.recordImpression(input) : ads.recordClick(input));
        return { __status: event.duplicateDelivery ? 200 : 201, body: event };
      })),
    route("GET", `${ADS}/audit`, AUDIT, 200, (ctx) => ({
      audit: ads.listAudit({ entityId: ctx.query.entityId ?? null }),
    })),
    ...killRoutes(ADS, ads),
  ]);

  // ============================ automation ============================
  const AUTO = "/api/v1/automation";
  mount("automation", [
    route("GET", `${AUTO}/catalogue`, AUTH, 200, () => automation.catalogue()),
    route("POST", `${AUTO}/definitions`, CONFIGURE, 201,
      (ctx) => automation.registerDefinition(ctx.body)),
    route("GET", `${AUTO}/workflows`, INT, 200,
      (ctx) => ({ workflows: automation.listWorkflows(ctx.tenantId) })),
    route("POST", `${AUTO}/workflows`, INT, 201, (ctx) =>
      automation.createWorkflow({ tenantId: ctx.tenantId,
        actorId: ctx.accountId, definition: ctx.body?.definition })),
    route("GET", `${AUTO}/workflows/:id`, INT, 200,
      (ctx) => automation.getWorkflow(ctx.tenantId, ctx.params.id)),
    route("PATCH", `${AUTO}/workflows/:id`, INT, 200, (ctx) =>
      automation.updateWorkflow({ tenantId: ctx.tenantId,
        actorId: ctx.accountId, workflowId: ctx.params.id,
        definition: ctx.body?.definition,
        expectedVersion: ctx.body?.expectedVersion })),
    route("POST", `${AUTO}/workflows/:id/status`, INT, 200, (ctx) =>
      automation.setWorkflowStatus({ tenantId: ctx.tenantId,
        actorId: ctx.accountId, workflowId: ctx.params.id,
        status: ctx.body?.status })),
    route("POST", `${AUTO}/workflows/:id/runs`, INT, 201, async (ctx) => {
      const wf = automation.getWorkflow(ctx.tenantId, ctx.params.id);
      if (wf.definition.trigger.type !== "manual") {
        throw new HttpError(422, "TRIGGER_MISMATCH",
          `workflow trigger is ${wf.definition.trigger.type}; ` +
          "only manual workflows can be triggered over HTTP",
          BN_BY_STATUS[422]);
      }
      const result = await automation.triggerRun({ tenantId: ctx.tenantId,
        actorId: ctx.accountId, workflowId: ctx.params.id,
        payload: ctx.body?.payload ?? {},
        idempotencyKey: ctx.body?.idempotencyKey });
      return { __status: result.deduplicated ? 200 : 201, body: result };
    }),
    route("GET", `${AUTO}/runs`, INT, 200, (ctx) => ({
      runs: automation.listRuns(ctx.tenantId,
        { workflowId: ctx.query.workflowId, status: ctx.query.status }),
    })),
    route("GET", `${AUTO}/runs/:id`, INT, 200,
      (ctx) => automation.getRun(ctx.tenantId, ctx.params.id)),
    route("POST", `${AUTO}/runs/:id/execute`, INT, 200,
      (ctx) => automation.executeRun(ctx.tenantId, ctx.params.id)),
    route("POST", `${AUTO}/runs/:id/cancel`, INT, 200, (ctx) =>
      automation.cancelRun({ tenantId: ctx.tenantId,
        actorId: ctx.accountId, runId: ctx.params.id })),
    route("GET", `${AUTO}/stats`, INT, 200,
      (ctx) => automation.stats(ctx.tenantId)),
    route("GET", `${AUTO}/quota`, INT, 200,
      (ctx) => automation.quotaUsage(ctx.tenantId)),
    route("POST", `${AUTO}/tenants/:tenantId/quota`, CONFIGURE, 200, async (ctx) => ({
      tenantId: ctx.params.tenantId,
      limits: await automation.setQuota(ctx.params.tenantId,
        pick(ctx.body, ["maxRunsPerPeriod", "maxStepsPerPeriod",
          "maxCostUnitsPerPeriod", "maxConcurrentRuns"])),
    })),
    route("GET", `${AUTO}/templates`, AUTH, 200, (ctx) => ({
      templates: automation.listTemplates({
        tenantId: canTenant(ctx, INT) ? ctx.tenantId : undefined,
      }),
    })),
    route("POST", `${AUTO}/templates`, INT, 201, (ctx) =>
      automation.publishTemplate({ tenantId: ctx.tenantId,
        actorId: ctx.accountId,
        ...pick(ctx.body, ["workflowId", "slug", "name", "description",
          "category", "priceMinor", "currency", "version"]) })),
    route("POST", `${AUTO}/templates/:id/review`, MOD, 200, (ctx) =>
      automation.reviewTemplate({ reviewerId: ctx.accountId,
        templateId: ctx.params.id,
        ...pick(ctx.body, ["decision", "reason"]) })),
    route("POST", `${AUTO}/templates/:id/install`, INT, 201, async (ctx) => {
      const template = automation.listTemplates({ tenantId: ctx.tenantId })
        .find((t) => t.id === ctx.params.id);
      let paymentConfirmation = null;
      if (template && template.priceMinor > 0 && paymentVerifier) {
        paymentConfirmation = await paymentVerifier({
          accountId: ctx.accountId, tenantId: ctx.tenantId, template,
          paymentRef: ctx.body?.paymentRef ?? null,
        });
      }
      return automation.installTemplate({ tenantId: ctx.tenantId,
        actorId: ctx.accountId, templateId: ctx.params.id,
        secretMapping: ctx.body?.secretMapping ?? {},
        paymentConfirmation, name: ctx.body?.name });
    }),
    route("POST", `${AUTO}/tenants/:tenantId/workflows/:id/webhook`,
      SIGNED, 201, async (ctx) => {
        const result = await automation.receiveWebhook({
          tenantId: ctx.params.tenantId, workflowId: ctx.params.id,
          rawBody: ctx.rawBody ?? "",
          signatureHeader: ctx.headers["x-automation-signature"],
          eventId: ctx.headers["x-automation-event-id"],
        });
        return { __status: result.deduplicated ? 200 : 201, body: result };
      }),
    ...killRoutes(AUTO, automation,
      (flag, value, opts) => automation.setKillSwitch(flag, value, opts)),
  ]);

  // ============================ analytics =============================
  const AN = "/api/v1/analytics";
  const AN_READ = "tenant.audit.read";
  const range = (src) => pick(src, ["from", "to", "name"]);
  mount("analytics", [
    route("POST", `${AN}/events`, INT, 201, async (ctx) => {
      const result = await analytics.ingest({
        ...pick(ctx.body, ["name", "subjectId", "anonymousId", "sessionId",
          "occurredAt", "properties", "context", "idempotencyKey"]),
        tenantId: ctx.tenantId, // forced; body tenantId never read
      });
      return { __status: result.status === "stored" ? 201 : 200, body: result };
    }),
    route("POST", `${AN}/events/batch`, INT, 200, (ctx) => {
      if (!Array.isArray(ctx.body?.events)) {
        throw bad("INVALID_EVENT", "events must be an array");
      }
      return analytics.ingestBatch(ctx.body.events.map((event) => ({
        ...(event && typeof event === "object" ? event : {}),
        tenantId: ctx.tenantId,
      })));
    }),
    route("GET", `${AN}/summary`, AN_READ, 200,
      (ctx) => analytics.summary(ctx.tenantId, range(ctx.query))),
    route("GET", `${AN}/timeseries`, AN_READ, 200, (ctx) =>
      analytics.timeseries(ctx.tenantId,
        { bucket: ctx.query.bucket ?? "day", ...range(ctx.query) })),
    route("POST", `${AN}/funnel`, AN_READ, 200, (ctx) =>
      analytics.funnel(ctx.tenantId,
        pick(ctx.body, ["steps", "windowMs", "from", "to"]))),
    route("GET", `${AN}/retention`, AN_READ, 200, (ctx) =>
      analytics.retention(ctx.tenantId, {
        period: ctx.query.period ?? "week",
        periods: intQuery(ctx.query.periods, "periods") ?? 8,
        cohortEvent: ctx.query.cohortEvent ?? null,
        returnEvent: ctx.query.returnEvent ?? null,
        ...pick(ctx.query, ["from", "to"]),
      })),
    route("GET", `${AN}/breakdown`, AN_READ, 200, (ctx) =>
      analytics.breakdown(ctx.tenantId, {
        property: ctx.query.property,
        limit: intQuery(ctx.query.limit, "limit") ?? 50,
        ...range(ctx.query),
      })),
    route("GET", `${AN}/export`, "tenant.data.export", 200, (ctx) =>
      analytics.exportEvents(ctx.tenantId, {
        format: ctx.query.format ?? "json",
        limit: intQuery(ctx.query.limit, "limit"),
        ...range(ctx.query),
      })),
    route("GET", `${AN}/count`, AN_READ, 200,
      (ctx) => ({ tenantId: ctx.tenantId, count: analytics.count(ctx.tenantId) })),
    route("POST", `${AN}/privacy/opt-out`, "tenant.data.delete", 200,
      (ctx) => analytics.optOut(ctx.tenantId, ctx.body?.identity)),
    route("POST", `${AN}/privacy/opt-in`, "tenant.data.delete", 200,
      (ctx) => analytics.optIn(ctx.tenantId, ctx.body?.identity)),
    route("GET", `${AN}/privacy/opt-out`, AN_READ, 200, (ctx) => ({
      tenantId: ctx.tenantId, identity: ctx.query.identity ?? null,
      optedOut: analytics.isOptedOut(ctx.tenantId, ctx.query.identity),
    })),
    route("POST", `${AN}/privacy/erase`, "tenant.data.delete", 200, (ctx) =>
      analytics.eraseSubject(ctx.tenantId, ctx.body?.identity,
        { alsoOptOut: ctx.body?.alsoOptOut === true })),
    route("POST", `${AN}/purge`, "tenant.data.delete", 200, (ctx) =>
      analytics.purgeExpired(ctx.tenantId,
        pick(ctx.body, ["retentionDays"]))),
    ...killRoutes(AN, analytics),
  ]);

  return { sso, ads, automation, analytics };
}

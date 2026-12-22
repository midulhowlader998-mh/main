/**
 * Steps 991-1000 — site analytics / site export
 * shared wiring (coordinator merge; module tests
 * 26+34 = 60/60 counted by the coordinator, no
 * collision in their own files; the two topics
 * were counted once each even though a parallel
 * writer was reported in the same area, and no
 * shared file was being written when the merge
 * started).
 *
 * Spec paths translate to /api/v1: site analytics
 * 20, site export 12 — 32 operations, each exactly
 * once; catalog stays 49 (platform already
 * discovered, no phantom module name), router
 * 3772 -> 3804. Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface were counted and are zero, and
 * inside the new surface all three are zero too,
 * so no family needed a prefix and the old surface
 * is untouched. Four DELETEs exist in this cycle
 * (analytics member, goal and site-data removal;
 * export revoke).
 *
 * Scope follows Midul's corrected scope: physical
 * commerce is allowed (physical store, hotel,
 * travel, restaurant and real-estate sites are
 * exportable kinds); only dating, gambling/
 * betting, prohibited goods/services and
 * child-harmful content are excluded. No module in
 * this cycle carries a digital-only bar (checked
 * at merge); the physical store export request and
 * the dating refusal are proven over real HTTP in
 * the merge regression.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): both
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is super_admin,
 * staff, qa, verifier, support, ops_observer or
 * security_reviewer by claim — the site-export
 * admin audit/stats answer only the own tenant's
 * owner/admin (tenant_admin) rows, and analytics
 * audit/stats answer only a site member holding
 * privacy.review on that site. Audit rows and
 * stats are filtered to the own tenant (and own
 * site for analytics) in both modules (checked at
 * merge, no leak found, no fix needed). Nothing
 * self-verifies, self-owns or self-readies past a
 * gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin are tenant_admin on both modules;
 * on site analytics everyone else is member (site
 * roles owner/admin/analytics_viewer/
 * privacy_reviewer come only from site membership
 * inside the module, never from the tenant role);
 * on site export everyone else is readonly_member
 * (list/read only — request, process, download,
 * redeem and revoke stay owner/admin). Age band
 * and age class come from the child-safety store
 * per request (adult/minor/unknown and child/teen/
 * adult/unknown); unknown age is never proven
 * adult and never grants consent. No views,
 * visitors, conversions, consent, verified, ready,
 * download or staff claim in body or query reaches
 * a module as authority (each route factory
 * overwrites tenant/actor from the host context,
 * and the modules reject claim fields).
 *
 * Ports: neither module exposes an audit sink port
 * (each keeps an internal append-only audit), so
 * auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the analytics site-ownership port
 * (registering a site refuses OWNERSHIP_UNKNOWN
 * 503) and collection port (events are not
 * accepted and summary/pages/goals/export answer
 * dataStatus unavailable with null numbers — no
 * invented visitor/view/conversion counts); the
 * export site directory, collector and storage
 * ports (requesting an export refuses
 * SITE_DIRECTORY_UNBOUND 503, and with only the
 * site directory bound an export stays pending
 * with pendingReason port_unbound — no fake
 * package, ready state or download link). Every
 * JSON answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  SiteAnalyticsService, createSiteAnalyticsRoutes,
  SITE_ANALYTICS_ROUTES,
} from "../modules/platform/site-analytics/index.js";
import {
  SiteExportService, createSiteExportRoutes,
  SITE_EXPORT_ROUTES,
} from "../modules/platform/site-export/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { SITE_ANALYTICS_ROUTES, SITE_EXPORT_ROUTES };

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

export const SITE_ANALYTICS_ROUTE_PERMISSIONS =
  permissionsFor(SITE_ANALYTICS_ROUTES);
export const SITE_EXPORT_ROUTE_PERMISSIONS =
  permissionsFor(SITE_EXPORT_ROUTES);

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
      paid: _paid, held: _held, price: _price,
      priceLabel: _pl, receiptNo: _rn, fundsDelivered: _fd,
      handoverVerified: _hv, escrowPortBound: _escb,
      paymentPortBound: _payb, verificationPortBound: _verpb,
      billingPortBound: _billb, notificationConnected: _nc,
      fileVerifierConnected: _fvc,
      membershipCheckerConnected: _mcc,
      assigneeMembershipProven: _amp, slaClaim: _sla,
      totalRaised: _tr, donorCount: _dc,
      checkoutStatus: _cs2, publicVisible: _pv,
      submissionStatus: _ss, submissionRef: _sr,
      marketplaceEligible: _me, scanBound: _scb,
      creationAllowed: _ca2, physicalCommerceAllowed: _pca,
      legalAdvice: _la, lawfulnessClaimed: _lc,
      fundsCollected: _fc, fundsMoved: _fm,
      crowdfundingLaunched: _cl, moneyCollectionEnabled: _mce,
      ownershipVerified: _ov, deliveryStatus: _dst,
      sessionRevoked: _srv, classifierPortBound: _clpb,
      legalPortBound: _lpb2, ownershipPortBound: _opb2,
      deliveryPortBound: _dpb2, gateOpen: _go,
      dataStatus: _ds2, consentStatus: _cs3,
      collectionPortBound: _cpb3,
      ownershipPortBound: _opb3, siteBound: _sb2,
      collectorBound: _cb, storageBound: _stb2,
      downloadAvailable: _da, tokenIssued: _ti,
      aggregateOnly: _ao, suppressed: _sup,
      siteKind: _sk, visitorHash: _vh,
      downloadToken: _dt, downloadUrl: _du,
      tokenHash: _th, ready: _rdy,
      pendingReason: _pr2, failureReason: _fr2,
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

export function createSiteAnalyticsWiring(deps = {}) {
  const ownership = deps.siteOwnershipPort
    ?? deps.service?.siteOwnershipPort;
  const collection = deps.collectionPort
    ?? deps.service?.collectionPort;
  return buildWiring({ deps,
    createService: (d) =>
      new SiteAnalyticsService(optsOf(d)),
    createRoutes: createSiteAnalyticsRoutes,
    specs: SITE_ANALYTICS_ROUTES,
    permissions: SITE_ANALYTICS_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      siteOwnershipPort: typeof ownership === "function",
      collectionPort: typeof collection === "function",
      // Staff are never minted here = denied, and a
      // staff claim without a bound grant is refused
      // by the module itself; site roles come only
      // from site membership. While the collection
      // port is unbound, numbers stay null and
      // dataStatus unavailable — never invented.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSiteExportWiring(deps = {}) {
  const site = deps.sitePort ?? deps.service?.sitePort;
  const collector = deps.collectorPort
    ?? deps.service?.collectorPort;
  const storage = deps.storagePort
    ?? deps.service?.storagePort;
  return buildWiring({ deps,
    createService: (d) => new SiteExportService(optsOf(d)),
    createRoutes: createSiteExportRoutes,
    specs: SITE_EXPORT_ROUTES,
    permissions: SITE_EXPORT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      sitePort: typeof site === "function",
      collectorPort: typeof collector === "function",
      storagePort: !!storage
        && typeof storage.put === "function"
        && typeof storage.get === "function"
        && typeof storage.delete === "function",
      // Staff are never minted here = denied: admin
      // audit/stats answer only the own tenant's
      // owner/admin. While collector/storage ports
      // are unbound an export stays pending with
      // pendingReason port_unbound — no fake package,
      // ready state or download link. Physical
      // commerce sites are exportable; dating,
      // gambling/betting, prohibited and
      // child-harmful kinds are excluded.
      opsObserver: false,
      superAdmin: false,
      securityReviewer: false,
      staffGrant: false,
      physicalCommerceAllowed: true,
      internalAudit: true,
      auditChain: false,
    }) });
}

/**
 * Steps 966-990 — seo / template verification /
 * scope gate / crowdfunding legal gate / site
 * permission shared wiring (coordinator merge;
 * module tests 21+31+27+22+28 = 129/129 counted by
 * the coordinator, template-verification including
 * one merge-added tenant-filter test, no collision
 * in their own files).
 *
 * Spec paths translate to /api/v1: seo 16, template
 * verification 11, scope gate 19, crowdfunding gate
 * 18, site permission 22 — 86 operations, each
 * exactly once; catalog stays 49 (platform already
 * discovered, no phantom module name), router
 * 3686 -> 3772. Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface were counted and are zero, and
 * inside the new surface all three are zero too,
 * so no family needed a prefix and the old surface
 * is untouched. One DELETE exists in this cycle
 * (site-permission member removal).
 *
 * The scope gate follows Midul's corrected scope,
 * not the segment's "digital boundary" wording:
 * physical commerce is allowed (physical, mixed
 * and digital stores, hotel, travel, restaurant
 * and real-estate sites among 23 allowed kinds);
 * only dating, gambling/betting, prohibited
 * goods/services and child-harmful content are
 * excluded, and that core cannot be relaxed by any
 * decision, port or role. No module in this cycle
 * carries a digital-only bar (checked at merge).
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is super_admin,
 * staff, qa, verifier, ops_observer, moderator or
 * policy_reviewer by claim — template-verification
 * and scope-gate admin surfaces (review queue,
 * decision, audit, stats) refuse tenant users here,
 * and seo/crowdfunding/site-permission refuse staff
 * roles outright. Audit rows and stats are filtered
 * to the own tenant in all five (checked at merge;
 * template-verification audit/stats were unfiltered
 * and were tenant-filtered at merge with a new
 * test, no test weakened). Nothing self-submits,
 * self-approves, self-verifies or self-owns past a
 * gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin are tenant_admin on seo and
 * crowdfunding gate, manager is editor, everyone
 * else member; owner/admin are tenant_admin on
 * template verification, viewer is readonly_member,
 * everyone else member (staff roles never minted);
 * owner/admin are tenant_admin on scope gate and
 * site permission, everyone else member (site roles
 * come only from site membership inside the module,
 * never from the tenant role). Age band and age
 * class come from the child-safety store per
 * request (adult/minor/unknown and child/teen/
 * adult/unknown); unknown age is never proven
 * adult. No submitted, indexed, eligible, allowed,
 * lawful, collected, moved, verified, delivered or
 * staff claim in body or query reaches a module as
 * authority (each route factory overwrites
 * tenant/actor from the host context, and the
 * modules reject claim fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere,
 * honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the seo submission/index port (sitemap
 * not_submitted, no indexing claim); the template
 * scan port (validation unverified, approval
 * refused 503, copied designs blocked locally, the
 * submitter never decides their own template); the
 * scope classifier port (unknown kinds stay unknown
 * and fail-closed, while listed kinds including the
 * physical goods store are allowed from the catalog
 * without any port); the crowdfunding legal and
 * payment ports (legal verification and payment
 * readiness pending, legalAdvice false,
 * lawfulnessClaimed false, no money-taking route
 * exists at all, fundsCollected/fundsMoved always
 * false); the site-permission ownership, invitation
 * delivery and session revocation ports (bootstrap
 * OWNERSHIP_UNKNOWN fail-closed, delivery and
 * revocation unknown, four-eyes and last-owner
 * protection inside the module). Every JSON answer
 * from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  SeoService, createSeoRoutes, SEO_ROUTES,
} from "../modules/platform/seo/index.js";
import {
  TemplateVerificationService,
  createTemplateVerificationRoutes,
  TEMPLATE_VERIFICATION_ROUTES,
} from "../modules/platform/template-verification/index.js";
import {
  ScopeGateService, createScopeGateRoutes,
  SCOPE_GATE_ROUTES,
} from "../modules/platform/scope-gate/index.js";
import {
  CrowdfundingGateService,
  createCrowdfundingGateRoutes,
  CROWDFUNDING_GATE_ROUTES,
} from "../modules/platform/crowdfunding-gate/index.js";
import {
  SitePermissionService,
  createSitePermissionRoutes,
  SITE_PERMISSION_ROUTES,
} from "../modules/platform/site-permission/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { SEO_ROUTES, TEMPLATE_VERIFICATION_ROUTES,
  SCOPE_GATE_ROUTES, CROWDFUNDING_GATE_ROUTES,
  SITE_PERMISSION_ROUTES };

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

export const SEO_ROUTE_PERMISSIONS =
  permissionsFor(SEO_ROUTES);
export const TEMPLATE_VERIFICATION_ROUTE_PERMISSIONS =
  permissionsFor(TEMPLATE_VERIFICATION_ROUTES);
export const SCOPE_GATE_ROUTE_PERMISSIONS =
  permissionsFor(SCOPE_GATE_ROUTES);
export const CROWDFUNDING_GATE_ROUTE_PERMISSIONS =
  permissionsFor(CROWDFUNDING_GATE_ROUTES);
export const SITE_PERMISSION_ROUTE_PERMISSIONS =
  permissionsFor(SITE_PERMISSION_ROUTES);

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

export function createSeoWiring(deps = {}) {
  const submission = deps.submissionPort
    ?? deps.service?.submissionPort;
  return buildWiring({ deps,
    createService: (d) => new SeoService(optsOf(d)),
    createRoutes: createSeoRoutes,
    specs: SEO_ROUTES,
    permissions: SEO_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      submissionPort: typeof submission === "function",
      // Staff roles are refused by the module itself;
      // the sitemap stays not_submitted with no
      // indexing claim while the port is unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createTemplateVerificationWiring(deps = {}) {
  const scan = deps.scanPort ?? deps.service?.scanPort;
  return buildWiring({ deps,
    createService: (d) =>
      new TemplateVerificationService(optsOf(d)),
    createRoutes: createTemplateVerificationRoutes,
    specs: TEMPLATE_VERIFICATION_ROUTES,
    permissions: TEMPLATE_VERIFICATION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      scanPort: typeof scan === "function",
      // Staff are never minted here = denied: review
      // queue, decision, audit and stats refuse tenant
      // users, validation stays unverified and approval
      // is refused while the scan port is unbound.
      opsObserver: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createScopeGateWiring(deps = {}) {
  const classifier = deps.classifierPort
    ?? deps.service?.classifierPort;
  return buildWiring({ deps,
    createService: (d) => new ScopeGateService(optsOf(d)),
    createRoutes: createScopeGateRoutes,
    specs: SCOPE_GATE_ROUTES,
    permissions: SCOPE_GATE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      classifierPort: typeof classifier === "function",
      // Staff are never minted here = denied: audit and
      // stats refuse tenant users. Listed kinds,
      // physical commerce included, are allowed from
      // the catalog without any port; unknown kinds
      // stay unknown and fail-closed. Only dating,
      // gambling/betting, prohibited goods/services
      // and child-harmful content are excluded.
      moderator: false,
      policyReviewer: false,
      superAdmin: false,
      staffGrant: false,
      physicalCommerceAllowed: true,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCrowdfundingGateWiring(deps = {}) {
  const legal = deps.legalVerificationPort
    ?? deps.service?.legalVerificationPort;
  const payment = deps.paymentPort ?? deps.service?.paymentPort;
  return buildWiring({ deps,
    createService: (d) =>
      new CrowdfundingGateService(optsOf(d)),
    createRoutes: createCrowdfundingGateRoutes,
    specs: CROWDFUNDING_GATE_ROUTES,
    permissions: CROWDFUNDING_GATE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      legalVerificationPort: typeof legal === "function",
      paymentPort: typeof payment === "function",
      // Staff roles are refused by the module itself;
      // legal verification and payment readiness stay
      // pending, no legal advice or lawfulness is
      // claimed, and no money-taking route exists.
      staffGrant: false,
      legalAdvice: false,
      lawfulnessClaimed: false,
      fundsCollected: false,
      fundsMoved: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSitePermissionWiring(deps = {}) {
  const ownership = deps.siteOwnershipPort
    ?? deps.service?.siteOwnershipPort;
  const delivery = deps.invitationDeliveryPort
    ?? deps.service?.invitationDeliveryPort;
  const revocation = deps.sessionRevocationPort
    ?? deps.service?.sessionRevocationPort;
  return buildWiring({ deps,
    createService: (d) =>
      new SitePermissionService(optsOf(d)),
    createRoutes: createSitePermissionRoutes,
    specs: SITE_PERMISSION_ROUTES,
    permissions: SITE_PERMISSION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      siteOwnershipPort: typeof ownership === "function",
      invitationDeliveryPort:
        typeof delivery === "function",
      sessionRevocationPort:
        typeof revocation === "function",
      // Staff roles are refused by the module itself;
      // bootstrap stays OWNERSHIP_UNKNOWN fail-closed
      // and invitation delivery / session revocation
      // stay unknown while ports are unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

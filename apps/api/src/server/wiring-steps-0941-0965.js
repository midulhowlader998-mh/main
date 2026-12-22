/**
 * Steps 941-965 — helpdesk / crm-light / auction /
 * nonprofit donation / saas product page shared
 * wiring (coordinator merge; module tests
 * 26+26+33+31+23 = 139/139 counted by the
 * coordinator, no collision in their own files).
 *
 * Spec paths translate to /api/v1: helpdesk 21,
 * crm-light 27, auction 22, nonprofit donation 27,
 * saas product page 18 — 115 operations, each
 * exactly once; catalog stays 49 (platform already
 * discovered, no phantom module name), router
 * 3571 -> 3686. Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface were counted and are zero, and
 * inside the new surface all three are zero too,
 * so no family needed a prefix and the old surface
 * is untouched. No DELETE exists in this cycle.
 * The auction is physical + digital (Midul's
 * correction: no digital-only bar); the saas page
 * price is billing-verified only, never typed in.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is super_admin,
 * staff, qa or verifier by claim — crm-light
 * audit/stats (super_admin only) refuse tenant
 * users here, and the other modules refuse staff
 * roles outright. Audit rows and stats are
 * filtered to the own tenant in all five (checked
 * at merge; no cross-tenant leak found, no fix
 * needed). Nothing self-verifies, self-publishes,
 * self-pays or self-moderates past a gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin act as queue_admin on the helpdesk,
 * staff/teacher as agent, everyone else member
 * (observer is never minted); owner/admin act as
 * team_lead on crm-light, staff/teacher as
 * sales_member, everyone else observer (data_admin
 * and super_admin are never minted); owner/admin
 * are tenant_admin on auction and nonprofit
 * donation, everyone else member (editor is never
 * minted); owner/admin are tenant_admin on the
 * saas product page, everyone else viewer (editor
 * and billing_admin are never minted). Age band
 * and age class come from the child-safety store
 * per request (adult/minor/unknown and child/teen/
 * adult/unknown); unknown age is never proven
 * adult — auction seller/bidder, nonprofit donor
 * and child-directed content stay behind the
 * modules' adult declarations and child-safety
 * rules. No sent, verified, paid, held, published,
 * priced or staff claim in body or query reaches a
 * module as authority (each route factory
 * overwrites tenant/actor from the host context,
 * and the modules reject claim fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere,
 * honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the helpdesk notification/file/
 * membership ports (notification not_sent,
 * attachments not_verified and download refused,
 * assigneeMembershipProven false); the crm-light
 * notification port (messages and reminders
 * not_sent); the auction moderation/escrow/payment
 * ports (auctions pending_moderation and never
 * public, bids pending_escrow with held false and
 * never counted as highest, winner payment
 * pending with paid false, handoverVerified
 * false); the nonprofit verification/payment ports
 * (orgs pending_verification, campaigns cannot
 * publish or take donations, donations
 * pending_payment with paid false, no receipt,
 * fundsDelivered false); the saas billing/publish
 * ports (price pending with label null, publish
 * publish_pending and never public, checkout
 * not_started). Every JSON answer from this file
 * carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  HelpdeskService, createHelpdeskRoutes,
  HELPDESK_ROUTES,
} from "../modules/platform/helpdesk/index.js";
import {
  CrmLightService, createCrmLightRoutes,
  CRM_LIGHT_ROUTES,
} from "../modules/platform/crm-light/index.js";
import {
  AuctionService, createAuctionRoutes,
  AUCTION_ROUTES,
} from "../modules/platform/auction/index.js";
import {
  NonprofitDonationService,
  createNonprofitDonationRoutes,
  NONPROFIT_DONATION_ROUTES,
} from "../modules/platform/nonprofit-donation/index.js";
import {
  SaasProductPageService,
  createSaasProductPageRoutes,
  SAAS_PRODUCT_PAGE_ROUTES,
} from "../modules/platform/saas-product-page/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { HELPDESK_ROUTES, CRM_LIGHT_ROUTES,
  AUCTION_ROUTES, NONPROFIT_DONATION_ROUTES,
  SAAS_PRODUCT_PAGE_ROUTES };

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

export const HELPDESK_ROUTE_PERMISSIONS =
  permissionsFor(HELPDESK_ROUTES);
export const CRM_LIGHT_ROUTE_PERMISSIONS =
  permissionsFor(CRM_LIGHT_ROUTES);
export const AUCTION_ROUTE_PERMISSIONS =
  permissionsFor(AUCTION_ROUTES);
export const NONPROFIT_DONATION_ROUTE_PERMISSIONS =
  permissionsFor(NONPROFIT_DONATION_ROUTES);
export const SAAS_PRODUCT_PAGE_ROUTE_PERMISSIONS =
  permissionsFor(SAAS_PRODUCT_PAGE_ROUTES);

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

export function createHelpdeskWiring(deps = {}) {
  const notification = deps.notificationPort
    ?? deps.service?.notificationPort;
  const fileVerifier = deps.fileVerifier
    ?? deps.service?.fileVerifier;
  const file = deps.filePort ?? deps.service?.filePort;
  const membership = deps.membershipChecker
    ?? deps.service?.membershipChecker;
  return buildWiring({ deps,
    createService: (d) => new HelpdeskService(optsOf(d)),
    createRoutes: createHelpdeskRoutes,
    specs: HELPDESK_ROUTES,
    permissions: HELPDESK_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      notificationPort:
        typeof notification?.notify === "function",
      fileVerifier:
        typeof fileVerifier?.verify === "function",
      filePort: typeof file?.ref === "function",
      membershipChecker: typeof membership === "function",
      // Observer/staff are never minted here =
      // denied: notification stays not_sent,
      // attachments not_verified and assignee
      // membership unproven while ports are unbound.
      observer: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCrmLightWiring(deps = {}) {
  const notification = deps.notificationPort
    ?? deps.service?.notificationPort;
  return buildWiring({ deps,
    createService: (d) => new CrmLightService(optsOf(d)),
    createRoutes: createCrmLightRoutes,
    specs: CRM_LIGHT_ROUTES,
    permissions: CRM_LIGHT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      notificationPort: typeof notification === "function",
      // Super-admin/data-admin are never minted here
      // = denied: audit/stats refuse tenant users,
      // and messages/reminders stay not_sent while
      // the port is unbound.
      dataAdmin: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createAuctionWiring(deps = {}) {
  const moderation = deps.moderationPort
    ?? deps.service?.moderationPort;
  const escrow = deps.escrowPort ?? deps.service?.escrowPort;
  const payment = deps.paymentPort ?? deps.service?.paymentPort;
  return buildWiring({ deps,
    createService: (d) => new AuctionService(optsOf(d)),
    createRoutes: createAuctionRoutes,
    specs: AUCTION_ROUTES,
    permissions: AUCTION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      moderationPort: typeof moderation === "function",
      escrowPort: typeof escrow === "function",
      paymentPort: typeof payment === "function",
      // Staff roles are refused by the module itself;
      // auctions stay pending_moderation, bids
      // pending_escrow with held false and winner
      // payment pending with paid false while ports
      // are unbound. Physical and digital items both
      // auction (no digital-only bar).
      editor: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createNonprofitDonationWiring(deps = {}) {
  const verification = deps.verificationPort
    ?? deps.service?.verificationPort;
  const payment = deps.paymentPort ?? deps.service?.paymentPort;
  return buildWiring({ deps,
    createService: (d) =>
      new NonprofitDonationService(optsOf(d)),
    createRoutes: createNonprofitDonationRoutes,
    specs: NONPROFIT_DONATION_ROUTES,
    permissions: NONPROFIT_DONATION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      verificationPort: typeof verification === "function",
      paymentPort: typeof payment === "function",
      // Staff roles are refused by the module itself;
      // orgs stay pending_verification, donations
      // pending_payment with paid false and
      // fundsDelivered false while ports are unbound.
      editor: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSaasProductPageWiring(deps = {}) {
  const billing = deps.billingPort ?? deps.service?.billingPort;
  const publish = deps.publishPort ?? deps.service?.publishPort;
  return buildWiring({ deps,
    createService: (d) =>
      new SaasProductPageService(optsOf(d)),
    createRoutes: createSaasProductPageRoutes,
    specs: SAAS_PRODUCT_PAGE_ROUTES,
    permissions: SAAS_PRODUCT_PAGE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      billingPort: typeof billing === "function",
      publishPort: typeof publish === "function",
      // Staff roles are refused by the module itself;
      // price stays pending with label null and
      // publish stays publish_pending while ports
      // are unbound. Price is billing-verified only,
      // never typed in.
      editor: false,
      billingAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

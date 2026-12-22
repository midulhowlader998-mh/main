/**
 * Steps 916-940 — job board / directory /
 * classified / review compare / wiki docs shared
 * wiring (coordinator merge; module tests
 * 29+29+32+25+25 = 140/140 counted by the
 * coordinator — directory gained one test for
 * Midul's correction below — no collision in
 * their own files).
 *
 * Correction applied at merge (Midul, supersedes
 * the chunk's digital-only scope): the directory
 * was built for digital services only; physical
 * businesses/shops can now list too
 * (kind physical_business, website optional,
 * consent/verification rules unchanged, proof in
 * the directory test suite). The same check over
 * this cycle found classified already physical+
 * digital, job board already onsite/hybrid/remote
 * and review-compare items kind-free; their
 * digital-only wording was corrected, no barrier
 * remained elsewhere.
 *
 * Spec paths translate to /api/v1: job board 28,
 * directory 21, classified 20, review compare 26,
 * wiki docs 25 — 120 operations, each exactly
 * once; catalog stays 49 (platform already
 * discovered, no phantom module name), router
 * 3451 -> 3571. Exact, parameter-pattern and
 * literal/parameter overlap collisions against
 * the live surface were counted and are zero, so
 * no family needed a prefix and the old surface
 * is untouched. Inside the new surface exact and
 * pattern collisions are zero; literal/parameter
 * overlap is exactly two (job-board postings/mine
 * and applications/mine against their :id
 * siblings), handled by literal-first mounting.
 * No DELETE exists in this cycle.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant is never bound here and never minted from
 * a self-registered/self-claimed identity, so staff
 * work is denied: no tenant user is a moderator,
 * super_admin, qa or verifier by claim — job-board
 * verification/posting/report review, directory
 * listing/claim/correction review and audit/stats,
 * and review-compare moderator-only work refuse
 * tenant users here (tenant_admin keeps its own
 * tenant-internal review rights in classified and
 * review-compare). Audit rows and stats are
 * filtered to the own tenant in all five (the
 * job-board moderator cross-tenant audit/stats
 * leak was fixed at merge). Nothing self-verifies,
 * self-publishes or self-moderates past a gate.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * owner/admin act as employer on the job board,
 * everyone else applicant; owner/admin act as
 * category_admin on directory categories and
 * listing_owner elsewhere in the directory,
 * everyone else listing_owner; owner/admin are
 * tenant_admin on classified, review compare and
 * wiki docs, everyone else member. Age band and
 * age class come from the child-safety store per
 * request (adult/minor/unknown and child/teen/
 * adult/unknown); unknown age is never proven
 * adult — job applications still need the adult
 * declaration (ageVerified false), child-directed
 * classified/review content stays behind the
 * modules' child-safety rules and the review
 * entitlement port. No published, verified, paid,
 * featured, moderated, sent or staff claim in body
 * or query reaches a module as authority (each
 * route factory overwrites tenant/actor from the
 * host context, and the modules reject claim
 * fields).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere,
 * honestly declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): the job-board verification/publish/
 * application/cv ports (employers stay pending,
 * postings publish_pending and never public,
 * application notification not_sent, cv withheld);
 * the directory verification port (listings stay
 * unverified, link unknown); the classified
 * moderation/payment ports (ads pending_moderation
 * and never public, featured pending_payment,
 * paid false, saleVerified false); the
 * review-compare purchase/moderation/entitlement
 * ports (proof unverified, approved reviews
 * moderation_pending and invisible, adult-only
 * items withheld); the wiki publish port (pages
 * publish_pending, never public). Every JSON
 * answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  JobBoardService, createJobBoardRoutes,
  JOB_BOARD_ROUTES,
} from "../modules/platform/job-board/index.js";
import {
  DirectoryService, createDirectoryRoutes,
  DIRECTORY_ROUTES,
} from "../modules/platform/directory/index.js";
import {
  ClassifiedService, createClassifiedRoutes,
  CLASSIFIED_ROUTES,
} from "../modules/platform/classified/index.js";
import {
  ReviewCompareService, createReviewCompareRoutes,
  REVIEW_COMPARE_ROUTES,
} from "../modules/platform/review-compare/index.js";
import {
  WikiDocsService, createWikiDocsRoutes,
  WIKI_DOCS_ROUTES,
} from "../modules/platform/wiki-docs/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { JOB_BOARD_ROUTES, DIRECTORY_ROUTES,
  CLASSIFIED_ROUTES, REVIEW_COMPARE_ROUTES,
  WIKI_DOCS_ROUTES };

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

export const JOB_BOARD_ROUTE_PERMISSIONS =
  permissionsFor(JOB_BOARD_ROUTES);
export const DIRECTORY_ROUTE_PERMISSIONS =
  permissionsFor(DIRECTORY_ROUTES);
export const CLASSIFIED_ROUTE_PERMISSIONS =
  permissionsFor(CLASSIFIED_ROUTES);
export const REVIEW_COMPARE_ROUTE_PERMISSIONS =
  permissionsFor(REVIEW_COMPARE_ROUTES);
export const WIKI_DOCS_ROUTE_PERMISSIONS =
  permissionsFor(WIKI_DOCS_ROUTES);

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




export function createJobBoardWiring(deps = {}) {
  const verification = deps.verificationPort
    ?? deps.service?.verificationPort;
  const publish = deps.publishPort ?? deps.service?.publishPort;
  const application = deps.applicationPort
    ?? deps.service?.applicationPort;
  const cv = deps.cvPort ?? deps.service?.cvPort;
  return buildWiring({ deps,
    createService: (d) => new JobBoardService(optsOf(d)),
    createRoutes: createJobBoardRoutes,
    specs: JOB_BOARD_ROUTES,
    permissions: JOB_BOARD_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      verificationPort: typeof verification === "function",
      publishPort: typeof publish === "function",
      applicationPort: typeof application === "function",
      cvPort: typeof cv === "function",
      // Moderator is never minted here = denied:
      // verification/posting/report review refuse
      // tenant users, postings stay publish_pending
      // and application notification stays not_sent
      // while ports are unbound.
      moderator: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDirectoryWiring(deps = {}) {
  const verification = deps.verificationPort
    ?? deps.service?.verificationPort;
  return buildWiring({ deps,
    createService: (d) => new DirectoryService(optsOf(d)),
    createRoutes: createDirectoryRoutes,
    specs: DIRECTORY_ROUTES,
    permissions: DIRECTORY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      verificationPort: typeof verification === "function",
      // Moderator/super-admin are never minted here
      // = denied: listing/claim/correction review
      // and audit/stats refuse tenant users, and
      // listings stay unverified while the port is
      // unbound. Physical businesses list alongside
      // digital services (correction above).
      moderator: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createClassifiedWiring(deps = {}) {
  const moderation = deps.moderationPort
    ?? deps.service?.moderationPort;
  const payment = deps.paymentPort ?? deps.service?.paymentPort;
  return buildWiring({ deps,
    createService: (d) => new ClassifiedService(optsOf(d)),
    createRoutes: createClassifiedRoutes,
    specs: CLASSIFIED_ROUTES,
    permissions: CLASSIFIED_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      moderationPort: typeof moderation === "function",
      paymentPort: typeof payment === "function",
      // Staff roles are refused by the module itself;
      // ads stay pending_moderation, featured stays
      // pending_payment with paid false while ports
      // are unbound. Physical and digital ads both
      // list (no digital-only bar).
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createReviewCompareWiring(deps = {}) {
  const purchase = deps.purchaseVerificationPort
    ?? deps.service?.purchaseVerificationPort;
  const moderation = deps.moderationPort
    ?? deps.service?.moderationPort;
  const entitlement = deps.entitlementPort
    ?? deps.service?.entitlementPort;
  return buildWiring({ deps,
    createService: (d) => new ReviewCompareService(optsOf(d)),
    createRoutes: createReviewCompareRoutes,
    specs: REVIEW_COMPARE_ROUTES,
    permissions: REVIEW_COMPARE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      purchaseVerificationPort: typeof purchase === "function",
      moderationPort: typeof moderation === "function",
      entitlementPort: typeof entitlement === "function",
      // Staff roles are refused by the module itself;
      // proof stays unverified, approved reviews stay
      // moderation_pending and adult-only items stay
      // withheld while ports are unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createWikiDocsWiring(deps = {}) {
  const publish = deps.publishPort ?? deps.service?.publishPort;
  return buildWiring({ deps,
    createService: (d) => new WikiDocsService(optsOf(d)),
    createRoutes: createWikiDocsRoutes,
    specs: WIKI_DOCS_ROUTES,
    permissions: WIKI_DOCS_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      publishPort: typeof publish === "function",
      // Staff roles are refused by the module itself;
      // pages stay publish_pending and never public
      // while the port is unbound.
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

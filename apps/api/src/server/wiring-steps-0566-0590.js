/**
 * Steps 566-590 — CLI / submission / review queue /
 * directory / versioning shared wiring (coordinator
 * merge; all five teams finished with no collision in
 * their own files, module tests 30+25+28+23+32 =
 * 138/138 counted by the coordinator).
 *
 * Spec paths translate to /api/v1: CLI 22, submission
 * 15, review queue 19, directory 17, versioning 17 —
 * 90 operations, each exactly once; catalog stays 49
 * (developer already discovered), router 2203 -> 2293.
 * No route collides with any live surface (exact and
 * parameter-pattern overlap both counted zero). One
 * internal collision was counted and resolved by
 * prefixing the new family: submission and review
 * queue both claim POST .../developer/submissions/:id/
 * withdraw, so the review-queue feedback family (4
 * operations: feedback, feedback/screen, resubmit,
 * withdraw) mounts under /api/v1/developer/
 * review-queue/submissions/:id/... and the submission
 * surface keeps its canonical path; the module still
 * receives its own spec path in dispatch. No DELETE
 * route exists in this cycle — no key, profile,
 * submission, queue item, listing, review, artifact,
 * version or installation history is hard-deleted
 * (profile delete and withdraws are state changes).
 * Routes mount static segments before :id/:slug
 * segments (cli commands/whoami/keys/profiles/
 * projects/packages/screen/usage, submissions screen,
 * review-queue mine/screen/stats/audit, directory
 * categories/private/my-reports/developers, versioning
 * artifacts/installations/screen) so a literal segment
 * is never captured as an id or slug.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is a CLI
 * reviewer or super admin, a submission reviewer,
 * security operator or super admin (the copy-hold
 * release and reviewer list refuse the owner too), a
 * review-queue reviewer, senior reviewer or super
 * admin (the reviewer grant verifier port stays
 * unbound, so no claim can mint a reviewer), a
 * directory manager or super admin (listing sync is
 * admin-only and denied), or a versioning reviewer
 * or super admin (approval is not-own and staff-only,
 * so nothing self-approves) by claim.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * privileged members (owner/admin/staff/teacher) act
 * as developer on the CLI, submission, review-queue
 * and versioning surfaces, and as site_owner on the
 * versioning installation surface; directory
 * privileged members act as developer and other
 * members as site_owner (the catalogue consumer role,
 * no admin power); other members carry no developer-
 * module role and are refused there. Age band and
 * guardian consent come from the child-safety store
 * per request; unknown age is never proven adult.
 * Body/query role/tenant/actor/money/adult/ops claims
 * never reach a module as authority (each route
 * factory overwrites tenant/actor from the host
 * context, and the modules reject claim fields in the
 * body). The CLI key surface receives only the
 * Authorization header (the raw API key is verified
 * by the module against its hash, never stored or
 * logged here).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): CLI submissionPort/previewProvider
 * (submit/status/withdraw and preview honest 503
 * PORT_UNBOUND); submission packagePort (package and
 * asset attach honest 503 PACKAGE_PORT_UNBOUND,
 * nothing uploaded, drafts stay draft); review-queue
 * reviewerGrantVerifier/notificationPort (reviewer
 * work refused, notifications recorded not_sent,
 * never claimed sent); directory entitlementChecker/
 * installVerifier (paid entitlement stays pending,
 * ratings unavailable, reviews honest INSTALL_UNBOUND,
 * no fake owned or counts); versioning signingPort/
 * registryPort (published versions would stay honestly
 * unsigned, unknown-artifact update checks honest 503
 * PORT_UNBOUND, never "no update" by guess). Every
 * JSON answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  CliService, createCliRoutes, CLI_ROUTES,
} from "../modules/developer/cli/index.js";
import {
  createSubmissionService, createSubmissionRoutes,
  SUBMISSION_ROUTES,
} from "../modules/developer/submission/index.js";
import {
  ReviewQueueService, createReviewQueueRoutes,
  REVIEW_QUEUE_ROUTES,
} from "../modules/developer/review-queue/index.js";
import {
  DirectoryService, createDirectoryRoutes,
  DIRECTORY_ROUTES,
} from "../modules/developer/directory/index.js";
import {
  VersioningService, createVersioningRoutes,
  VERSIONING_ROUTES,
} from "../modules/developer/versioning/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { CLI_ROUTES, SUBMISSION_ROUTES,
  REVIEW_QUEUE_ROUTES, DIRECTORY_ROUTES,
  VERSIONING_ROUTES };

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  let livePath;
  if (specPath.startsWith("/api/developer/submissions/")) {
    // Review-queue feedback family: prefixed so its
    // withdraw never shadows the submission surface's
    // canonical POST /developer/submissions/:id/withdraw.
    livePath = specPath.replace(
      /^\/api\/developer\/submissions\//,
      "/api/v1/developer/review-queue/submissions/");
  } else {
    livePath = specPath.startsWith("/api/")
      ? specPath.replace(/^\/api\//, "/api/v1/")
      : `/api/v1${specPath}`;
  }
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

export const CLI_ROUTE_PERMISSIONS =
  permissionsFor(CLI_ROUTES);
export const SUBMISSION_ROUTE_PERMISSIONS =
  permissionsFor(SUBMISSION_ROUTES);
export const REVIEW_QUEUE_ROUTE_PERMISSIONS =
  permissionsFor(REVIEW_QUEUE_ROUTES);
export const DIRECTORY_ROUTE_PERMISSIONS =
  permissionsFor(DIRECTORY_ROUTES);
export const VERSIONING_ROUTE_PERMISSIONS =
  permissionsFor(VERSIONING_ROUTES);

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
      audience: _au, isBot: _ib, scopeId: _sc,
      guardianConsent: _gc, isPlatformAdmin: _ipa,
      isAdmin: _ia, isOps: _io, isReviewer: _ir,
      developerSlug: _ds, ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "member", ageBand: "unknown", audience: "unknown",
          guardianConsent: false };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    const authorization = ctx.headers?.authorization ??
      ctx.headers?.Authorization;
    const res = await handle({ method, path,
      body: { ...(ctx.body ?? {}) }, query: cleanQuery,
      headers: typeof authorization === "string"
        ? { authorization } : {},
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role: actor.role ?? "member",
        audience: actor.audience === "adult" ? "adult" : "unknown",
        ageBand: ["adult", "minor", "unknown"]
          .includes(actor.ageBand) ? actor.ageBand : "unknown",
        guardianConsent: actor.guardianConsent === true,
        accountSuspended: actor.accountSuspended === true,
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
    const headers = res.headers
      ? { ...res.headers,
          ...(res.headers.location
            ? { location: String(res.headers.location)
                .replace(/^\/api\//, "/api/v1/") } : {}) }
      : undefined;
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body)) {
      const wrapped = "data" in res.body ? res.body
        : { data: res.body };
      return { status: res.status, headers,
        body: { ...wrapped, portsBound } };
    }
    return { status: res.status, headers, body: res.body };
  };
  // Static segments before :id/:slug segments, stable
  // within each class, so /developer/cli/keys,
  // /developer/submissions/screen,
  // /admin/review-queue/stats,
  // /developer/directory/private and
  // /developer/versioning/screen are never captured
  // as an id or slug.
  const paramCount = (spec) =>
    (translate(spec).livePath.match(/:/g) ?? []).length;
  const ordered = [...specs].sort(
    (a, b) => paramCount(a) - paramCount(b));
  const routes = ordered.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createCliWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new CliService(opts);
    },
    createRoutes: createCliRoutes,
    specs: CLI_ROUTES,
    permissions: CLI_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      submissionPort: bound(deps, "submissionPort"),
      previewProvider: bound(deps, "previewProvider"),
      // Reviewer/super-admin grant absent = denied;
      // submit/preview stay honest PORT_UNBOUND.
      reviewerGrant: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSubmissionWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return createSubmissionService(opts);
    },
    createRoutes: createSubmissionRoutes,
    specs: SUBMISSION_ROUTES,
    permissions: SUBMISSION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      packagePort: Boolean(deps.packagePort ??
        deps.service?.packagePortBound?.()),
      // Reviewer/security/super-admin grant absent =
      // denied; the copy-hold release is staff-only and
      // package attach stays honest PACKAGE_PORT_UNBOUND.
      reviewerGrant: false,
      securityOperator: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createReviewQueueWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new ReviewQueueService(opts);
    },
    createRoutes: createReviewQueueRoutes,
    specs: REVIEW_QUEUE_ROUTES,
    permissions: REVIEW_QUEUE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      reviewerGrantVerifier: bound(deps, "reviewerGrantVerifier"),
      notificationPort: bound(deps, "notificationPort"),
      // Reviewer grant absent = denied and the verifier
      // port stays unbound; notifications stay not_sent.
      reviewerGrant: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createDirectoryWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new DirectoryService(opts);
    },
    createRoutes: createDirectoryRoutes,
    specs: DIRECTORY_ROUTES,
    permissions: DIRECTORY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      entitlementChecker: bound(deps, "entitlementChecker"),
      installVerifier: bound(deps, "installVerifier"),
      // Directory-manager/super-admin grant absent =
      // denied; sync is admin-only, paid entitlement
      // stays pending and installs unavailable.
      directoryManager: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createVersioningWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new VersioningService(opts);
    },
    createRoutes: createVersioningRoutes,
    specs: VERSIONING_ROUTES,
    permissions: VERSIONING_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      signingPort: bound(deps, "signingPort"),
      registryPort: bound(deps, "registryPort"),
      // Reviewer/super-admin grant absent = denied;
      // approval is not-own and staff-only, published
      // versions stay unsigned, registry PORT_UNBOUND.
      reviewerGrant: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

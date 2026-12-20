/**
 * Wave 10 Dev1 — real wiring: identity + tenant + rbac into the server.
 * Wave 11 Dev5 — learning + courses + books (content-wiring.js).
 * Wave 11 Dev1 — wallet + billing + payments (money-wiring.js).
 * Wave 12 Dev4 — community + chat + support + notifications (comms-wiring.js).
 * Wave 12 Dev5 — site-builder + miniapps + developer + search +
 *                reputation (platform-wiring.js).
 * Wave 12 Dev2 — institution + exam + attendance + fees +
 *                admission (education-wiring.js).
 * Wave 12 Dev3 — shop + freelance + creator + portfolio + jobs +
 *                booking (marketplace-wiring.js).
 * Wave 13 Dev4 — ai + earning (ai-earning-wiring.js).
 * Wave 13 Dev3 — files + audit + domains + language (infra-wiring.js).
 * Wave 13 Dev2 — sso + ads + automation + analytics (growth-wiring.js).
 *
 * createWiredApp() constructs the services, injects identity as
 * the session verifier and RBAC as the permission checker, and mounts:
 *  - identity routes  register/login/logout/session/profile/…
 *  - tenant routes    create/list/members/context/… with dotted
 *                     permission gates (TENANT_ROUTE_PERMISSIONS)
 *  - rbac routes      matrix/me/check/assignments/custom-roles
 *  - learning routes  tenant.resource.* gates + membership-derived
 *                     learning roles (content-wiring.js)
 *  - courses routes   public published catalog, authenticated
 *                     instructor/learner flows, paid gate in service
 *  - books routes     public catalog, authenticated reading/shelf,
 *                     platform-gated entitlement grant/revoke
 *  - wallet routes    tenant.wallet.* self-service, platform.wallet.*
 *                     operating powers (money-wiring.js)
 *  - billing routes   tenant.billing.* buy/sell, signed webhook,
 *                     platform.billing.refund
 *  - payments routes  tenant.payment.* payer-owned, signed webhook,
 *                     platform.payment.* operate/read
 *  - community routes public discovery (optional-auth private reads),
 *                     authenticated domain-checked writes/moderation
 *  - chat routes      tenant.resource.* gates, membership+shared-group
 *                     directory snapshot, tenant/platform moderation
 *  - support routes   tenant-bound tickets, membership-derived
 *                     requester/agent/admin roles
 *  - notifications    tenant-bound inbox/preferences, manager enqueue
 *                     (in_app only), platform queue stats/process
 *  - site-builder     public published sites/render, member editorial
 *                     workflow, platform suspension/kill-switch
 *  - miniapps         public store, publisher review lifecycle,
 *                     tenant-bound installs/launch sandbox policy
 *  - developer        theme/plugin listings, review lifecycle,
 *                     hashed API keys (never a session auth path)
 *  - search           public + viewer-scoped search/suggest, owner-
 *                     only indexing with server-derived reputation
 *  - reputation       peer events (actor = session), moderator system
 *                     events/disputes, privacy-gated profiles
 *  - education routes tenant.institution/exam/attendance/fees/
 *                     admission.* gates + membership-derived roles
 *                     (admission applying is authenticated/own)
 *  - marketplace      shop/freelance/creator/portfolio/jobs/booking:
 *                     public published catalogs (redacted),
 *                     authenticated owner/party flows, platform
 *                     moderation vs money gates kept separate
 *                     (marketplace-wiring.js)
 *  - ai routes        public honest status (no provider/models by
 *                     default), authenticated complete/tutor/usage
 *                     charged to the session account, budget grants
 *                     platform.system.configure (ai-earning-wiring.js)
 *  - files/audit/     tenant-bound files (host byte/scan ports,
 *    domains/language honest 503s when absent), audit reads/export
 *                     (no HTTP append), slug/custom-domain lifecycle
 *                     (pending_dns/ssl pending without providers),
 *                     language SRS/drills with events relayed to
 *                     the tenant audit chain (infra-wiring.js)
 *  - earning routes   public redacted catalog/reviews, authenticated
 *                     seller/buyer flows, moderation vs payout vs
 *                     refund gates separate; payment confirmation
 *                     is never an HTTP route (host calls the service
 *                     after a verified gateway webhook)
 *  - growth routes    sso OAuth+PKCE (client-credential token
 *                     endpoint, Bearer userinfo), ads owner/ops
 *                     split + public serving, automation +
 *                     analytics tenant.integration.manage-bound
 *                     (growth-wiring.js)
 * plus the built-in session routes (GET /auth/me, /auth/csrf).
 * createApp() alone keeps the honest auth stub; `node server.js`
 * runs this wired app.
 *
 * Session -> tenant context: a login starts with NO tenant context.
 * Creating a tenant or POST /api/v1/tenants/context binds the session
 * to that tenant (server-side map keyed by session id, never a header
 * or body value). The verifier revalidates membership + tenant status
 * on EVERY request, so removal/suspension takes effect immediately;
 * logout, session revoke, closure and recovery clear bindings.
 * Dotted tenant.* gates check the bound tenant: acting in another
 * tenant requires switching context first, even for its owner.
 *
 * Membership <-> RBAC: tenant membership is the authority for system
 * tenant roles. Create/invite-accept/change-role/remove mirror into
 * RBAC via rbac.syncTenantMembership, and the RBAC HTTP routes
 * refuse direct
 * assignment/revocation of tenant system roles, so the two can never
 * diverge through the API. Custom roles are assigned via RBAC routes,
 * to tenant members only.
 *
 * Declared route rate limits: identity routes declare per-route
 * buckets (ip/email/account/token); the wrapping below enforces them
 * on top of the server's global+auth IP buckets, answering a generic
 * 429 that does not say which bucket tripped. Token buckets key on a
 * SHA-256 of the token, never the raw value. Login/recovery declare
 * an IP bucket only — no email bucket, which would punish the
 * mailbox owner (login design 2.2).
 *
 * Login session fixation (login design 2.6): a session cookie
 * presented with a successful login is revoked server-side before
 * the answer returns; if that revoke fails the login errors instead
 * of claiming success. Login audit (2.5): identity's onLoginEvent
 * hook is bound to the audit module only when the caller injects
 * auditDeps { service, tenantId } — the audit log is per-tenant and
 * a login has no tenant context, so the default wiring records no
 * login audit and app.loginAudit states that plainly.
 *
 * Persistence honesty: defaults are the modules' in-memory adapters —
 * a restart loses accounts, tenants and assignments. Readiness says
 * so (persistence check fails, /health/ready 503) until the caller
 * injects durable repositories/store and declares persistent: true.
 * The session-context map is likewise single-process memory; losing
 * it only means users switch tenant context again.
 *
 * Wave 17 Dev1 — database mode: createWiredApp({ database: { env } })
 * (server.js passes process.env, so DATABASE_URL turns it on) wires
 * PostgreSQL via postgres-wiring.js: identity+tenant become truly
 * durable (async SQL repositories), 26 modules hydrate a boot
 * snapshot, and the 11 tenant-scoped modules merged-hydrate every
 * tenant into their single wired service (Wave 19 Dev3). All 37
 * snapshot/tenant modules write through (Wave 18 + Wave 19
 * batches); none is left purely in-memory. Readiness gains a live
 * `database` SELECT 1
 * check and persistence reports "postgres-partial" with the exact
 * module lists, ok:false — DATABASE_URL alone never makes readiness
 * green. A configured-but-unreachable DB aborts boot; there is no
 * silent in-memory fallback. app.close() closes the pool.
 *
 * Wave 19 Dev5 — mail: createWiredApp({ mail: { env } }) (server.js
 * passes process.env) builds the notifications module's real mail
 * provider (SMTP/Resend from MAIL_* env, mail-wiring.js) and wires
 * ONE provider into both identity (verification/recovery/existing-
 * account mailer — register stops answering not_configured) and
 * notifications (email channel for host enqueues; HTTP enqueue stays
 * in_app-only). A queue worker drains identity mail jobs and the
 * notifications queue; app.close() stops it. Readiness gains a
 * `mail` check that is ok ONLY after proof (a provider acceptance
 * or SMTP verify probe) — configured-but-unverified and
 * not_configured both fail it honestly. Caller-injected
 * identityDeps.mailer / notifications email provider always win.
 * No mail option: previous behaviour exactly (no mailer, no check).
 */
import { createApp } from "./app.js";
import { rbacPermissionChecker } from "./permissions.js";
import { sessionTokenFromHeaders } from "./session.js";
import { createHash } from "node:crypto";
import { HttpError } from "./errors.js";
import { RateLimiter, normalizeRateLimitConfig } from "./rate-limit.js";
import {
  IdentityService, InMemoryIdentityRepository, identityRoutes,
} from "../modules/identity/index.ts";
import {
  TenantService, InMemoryTenantRepository, tenantRoutes,
} from "../modules/tenant/index.ts";
import {
  RbacService, RbacStore, createRbacRoutes, ROLE_BY_CODE,
} from "../modules/rbac/index.js";
import { registerContentModules } from "./content-wiring.js";
import { registerMoneyModules } from "./money-wiring.js";
import { registerCommsModules } from "./comms-wiring.js";
import { registerPlatformModules } from "./platform-wiring.js";
import { registerEducationModules } from "./education-wiring.js";
import { registerMarketplaceModules } from "./marketplace-wiring.js";
import { registerAiEarningModules } from "./ai-earning-wiring.js";
import { CORE_SCHEMA_OVERRIDES } from "./openapi-overrides.js";
import { registerInfraModules } from "./infra-wiring.js";
import { registerGrowthModules, identityUserProfileProvider } from "./growth-wiring.js";
import { createServerMail } from "./mail-wiring.js";
import { createDefaultTermsRegistry, consentKindFor } from "./terms-registry.js";

export { createServerMail } from "./mail-wiring.js";

export {
  LEARNING_ROUTE_PERMISSIONS, TENANT_ROLE_TO_LEARNING_ROLES,
} from "./content-wiring.js";
export {
  WALLET_ROUTE_PERMISSIONS, BILLING_ROUTE_PERMISSIONS, PAYMENTS_ROUTE_PERMISSIONS,
} from "./money-wiring.js";
export {
  COMMUNITY_ROUTE_PERMISSIONS, CHAT_ROUTE_PERMISSIONS,
  SUPPORT_ROUTE_PERMISSIONS, NOTIFICATION_ROUTE_PERMISSIONS,
} from "./comms-wiring.js";
export { EDUCATION_ROUTE_PERMISSIONS } from "./education-wiring.js";
export { MARKETPLACE_ROUTE_PERMISSIONS } from "./marketplace-wiring.js";
export {
  AI_ROUTE_PERMISSIONS, EARNING_ROUTE_PERMISSIONS, EARNING_NOT_MOUNTED_ROUTES,
} from "./ai-earning-wiring.js";
export { INFRA_ROUTE_PERMISSIONS } from "./infra-wiring.js";

const TENANT_ROLE_TO_RBAC = Object.freeze({
  owner: "tenant_owner",
  admin: "tenant_admin",
  manager: "tenant_manager",
  member: "tenant_member",
  viewer: "tenant_viewer",
});

/**
 * Dotted gates layered over the tenant module's own authenticated
 * routes. The dotted gate is necessary, not sufficient: the tenant
 * service re-checks its own role permissions and is stricter in
 * places (member list is manager+ there although RBAC viewer/member
 * hold tenant.member.read; inviting needs owner/admin although
 * manager holds tenant.member.invite). Both must pass.
 * Routes not listed stay "authenticated" because a dotted code
 * would be wrong for them: creating/listing tenants and switching
 * context are how a context is earned; member removal must
 * keep self-leave working. Activate/suspension keep the tenant
 * module's own platform gates (platform.tenant.review / .suspend,
 * SEC-11): no tenant role satisfies them, and the handler below
 * derives ctx.platformPermissions from RBAC so the service's own
 * re-check sees the same grants as the dotted gate.
 */
export const TENANT_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/tenants/:id": "tenant.profile.read",
  "PATCH /api/v1/tenants/:id/settings": "tenant.settings.update",
  "GET /api/v1/tenants/:id/members": "tenant.member.read",
  "POST /api/v1/tenants/:id/members": "tenant.member.invite",
  "POST /api/v1/tenants/:id/members/invite": "tenant.member.invite",
  "PATCH /api/v1/tenants/:id/members/:accountId/role": "tenant.rbac.assign",
  "POST /api/v1/tenants/:id/submit-review": "tenant.settings.update",
  "POST /api/v1/tenants/:id/exports": "tenant.data.export",
  "GET /api/v1/tenants/:id/quotas": "tenant.profile.read",
});

const RBAC_ERROR_BN = {
  PERMISSION_DENIED: "এই কাজের অনুমতি আপনার নেই",
  UNAUTHENTICATED: "প্রথমে লগইন করতে হবে",
  NOT_FOUND: "খুঁজে পাওয়া যায়নি",
  ROLE_NOT_FOUND: "এই ভূমিকা পাওয়া যায়নি",
  ASSIGNMENT_CONFLICT: "এই ভূমিকা বরাদ্দ ইতিমধ্যে আছে",
  CUSTOM_ROLE_EXISTS: "এই নামে কাস্টম ভূমিকা ইতিমধ্যে আছে",
  MODULE_DISABLED: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

const MAX_SESSION_CONTEXTS = 10_000;

const LOGIN_AUDIT_OUTCOMES = Object.freeze({
  success: "success",
  invalid_credentials: "failure",
  locked: "denied",
  closed: "denied",
});

/**
 * Map identity's onLoginEvent hook onto the audit module's append()
 * (login design 2.5). The audit log is strictly per-tenant — every
 * append needs a tenantId chain and an actorId — while a login has
 * no tenant context yet and an unknown-email attempt has no account.
 * So this binding exists only when the caller injects BOTH an audit
 * service and the chain tenantId designated for platform login
 * events (auditDeps); the default wiring injects neither and login
 * audit storage stays honestly unbound (app.loginAudit says so)
 * rather than inventing a chain. Unknown-account attempts record
 * actorId "unknown" / actorType "system"; the event itself carries
 * no password, token or email, and none is added here. Append
 * failures throw: identity routes them to onLoginEventError and the
 * login answer is unchanged — they are never swallowed here. The
 * append result is RETURNED (login design 7.2): an async audit
 * store's rejection then reaches identity's awaited hook call and
 * onLoginEventError instead of dying as an unhandled rejection.
 */
export function createLoginAuditHook({ service, tenantId } = {}) {
  if (!service || typeof service.append !== "function") {
    throw new TypeError("createLoginAuditHook requires an audit service with append()");
  }
  if (typeof tenantId !== "string" || tenantId === "") {
    throw new TypeError("createLoginAuditHook requires the audit chain tenantId");
  }
  return (event) => {
    const outcome = LOGIN_AUDIT_OUTCOMES[event?.outcome];
    if (!outcome) {
      throw new Error(`unknown login event outcome: ${event?.outcome}`);
    }
    const accountId = typeof event.accountId === "string" && event.accountId !== ""
      ? event.accountId : null;
    return service.append({
      tenantId,
      actorId: accountId ?? "unknown",
      actorType: accountId ? "user" : "system",
      action: "identity.login",
      resourceType: "account",
      resourceId: accountId,
      outcome,
      metadata: {
        loginOutcome: event.outcome,
        deviceLabel: typeof event.deviceLabel === "string" ? event.deviceLabel : "unknown",
      },
    });
  };
}

export async function createWiredApp({
  modulesDir = undefined,
  loadModuleCode = false, // SEC-20: never import unwired module code by default
  corsOrigins = [],
  session = undefined,
  rateLimit = undefined,
  bodyLimitBytes = undefined,
  logger = null,
  identityDeps = {},
  tenantDeps = {},
  rbacDeps = {},
  learningDeps = {},
  coursesDeps = {},
  booksDeps = {},
  walletDeps = {},
  billingDeps = {},
  paymentsDeps = {},
  communityDeps = {},
  chatDeps = {},
  supportDeps = {},
  notificationsDeps = {},
  siteBuilderDeps = {},
  miniappsDeps = {},
  developerDeps = {},
  searchDeps = {},
  reputationDeps = {},
  institutionDeps = {},
  examDeps = {},
  attendanceDeps = {},
  feesDeps = {},
  admissionDeps = {},
  shopDeps = {},
  freelanceDeps = {},
  creatorDeps = {},
  portfolioDeps = {},
  jobsDeps = {},
  bookingDeps = {},
  aiDeps = {},
  earningDeps = {},
  filesDeps = {},
  domainsDeps = {},
  languageDeps = {},
  ssoDeps = {},
  adsDeps = {},
  automationDeps = {},
  analyticsDeps = {},
  auditDeps = {},
  persistent = false,
  // Wave 17: { env } | { pool } | { adapter } — see postgres-wiring.js.
  // null (default) keeps the in-memory path exactly as before;
  // server.js passes { env: process.env } so DATABASE_URL enables it.
  database = null,
  // Wave 19: { env, fetchImpl?, connectImpl?, appBaseUrl?,
  // workerIntervalMs? } — see mail-wiring.js. null (default) keeps
  // the no-mailer behaviour; server.js passes { env: process.env }.
  mail = null,
  now = null,
} = {}) {
  if (persistent && !(identityDeps.repo && tenantDeps.repo && rbacDeps.store &&
      learningDeps.service && coursesDeps.service && booksDeps.service &&
      (walletDeps.store || walletDeps.service) &&
      (billingDeps.store || billingDeps.service) && paymentsDeps.service &&
      communityDeps.service && chatDeps.service && supportDeps.service &&
      notificationsDeps.service &&
      (siteBuilderDeps.service || siteBuilderDeps.store) &&
      (miniappsDeps.registry || miniappsDeps.service) && miniappsDeps.installs &&
      (developerDeps.registry || developerDeps.service) &&
      searchDeps.service && reputationDeps.service &&
      institutionDeps.service && examDeps.service && attendanceDeps.service &&
      feesDeps.service && admissionDeps.service &&
      shopDeps.service && freelanceDeps.service && creatorDeps.service &&
      portfolioDeps.service && jobsDeps.service && bookingDeps.service &&
      (aiDeps.service || aiDeps.ledger) &&
      (earningDeps.service || earningDeps.store) &&
      filesDeps.service && auditDeps.service && domainsDeps.service &&
      languageDeps.service && ssoDeps.service && adsDeps.service &&
      automationDeps.service && analyticsDeps.service)) {
    throw new TypeError(
      "persistent: true requires injected identityDeps.repo, tenantDeps.repo, rbacDeps.store, " +
      "learningDeps.service, coursesDeps.service, booksDeps.service, " +
      "walletDeps.store/service, billingDeps.store/service, paymentsDeps.service, " +
      "communityDeps.service, chatDeps.service, supportDeps.service, " +
      "notificationsDeps.service, siteBuilderDeps.service/store, " +
      "miniappsDeps.registry/service+installs, developerDeps.registry/service, " +
      "searchDeps.service, reputationDeps.service, institutionDeps.service, " +
      "examDeps.service, attendanceDeps.service, feesDeps.service, " +
      "admissionDeps.service, shopDeps.service, freelanceDeps.service, " +
      "creatorDeps.service, portfolioDeps.service, jobsDeps.service, " +
      "bookingDeps.service, aiDeps.service/ledger, earningDeps.service/store, " +
      "filesDeps.service, auditDeps.service (+tenantId login chain), " +
      "domainsDeps.service, languageDeps.service, ssoDeps.service, " +
      "adsDeps.service, automationDeps.service and analyticsDeps.service — " +
      "the in-memory defaults must never be declared durable",
    );
  }
  // Wave 17 database mode (postgres-wiring.js): build the adapter,
  // prove SELECT 1, hydrate snapshots, and merge the resulting deps
  // UNDER the caller's (caller-injected services/repos win per
  // module). Dynamic import so the in-memory path never loads the
  // PG adapters or packages/db. Boot failures propagate — no
  // silent fallback to in-memory after DATABASE_URL was set.
  const callerAuditService = auditDeps.service;
  let pg = null;
  if (database !== null && database !== undefined) {
    if (typeof database !== "object") {
      throw new TypeError("database must be { env } | { pool } | { adapter }");
    }
    const { createPostgresWiring } = await import("./postgres-wiring.js");
    pg = await createPostgresWiring({
      ...database,
      logger: database.logger ?? logger,
      now,
      rootDomain: tenantDeps.config?.rootDomain ?? null,
      deps: {
        identityDeps, tenantDeps, rbacDeps, coursesDeps, booksDeps,
        paymentsDeps, communityDeps, siteBuilderDeps, miniappsDeps,
        developerDeps, searchDeps, reputationDeps, attendanceDeps,
        feesDeps, admissionDeps, shopDeps, freelanceDeps, creatorDeps,
        portfolioDeps, jobsDeps, bookingDeps, aiDeps, earningDeps,
        domainsDeps, ssoDeps, adsDeps, automationDeps, analyticsDeps,
        walletDeps, billingDeps, learningDeps, chatDeps, supportDeps,
        notificationsDeps, institutionDeps, examDeps, filesDeps,
        auditDeps, languageDeps,
      },
    });
    if (pg) {
      const merge = (caller, key) => ({ ...(pg.deps[key] ?? {}), ...caller });
      identityDeps = merge(identityDeps, "identityDeps");
      tenantDeps = merge(tenantDeps, "tenantDeps");
      rbacDeps = merge(rbacDeps, "rbacDeps");
      coursesDeps = merge(coursesDeps, "coursesDeps");
      booksDeps = merge(booksDeps, "booksDeps");
      paymentsDeps = merge(paymentsDeps, "paymentsDeps");
      communityDeps = merge(communityDeps, "communityDeps");
      siteBuilderDeps = merge(siteBuilderDeps, "siteBuilderDeps");
      miniappsDeps = merge(miniappsDeps, "miniappsDeps");
      developerDeps = merge(developerDeps, "developerDeps");
      searchDeps = merge(searchDeps, "searchDeps");
      reputationDeps = merge(reputationDeps, "reputationDeps");
      attendanceDeps = merge(attendanceDeps, "attendanceDeps");
      feesDeps = merge(feesDeps, "feesDeps");
      admissionDeps = merge(admissionDeps, "admissionDeps");
      shopDeps = merge(shopDeps, "shopDeps");
      freelanceDeps = merge(freelanceDeps, "freelanceDeps");
      creatorDeps = merge(creatorDeps, "creatorDeps");
      portfolioDeps = merge(portfolioDeps, "portfolioDeps");
      jobsDeps = merge(jobsDeps, "jobsDeps");
      bookingDeps = merge(bookingDeps, "bookingDeps");
      aiDeps = merge(aiDeps, "aiDeps");
      earningDeps = merge(earningDeps, "earningDeps");
      domainsDeps = merge(domainsDeps, "domainsDeps");
      ssoDeps = merge(ssoDeps, "ssoDeps");
      adsDeps = merge(adsDeps, "adsDeps");
      automationDeps = merge(automationDeps, "automationDeps");
      analyticsDeps = merge(analyticsDeps, "analyticsDeps");
      walletDeps = merge(walletDeps, "walletDeps");
      billingDeps = merge(billingDeps, "billingDeps");
      learningDeps = merge(learningDeps, "learningDeps");
      chatDeps = merge(chatDeps, "chatDeps");
      supportDeps = merge(supportDeps, "supportDeps");
      notificationsDeps = merge(notificationsDeps, "notificationsDeps");
      institutionDeps = merge(institutionDeps, "institutionDeps");
      examDeps = merge(examDeps, "examDeps");
      filesDeps = merge(filesDeps, "filesDeps");
      auditDeps = merge(auditDeps, "auditDeps");
      languageDeps = merge(languageDeps, "languageDeps");
    }
  }
  // Wave 22: database mode auto-wires the shared PostgreSQL
  // rate-limit store (all buckets: global/strict/account/declared)
  // unless the caller injected their own store or disabled rate
  // limiting. A missing platform migration aborts boot here —
  // per-process counters in database mode would silently multiply
  // every limit by instance count. Caller store always wins.
  let effectiveRateLimit = rateLimit;
  if (pg && rateLimit !== false && rateLimit?.enabled !== false &&
      !rateLimit?.store) {
    try {
      const store = await pg.rateLimitStore();
      effectiveRateLimit = { ...(rateLimit ?? {}), store };
    } catch (err) {
      await pg.close().catch(() => {});
      throw err;
    }
  }
  // Login audit binding (login design 2.5): only when the caller
  // injects an audit service AND its designated chain tenantId.
  // Half a configuration fails loud instead of silently recording
  // nothing; no configuration leaves the hook unbound and says so
  // in app.loginAudit. A caller-supplied identityDeps.onLoginEvent
  // always wins over this binding (and then auditDeps records
  // nothing — loginAudit reports that too).
  // A Postgres-hydrated audit service alone is not a login-chain
  // configuration: binding still needs the caller's chain tenantId
  // (which may now pair with the hydrated service). A caller service
  // without tenantId remains the half-configuration error below.
  const auditConfigured =
    callerAuditService !== undefined || auditDeps.tenantId !== undefined;
  if (auditConfigured &&
      (typeof auditDeps.service?.append !== "function" ||
       typeof auditDeps.tenantId !== "string" || auditDeps.tenantId === "")) {
    throw new TypeError(
      "auditDeps requires both service (with append()) and tenantId (the audit chain " +
      "designated for platform login events); half a configuration would record nothing",
    );
  }
  if (auditDeps.onError !== undefined && typeof auditDeps.onError !== "function") {
    throw new TypeError("auditDeps.onError must be a function");
  }
  const callerLoginHook = typeof identityDeps.onLoginEvent === "function";
  const loginAuditBound = auditConfigured && !callerLoginHook;
  const loginAudit = Object.freeze(loginAuditBound
    ? {
        bound: true,
        tenantId: auditDeps.tenantId,
        errorPath: auditDeps.onError ? "auditDeps.onError" : logger ? "logger" : "none",
      }
    : {
        bound: false,
        reason: callerLoginHook
          ? "identityDeps.onLoginEvent supplied by caller; audit binding not applied"
          : "no audit service + chain tenantId injected (auditDeps); " +
            "the audit log is per-tenant and a login has no tenant context",
      });
  // Wave 19 mail bundle (throws MAIL_CONFIG_INVALID on a named but
  // incomplete provider — boot fails loud, never silently dead mail).
  const serverMail = createServerMail(mail);
  if (serverMail?.identityMailer && identityDeps.mailer === undefined) {
    identityDeps = { ...identityDeps, mailer: serverMail.identityMailer };
  }
  if (serverMail?.configured && identityDeps.onMailJobError === undefined) {
    identityDeps = {
      ...identityDeps,
      // Queue/mail failures surface in logs (kind + scrubbed error
      // only — never the token, never in a request answer).
      onMailJobError: (error, job) =>
        logger?.error?.(`identity mail job failed (${job.kind})`, error),
    };
  }
  // Wave 23: terms registry wired into identity — current/accepted
  // versions and acceptance records come from the registry (v1
  // placeholder, honestly marked), not a hardcoded string.
  // Caller/postgres-injected registry wins. SEC-36: the same
  // instance feeds the readiness terms gate below, resolved live
  // per call so an operator making a real version effective flips
  // it without a restart.
  const termsRegistry = identityDeps.termsRegistry ??
    createDefaultTermsRegistry();
  const identity = new IdentityService({
    repo: new InMemoryIdentityRepository(),
    termsRegistry,
    ...(now ? { now } : {}),
    ...(loginAuditBound
      ? {
          onLoginEvent: createLoginAuditHook({
            service: auditDeps.service, tenantId: auditDeps.tenantId,
          }),
          onLoginEventError: auditDeps.onError ??
            ((error, event) => logger?.error?.("login audit append failed", error, event)),
        }
      : {}),
    ...identityDeps,
  });
  // Wave 27: invite -> in-app notification. SEC-37: blind
  // identifier invites (ghost/unverified/member/at-cap) never reach
  // this hook, so a notification exists only for a deliverable
  // invite and its absence tells the inviter nothing. The notifications
  // service is built later by registerCommsModules, so the hook
  // closes over a holder filled before createWiredApp returns (no
  // request is served before then). A caller-injected
  // tenantDeps.onInviteCreated wins over this wiring, like
  // resolveInviteTarget below.
  const inviteNotifier = { notifications: null };
  const INVITE_ROLE_LABELS = {
    bn: { owner: "মালিক", admin: "অ্যাডমিন", manager: "ম্যানেজার",
      member: "সদস্য", viewer: "দর্শক" },
    en: { owner: "owner", admin: "admin", manager: "manager",
      member: "member", viewer: "viewer" },
  };
  const notifyTenantInvite = async ({ invite, tenant: invitedTenant,
    previousLiveInvite }) => {
    const notifications = inviteNotifier.notifications;
    if (!notifications) return;
    // Duplicate invite (same live pending invite, same role):
    // superseding it must not notify twice. A role change, or a
    // re-invite after decline/revoke/expiry, notifies again.
    if (previousLiveInvite && previousLiveInvite.role === invite.role) return;
    try {
      // in_app ONLY: no email/SMS/push is queued and none is
      // claimed, even when a mail provider is configured. Stored
      // under the inviting tenant (RLS/hydrate context); the
      // invitee reads it through the own-invite inbox exception
      // (notifications service listOwnInbox) before joining.
      // senderId stays null (system enqueue). The dedupe key is
      // per-invite: duplicate-invite suppression is the
      // previousLiveInvite guard above, and a re-invite after
      // decline/revoke/expiry (new invite id) must notify again
      // even inside the dedupe window.
      await notifications.enqueue({
        tenantId: invitedTenant.id,
        userId: invite.accountId,
        templateId: "tenant_invite",
        vars: {
          tenantName: invitedTenant.displayName,
          tenantSlug: invitedTenant.slug,
          role: INVITE_ROLE_LABELS[invitedTenant.locale]?.[invite.role]
            ?? invite.role,
        },
        channels: ["in_app"],
        locale: invitedTenant.locale,
        dedupeKey: `tenant-invite:${invite.id}`,
      });
      // One real processing step so in-app delivery (or an honest
      // queued/suppressed state under quiet hours / opt-out) is
      // settled before the invite request answers.
      await notifications.processQueue({ limit: 100 });
    } catch (err) {
      // The invite record already exists and is discoverable via
      // GET /tenants/my-invites; a notification failure must not
      // fail the invite request or pretend the invite did not
      // happen. Log loudly — never claim a notification was sent.
      logger?.error?.(
        `tenant invite notification failed (tenant ${invitedTenant.id}, ` +
        `invite ${invite.id})`, err);
    }
  };
  const tenant = new TenantService({
    repo: new InMemoryTenantRepository(),
    // Wave 26: invite-by-email/handle resolution. Host-only; the
    // tenant endpoint answers one uniform shape either way, so this
    // never becomes an existence oracle (SEC-37: the owner's invite
    // list likewise shows one anonymized entry per attempt). Works
    // in PG mode too: only
    // the repo is injected there, the service is built here where
    // the (possibly PG-backed) identity service exists.
    resolveInviteTarget: ({ kind, value }) =>
      identity.resolveAccountIdForInvite(kind, value),
    onInviteCreated: notifyTenantInvite,
    ...(now ? { now } : {}),
    ...tenantDeps,
  });
  // Postgres mode injects a write-through-wrapped service
  // (rbacDeps.service); in-memory mode builds one over the store.
  const { service: injectedRbac, ...rbacOptions } = rbacDeps;
  const rbac = injectedRbac ?? new RbacService({
    store: new RbacStore(),
    ...(now ? { now: () => now().getTime() } : {}),
    ...rbacOptions,
  });
  // A Postgres-hydrated SsoService arrives as a ready service, so
  // growth-wiring's identity-claims provider would never be attached
  // and userinfo would silently lose claims. Attach it here unless
  // the caller supplied their own provider.
  if (pg && ssoDeps.service && !ssoDeps.userProfileProvider &&
      !ssoDeps.service.userProfileProvider) {
    ssoDeps.service.userProfileProvider = identityUserProfileProvider(identity);
  }

  // sessionId -> { accountId, tenantId }; insertion order = eviction order.
  const sessionContexts = new Map();
  const bindContext = (sessionId, accountId, tenantId) => {
    if (!sessionId || !accountId || !tenantId) return;
    sessionContexts.delete(sessionId);
    sessionContexts.set(sessionId, { accountId, tenantId });
    while (sessionContexts.size > MAX_SESSION_CONTEXTS) {
      sessionContexts.delete(sessionContexts.keys().next().value);
    }
  };
  const clearContexts = (predicate) => {
    for (const [sessionId, binding] of sessionContexts) {
      if (predicate(sessionId, binding)) sessionContexts.delete(sessionId);
    }
  };

  const authVerifier = async (_headers, { sessionToken }) => {
    if (!sessionToken) return null; // cookie session only; no bearer path
    let verified;
    try {
      verified = await identity.authenticate(sessionToken);
    } catch {
      return null; // revoked/expired/closed: plain 401, no detail leak
    }
    let tenantId = null;
    const binding = sessionContexts.get(verified.sessionId);
    if (binding && binding.accountId === verified.accountId) {
      try {
        // Revalidate membership + status every request: removal or
        // suspension unbinds immediately, no stale context survives.
        tenantId = (await tenant.switchContext(verified.accountId, binding.tenantId)).tenantId;
      } catch {
        sessionContexts.delete(verified.sessionId);
      }
    } else if (binding) {
      sessionContexts.delete(verified.sessionId);
    }
    return {
      accountId: verified.accountId, sessionId: verified.sessionId, tenantId,
      sessionExpiresAt: verified.expiresAt ?? null,
      // SEC-03: session-bound step-up stamp from identity, never body.
      stepUpVerifiedAt: verified.stepUpVerifiedAt ?? null,
    };
  };

  const app = await createApp({
    modulesDir,
    loadModuleCode,
    authVerifier,
    permissionChecker: rbacPermissionChecker(rbac),
    builtinAuthRoutes: "session",
    openApiOverrides: CORE_SCHEMA_OVERRIDES,
    readinessChecks: {
      // Live SELECT 1 per readiness call (never cached boot state).
      ...(pg ? { database: () => pg.databaseCheck() } : {}),
      // Wave 23: platform migration + runtime roles state, live
      // re-assessed; ok:false until applied + roles on + probed.
      ...(pg ? { databaseRoles: () => pg.rolesCheck() } : {}),
      ...(serverMail ? { mail: () => serverMail.readiness() } : {}),
      // SEC-36: placeholder terms are not production-ready. While
      // the effective version has no published, hash-verified text
      // this fails with the reason (ops detail; public sees ok
      // only) — readiness cannot go green on placeholder-consent.
      terms: () => {
        if (typeof termsRegistry.readiness === "function") {
          return termsRegistry.readiness();
        }
        const current = termsRegistry.currentVersion?.() ?? null;
        const placeholder = current ? current.placeholder : true;
        return {
          ok: Boolean(current) && !placeholder &&
            current.contentVerified === true,
          state: !current ? "none_effective"
            : placeholder ? "placeholder" : "effective",
          version: current?.version ?? null,
          placeholder,
          consentKind: consentKindFor(placeholder),
          contentRef: current?.contentRef ?? null,
          contentHash: current?.contentHash ?? null,
          reason: placeholder
            ? "effective terms is a placeholder: no approved legal text " +
              "is published, acceptance records are placeholder-consent"
            : null,
        };
      },
      persistence: persistent
        ? { mode: "injected", ok: true }
        : pg
          ? {
              // Honest partial: every module writes through, but
              // no live-DB proof has been declared by the operator.
              mode: "postgres-partial",
              durable: pg.durable,
              snapshotHydrated: pg.snapshotHydrated,
              writeThrough: pg.writeThrough,
              callerInjected: pg.callerInjected,
              inMemory: pg.inMemory,
              reason: "all snapshot/tenant modules write through, " +
                "but readiness stays partial until the operator " +
                "declares persistent:true after live-DB proof",
              ok: false,
            }
          : { mode: "in-memory", ok: false },
    },
    corsOrigins,
    session,
    rateLimit: effectiveRateLimit,
    ...(bodyLimitBytes !== undefined ? { bodyLimitBytes } : {}),
    logger,
  });

  const syncMembership = async (tenantId, accountId, tenantRole, actorId, reason) =>
    rbac.syncTenantMembership({
      tenantId,
      userId: accountId,
      roleCode: tenantRole === null ? null : TENANT_ROLE_TO_RBAC[tenantRole],
      actorId,
      reason,
      // The tenant module already enforced its LAST_OWNER rule before
      // this mirror runs; force only skips RBAC's duplicate guard.
      force: true,
    });

  // ---- declared per-route rate limits (identity policy) ----
  const declaredLimitConfig = normalizeRateLimitConfig(effectiveRateLimit);
  const declaredLimiter = new RateLimiter({
    now: declaredLimitConfig.now ?? (now ? () => now().getTime() : Date.now),
    maxKeys: declaredLimitConfig.maxKeys,
    // Wave 21: identity declared buckets share the same store as the
    // server buckets when one is injected; failure fails closed.
    store: declaredLimitConfig.store,
  });
  const enforceDeclaredRateLimit = async (route, ctx) => {
    if (!declaredLimitConfig.enabled || !route.rateLimit?.buckets) return;
    for (const bucket of route.rateLimit.buckets) {
      let value = null;
      if (bucket.key === "ip") value = ctx.ip ?? "unknown";
      else if (bucket.key === "email" && typeof ctx.body?.email === "string") {
        value = ctx.body.email.trim().toLowerCase();
      } else if (bucket.key === "account") value = ctx.accountId ?? null;
      else if (bucket.key === "token" && typeof ctx.body?.token === "string" && ctx.body.token) {
        value = createHash("sha256").update(ctx.body.token).digest("hex");
      }
      if (!value) continue;
      let result;
      try {
        result = await declaredLimiter.checkAsync(
          `${route.method} ${route.path}:${bucket.key}:${value}`,
          { max: bucket.limit, windowMs: bucket.windowMs },
        );
      } catch {
        throw new HttpError(503, "RATE_LIMIT_UNAVAILABLE",
          "rate limiting is temporarily unavailable; try again later",
          "হার-সীমা যাচাই সাময়িকভাবে অনুপলব্ধ; কিছুক্ষণ পরে আবার চেষ্টা করুন");
      }
      if (!result.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        const err = new HttpError(429, "RATE_LIMITED",
          "too many requests; try again later",
          "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
          { retryAfterSeconds });
        err.headers = { "retry-after": String(retryAfterSeconds) };
        throw err;
      }
    }
  };

  // ---- identity routes (+ binding cleanup on session-ending flows) ----
  const identityAfter = {
    "POST /api/v1/auth/logout": (ctx) =>
      clearContexts((sessionId) => sessionId === ctx.sessionId),
    "DELETE /api/v1/auth/sessions/:id": (ctx) =>
      clearContexts((sessionId) => sessionId === ctx.params.id),
    "POST /api/v1/identity/closure": (ctx) =>
      clearContexts((_s, b) => b.accountId === ctx.accountId),
    "POST /api/v1/auth/recovery/consume": (_ctx, result) =>
      clearContexts((_s, b) => b.accountId === result.body?.accountId),
  };
  // Session-fixation defence (login design 2.6): a session cookie
  // presented WITH a login request is revoked once that login
  // succeeds, whoever it belonged to — a planted session must not
  // stay alive next to the fresh one. A presented token that is
  // already dead (revoked/expired) or belongs to a closed account
  // (authenticate always refuses it) has nothing alive to revoke.
  // Any other failure — including the revoke itself — propagates:
  // the login is then NOT reported as success and no new cookie is
  // issued, rather than claiming a fixation-safe login that was not.
  const revokePresentedSession = async (presentedToken) => {
    let verified;
    try {
      verified = await identity.authenticate(presentedToken);
    } catch (err) {
      if (err?.code === "SESSION_REVOKED" || err?.code === "ACCOUNT_CLOSED") return;
      throw err;
    }
    await identity.revokeSession(verified.accountId, verified.sessionId);
    clearContexts((sessionId) => sessionId === verified.sessionId);
  };
  app.registry.registerModule({
    name: "identity",
    routes: identityRoutes(identity).map((route) => {
      const key = `${route.method} ${route.path}`;
      const after = identityAfter[key];
      const isLogin = key === "POST /api/v1/auth/login";
      return {
        ...route,
        handler: async (ctx) => {
          await enforceDeclaredRateLimit(route, ctx);
          // Read the presented cookie here, in the server layer:
          // public-route ctx.sessionToken is deliberately null so
          // handlers never act on an unverified cookie.
          const presented = isLogin
            ? sessionTokenFromHeaders(ctx.headers, app.sessionConfig)
            : null;
          // Platform grants come from RBAC, never from the request
          // (identity kill-switch routes re-check them, Wave 23).
          const result = await route.handler({
            ...ctx,
            platformPermissions: ctx.accountId
              ? rbac.effectivePermissions(ctx.accountId, { scope: "platform" })
              : [],
          });
          if (presented && result?.setSessionToken &&
              presented !== result.setSessionToken) {
            await revokePresentedSession(presented);
          }
          if (after) after(ctx, result);
          return result;
        },
      };
    }),
  });

  // ---- tenant routes (+ dotted gates, RBAC mirror, context binding) ----
  app.registry.registerModule({
    name: "tenant",
    routes: tenantRoutes(tenant).map((route) => {
      const key = `${route.method} ${route.path}`;
      return {
        ...route,
        permission: TENANT_ROUTE_PERMISSIONS[key] ?? route.permission,
        handler: async (ctx) => {
          if (key === "POST /api/v1/tenants/:id/members") {
            // Only probe account existence for an actor the tenant
            // service would let manage members; everyone else gets
            // the service's own denial, no existence oracle.
            const actorRole = await tenant.membershipRole(ctx.params.id, ctx.accountId);
            if (actorRole === "owner" || actorRole === "admin") {
              const target = typeof ctx.body.accountId === "string" ? ctx.body.accountId : "";
              if (!(await identity.hasAccount(target))) {
                throw new HttpError(404, "ACCOUNT_NOT_FOUND",
                  "no account with that id", "এই আইডির কোনো অ্যাকাউন্ট নেই");
              }
            }
          }
          // Platform grants come from RBAC, never from the request:
          // overwrite whatever ctx carried so the tenant service's
          // SEC-11 re-check (activate/suspend) cannot be spoofed.
          const result = await route.handler({
            ...ctx,
            platformPermissions: ctx.accountId
              ? rbac.effectivePermissions(ctx.accountId, { scope: "platform" })
              : [],
          });
          // Mirror/bind only after the tenant module committed. If the
          // RBAC audit hook throws here the error surfaces honestly;
          // the host re-syncs via services.rbac.syncTenantMembership.
          if (key === "POST /api/v1/tenants") {
            await syncMembership(result.body.id, ctx.accountId, "owner", ctx.accountId,
              "tenant created: creator is owner");
            bindContext(ctx.sessionId, ctx.accountId, result.body.id);
          } else if (key === "POST /api/v1/tenants/context") {
            bindContext(ctx.sessionId, ctx.accountId, result.body.tenantId);
          } else if (key === "POST /api/v1/tenants/invites/:inviteId/accept") {
            // Invite creation (POST .../members, 202 pending) mirrors
            // NOTHING: no membership, no RBAC grant until the invited
            // account accepts for itself (SEC-11).
            await syncMembership(result.body.tenantId, result.body.accountId, result.body.role,
              ctx.accountId, "tenant invite accepted");
          } else if (key === "PATCH /api/v1/tenants/:id/members/:accountId/role") {
            await syncMembership(ctx.params.id, result.body.accountId, result.body.role,
              ctx.accountId, "tenant member role changed");
          } else if (key === "DELETE /api/v1/tenants/:id/members/:accountId") {
            await syncMembership(ctx.params.id, ctx.params.accountId, null,
              ctx.accountId, "tenant member removed");
            clearContexts((_s, b) =>
              b.accountId === ctx.params.accountId && b.tenantId === ctx.params.id);
          } else if (key === "POST /api/v1/tenants/:id/suspension" && ctx.body.suspended !== false) {
            clearContexts((_s, b) => b.tenantId === ctx.params.id);
          }
          return result;
        },
      };
    }),
  });

  // ---- rbac routes (explicit table over the module handler) ----
  const rbacHandle = createRbacRoutes(rbac);
  const rbacRoute = (method, path, permission, rbacPath, adapt = null) => ({
    method,
    path,
    permission,
    handler: async (ctx) => {
      const body = { ...(ctx.body ?? {}) };
      const query = { ...(ctx.query ?? {}) };
      if (adapt) await adapt(ctx, body, query);
      const result = await rbacHandle({
        method: ctx.method,
        path: rbacPath(ctx),
        actorId: ctx.accountId ?? null,
        body,
        query,
      });
      if (result.status >= 400) {
        // Translate the module's {error: code, message} into the
        // server envelope instead of nesting it under data.
        const code = typeof result.body?.error === "string" ? result.body.error : "INTERNAL";
        throw new HttpError(
          result.status,
          code,
          String(result.body?.message ?? code),
          RBAC_ERROR_BN[code] ?? "অনুরোধটি সম্পন্ন করা যায়নি",
          result.body?.details ?? undefined,
        );
      }
      return result;
    },
  });
  const defaultTenantQuery = (ctx, _body, query) => {
    if (query.tenantId === undefined && ctx.tenantId && query.scope !== "platform") {
      query.tenantId = ctx.tenantId;
    }
  };
  const viaMembership = (roleCode) => new HttpError(409, "TENANT_ROLE_VIA_MEMBERSHIP",
    `tenant system role ${roleCode} is managed through tenant membership, not RBAC assignment`,
    "প্রতিষ্ঠানের সিস্টেম ভূমিকা সদস্যপদ দিয়েই বদলাতে হবে",
    { roleCode, use: "POST /api/v1/tenants/:id/members" });

  app.registry.registerModule({
    name: "rbac",
    routes: [
      rbacRoute("GET", "/api/v1/rbac/matrix", "authenticated", () => "/rbac/matrix"),
      rbacRoute("GET", "/api/v1/rbac/me/effective", "authenticated",
        () => "/rbac/me/effective", defaultTenantQuery),
      rbacRoute("POST", "/api/v1/rbac/check", "authenticated", () => "/rbac/check",
        (ctx, body) => { if (body.tenantId === undefined && ctx.tenantId) body.tenantId = ctx.tenantId; }),
      rbacRoute("GET", "/api/v1/rbac/assignments", "authenticated",
        () => "/rbac/assignments", defaultTenantQuery),
      rbacRoute("POST", "/api/v1/rbac/assignments", "authenticated", () => "/rbac/assignments",
        async (ctx, body) => {
          const role = ROLE_BY_CODE.get(body.roleCode);
          if (role?.scope === "tenant") throw viaMembership(body.roleCode);
          if (body.tenantId === undefined && ctx.tenantId &&
              typeof body.roleCode === "string" && !body.roleCode.startsWith("platform_")) {
            body.tenantId = ctx.tenantId;
          }
          // Custom-role grants only to members of that tenant, and
          // only probed once the actor actually holds assign power
          // (otherwise the module handler's denial answers first).
          if (body.tenantId && typeof body.userId === "string" &&
              rbac.can(ctx.accountId, "tenant.rbac.assign", { tenantId: body.tenantId })) {
            if ((await tenant.membershipRole(body.tenantId, body.userId)) === null) {
              throw new HttpError(422, "TARGET_NOT_TENANT_MEMBER",
                "role assignments require the target to be a member of the tenant",
                "ভূমিকা দিতে হলে আগে তাকে প্রতিষ্ঠানের সদস্য করতে হবে",
                { tenantId: body.tenantId });
            }
          }
        }),
      rbacRoute("DELETE", "/api/v1/rbac/assignments/:id", "authenticated",
        (ctx) => `/rbac/assignments/${ctx.params.id}`,
        (ctx) => {
          const assignment = rbac.listAssignments({}).find((a) => a.id === ctx.params.id);
          if (assignment?.scope === "tenant" &&
              ROLE_BY_CODE.get(assignment.roleCode)?.scope === "tenant") {
            throw viaMembership(assignment.roleCode);
          }
        }),
      rbacRoute("GET", "/api/v1/rbac/custom-roles", "tenant.rbac.read",
        () => "/rbac/custom-roles", defaultTenantQuery),
      rbacRoute("POST", "/api/v1/rbac/custom-roles", "tenant.rbac.custom.create",
        () => "/rbac/custom-roles",
        (ctx, body) => { if (body.tenantId === undefined && ctx.tenantId) body.tenantId = ctx.tenantId; }),
      rbacRoute("PATCH", "/api/v1/rbac/custom-roles/:code", "tenant.rbac.custom.update",
        (ctx) => `/rbac/custom-roles/${ctx.params.code}`, defaultTenantQuery),
      rbacRoute("DELETE", "/api/v1/rbac/custom-roles/:code", "tenant.rbac.custom.delete",
        (ctx) => `/rbac/custom-roles/${ctx.params.code}`, defaultTenantQuery),
    ],
  });

  // ---- learning + courses + books (Wave 11 Dev5) ----
  const content = registerContentModules(app, {
    tenant, rbac, now, learningDeps, coursesDeps, booksDeps,
  });
  const money = registerMoneyModules(app, {
    rbac, now, walletDeps, billingDeps, paymentsDeps,
  });
  const comms = registerCommsModules(app, {
    tenant, rbac, now, communityDeps, chatDeps, supportDeps, notificationsDeps,
  });
  // Wave 27: from here on, tenant invites notify in-app (see
  // notifyTenantInvite above). In PG mode this is the hydrated
  // write-through service, so the notification persists too.
  inviteNotifier.notifications = comms.notifications;
  // Wave 19: notifications email channel from the same provider,
  // unless the caller already supplied one (deps or injected
  // service). Deliveries that landed in no_provider before a
  // provider existed are requeued — they were honestly not sent,
  // now they really can be.
  let mailRequeuedNoProvider = 0;
  if (serverMail?.configured && !comms.notifications.providers?.email) {
    comms.notifications.setProvider("email", serverMail.providers.email);
    mailRequeuedNoProvider = await
      comms.notifications.requeueNoProvider({ channel: "email" });
  }
  const platform = registerPlatformModules(app, {
    identity, rbac, now, siteBuilderDeps, miniappsDeps, developerDeps,
    searchDeps, reputationDeps,
  });
  const education = registerEducationModules(app, {
    tenant, rbac, now,
    institutionDeps, examDeps, attendanceDeps, feesDeps, admissionDeps,
  });
  const marketplace = registerMarketplaceModules(app, {
    rbac, now,
    shopDeps, freelanceDeps, creatorDeps, portfolioDeps, jobsDeps, bookingDeps,
  });
  const aiEarning = registerAiEarningModules(app, {
    identity, rbac, now, aiDeps, earningDeps,
  });
  const infra = registerInfraModules(app, {
    tenant, rbac, now,
    rootDomain: tenantDeps.config?.rootDomain ?? null,
    filesDeps, auditDeps, domainsDeps, languageDeps,
  });
  const growth = registerGrowthModules(app, {
    identity, rbac, now, ssoDeps, adsDeps, automationDeps, analyticsDeps,
  });

  // Wave 19 queue worker: drains identity resend/recovery jobs and
  // the notifications queue (no-op without a configured provider or
  // with workerIntervalMs: 0; tests drive app.mail.drainOnce()).
  serverMail?.startWorker({
    identity, notifications: comms.notifications, logger,
  });

  const closeHttp = app.close.bind(app);
  return Object.assign(app, {
    services: {
      identity, tenant, rbac, ...content, ...money, ...comms, ...platform,
      ...education, ...marketplace, ...aiEarning, ...infra, ...growth,
    },
    persistence: persistent ? "injected" : pg ? "postgres-partial" : "in-memory",
    // Wave 17 database state (null in in-memory mode): redacted
    // describe + exact durable/snapshot/in-memory module lists.
    database: pg ? {
      describe: pg.describe,
      durable: pg.durable,
      snapshotHydrated: pg.snapshotHydrated,
      writeThrough: pg.writeThrough,
      callerInjected: pg.callerInjected,
      inMemory: pg.inMemory,
      // Wave 22: true when buckets count in the shared store
      // (auto-wired PostgreSQL or caller-injected), false only
      // when rate limiting is disabled in database mode.
      rateLimitShared: app.limiter.shared,
      // Wave 23 boot state: counted platform apply (null when not
      // opted in) + runtime-role flags; no URLs/secrets.
      platformMigration: pg.platformMigration,
      boot: pg.boot,
      withAppTenant: pg.withAppTenant,
    } : null,
    loginAudit,
    // Wave 19 mail state (null when no mail option was given):
    // redacted describe/readiness, verify probe, manual drain.
    mail: serverMail ? {
      configured: serverMail.configured,
      provider: serverMail.provider,
      requeuedNoProvider: mailRequeuedNoProvider,
      describe: () => serverMail.describe(),
      readiness: () => serverMail.readiness(),
      verify: () => serverMail.verify(),
      drainOnce: () => serverMail.drainOnce(),
      workerRunning: () => serverMail.workerRunning(),
    } : null,
    tenantContextCount: () => sessionContexts.size,
    // Closing the app closes the pool too — a leaked pool would
    // keep the process (and DB connections) alive after SIGTERM.
    close: async () => {
      serverMail?.stopWorker();
      await closeHttp();
      if (pg) await pg.close();
    },
  });
}

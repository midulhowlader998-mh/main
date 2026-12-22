/**
 * Steps 641-665 — prompt safety / AI assistant /
 * automation market / SSO provider / hosting structure
 * shared wiring (coordinator merge; all five teams
 * finished with no collision in their own files, module
 * tests 27+27+27+38+38 = 157/157 counted by the
 * coordinator).
 *
 * Spec paths translate to /api/v1: prompt safety 11,
 * AI assistant 18, automation market 25, SSO provider
 * 19, hosting structure 20 — 93 operations, each
 * exactly once; catalog stays 49 (developer and
 * identity already discovered, no phantom module name),
 * router 2443 -> 2536. Exact and parameter-pattern
 * collisions against the live surface were counted and
 * are zero, and internal collisions are zero too, so
 * no family needed a prefix. The SSO spec paths
 * /oauth/... and /.well-known/openid-configuration
 * translate under /api/v1 like every other spec path
 * (the module still receives its own spec path in
 * dispatch). Internal literal segments (safety check/
 * events/appeals/policy/screen, ai-assistant
 * assistants/sessions/actions/screen, automation-market
 * categories/developers/private/my-*, sso clients/
 * consents/screen, hosting-structure plans/deployments/
 * domains/screen) mount before :id/:slug/:hostname
 * segments so a literal is never captured as an id or
 * slug. No DELETE route exists in this cycle — every
 * removal is a state change (disable, close, uninstall,
 * revoke, unbind, suspend); nothing is hard-deleted.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is a safety
 * reviewer, market manager, security operator,
 * hosting reviewer or super admin by claim — prompt
 * policy writes and appeal decisions, assistant and
 * automation and SSO and hosting audit/stats,
 * automation sync/withdraw/hide/report resolution all
 * refuse tenant users, so nothing self-approves a
 * policy, a listing or its own appeal.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * privileged members (owner/admin/staff/teacher) act
 * as developer on all five surfaces; every other
 * member acts as member — a real consumer role on the
 * assistant, automation market and SSO consent
 * surfaces, and no role at all on prompt safety and
 * hosting structure, where they are refused. Age band
 * and age class come from the child-safety store per
 * request: the prompt-safety and assistant subjects
 * and the SSO actor receive adult/minor/unknown, the
 * automation market receives child/teen/adult/unknown
 * — unknown age is never proven adult, so contact
 * info in a checked prompt stays blocked, adult-only
 * assistants stay closed and memory stays suppressed,
 * the market shows everyone-rated templates only, and
 * SSO client registration and email/phone/
 * offline_access scopes stay closed to an unproven-age
 * account. The raw SSO token/client credential reaches
 * a module only through the Authorization header and
 * the client IP only from the host-resolved ctx.ip;
 * body/query role/tenant/actor/money/adult/ops claims
 * never reach a module as authority (each route
 * factory overwrites tenant/actor from the host
 * context, and the modules reject claim fields in the
 * body).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): prompt-safety classifier (rules only,
 * classifierMode "rules_only" declared on every check;
 * a bound classifier could only escalate, never
 * relax); AI assistant provider (ask answers honest
 * 503 PROVIDER_UNBOUND, no canned answer, no usage
 * ledger entry) and tool executor (an approved
 * consequential action stays
 * approved_pending_execution, never executed);
 * automation entitlement/install/runtime/verifier
 * (paid entitlement pending, never owned; install and
 * run answer honest 503 INSTALL_UNBOUND /
 * RUNTIME_UNBOUND with no install or run record;
 * ratings unavailable with null numbers); SSO token
 * signer and profile resolver (idToken is honestly
 * null, access/refresh tokens are opaque and hashed,
 * discovery declares no signing algorithm, and
 * userinfo carries sub only — no invented name or
 * email); hosting domain-verification and SSL ports
 * (a bound domain stays pending_verification with
 * honest 503 DOMAIN_PORT_UNBOUND, SSL stays pending
 * with honest 503 SSL_PORT_UNBOUND, and every plan,
 * deployment and domain reports live:false — ready is
 * structure-complete, never live). Every JSON answer
 * from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  PromptSafetyService, createPromptSafetyRoutes,
  PROMPT_SAFETY_ROUTES,
} from "../modules/developer/prompt-safety/index.js";
import {
  AiAssistantService, createAiAssistantRoutes,
  AI_ASSISTANT_ROUTES,
} from "../modules/developer/ai-assistant/index.js";
import {
  AutomationMarketService, createAutomationMarketRoutes,
  AUTOMATION_MARKET_ROUTES,
} from "../modules/developer/automation-market/index.js";
import {
  SsoProviderService, createSsoProviderRoutes, SSO_ROUTES,
} from "../modules/identity/sso-provider/index.js";
import {
  HostingStructureService, createHostingStructureRoutes,
  HOSTING_STRUCTURE_ROUTES,
} from "../modules/developer/hosting-structure/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { PROMPT_SAFETY_ROUTES, AI_ASSISTANT_ROUTES,
  AUTOMATION_MARKET_ROUTES, SSO_ROUTES,
  HOSTING_STRUCTURE_ROUTES };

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

export const PROMPT_SAFETY_ROUTE_PERMISSIONS =
  permissionsFor(PROMPT_SAFETY_ROUTES);
export const AI_ASSISTANT_ROUTE_PERMISSIONS =
  permissionsFor(AI_ASSISTANT_ROUTES);
export const AUTOMATION_MARKET_ROUTE_PERMISSIONS =
  permissionsFor(AUTOMATION_MARKET_ROUTES);
export const SSO_PROVIDER_ROUTE_PERMISSIONS =
  permissionsFor(SSO_ROUTES);
export const HOSTING_STRUCTURE_ROUTE_PERMISSIONS =
  permissionsFor(HOSTING_STRUCTURE_ROUTES);

function buildWiring({ deps, createService, createRoutes,
  specs, permissions, portsBound, marketAgeBand = false }) {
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
    // Raw token/credential only via Authorization,
    // idempotency only via its header, client IP only
    // host-resolved; no other header reaches a module.
    const authorization = ctx.headers?.authorization ??
      ctx.headers?.Authorization;
    const idempotencyKey = ctx.headers?.["idempotency-key"] ??
      ctx.headers?.["Idempotency-Key"];
    const ageBand = ["adult", "minor", "unknown"]
      .includes(actor.ageBand) ? actor.ageBand : "unknown";
    const ageClass = ["child", "teen", "adult", "unknown"]
      .includes(actor.ageClass) ? actor.ageClass : "unknown";
    const res = await handle({ method, path,
      body: { ...(ctx.body ?? {}) }, query: cleanQuery,
      headers: {
        ...(typeof authorization === "string"
          ? { authorization } : {}),
        ...(typeof idempotencyKey === "string"
          ? { "idempotency-key": idempotencyKey } : {}),
      },
      ip: typeof ctx.ip === "string" && ctx.ip ? ctx.ip : null,
      // Prompt/assistant subject: the session account
      // itself, age band from the child-safety store;
      // unknown is restricted, never proven adult.
      subject: { subjectId: ctx.accountId, ageBand },
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role: actor.role ?? "member",
        // Staff grant is never bound here: safety/
        // market/security/reviewer/super-admin power
        // cannot be claimed by a tenant user.
        staffGrant: false,
        audience: actor.audience === "adult" ? "adult" : "unknown",
        // The automation market reads child/teen/adult/
        // unknown as its age band; the other modules
        // read adult/minor/unknown.
        ageBand: marketAgeBand ? ageClass : ageBand,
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
  // Static segments before :id/:slug/:hostname
  // segments, segment by segment, stable within each
  // class, so automation-market/categories (and
  // private/my-*) is never captured as a slug.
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

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createPromptSafetyWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new PromptSafetyService(opts);
    },
    createRoutes: createPromptSafetyRoutes,
    specs: PROMPT_SAFETY_ROUTES,
    permissions: PROMPT_SAFETY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      classifier: Boolean(
        (deps.classifier ?? deps.service?.classifier)
        && typeof (deps.classifier ?? deps.service?.classifier)
          ?.classify === "function"),
      // Safety-reviewer/super-admin grant absent =
      // denied; the guard runs rules-only and declares
      // it, policy writes and appeal decisions refuse
      // developers.
      safetyReviewer: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createAiAssistantWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new AiAssistantService(opts);
    },
    createRoutes: createAiAssistantRoutes,
    specs: AI_ASSISTANT_ROUTES,
    permissions: AI_ASSISTANT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      provider: Boolean(
        (deps.provider ?? deps.service?.provider)
        && typeof (deps.provider ?? deps.service?.provider)
          ?.respond === "function"),
      toolExecutor: Boolean(
        (deps.toolExecutor ?? deps.service?.toolExecutor)
        && typeof (deps.toolExecutor
          ?? deps.service?.toolExecutor)?.execute === "function"),
      // Safety-reviewer/super-admin grant absent =
      // denied; no canned answer without a provider,
      // no execution without an executor.
      safetyReviewer: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createAutomationMarketWiring(deps = {}) {
  return buildWiring({ deps, marketAgeBand: true,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new AutomationMarketService(opts);
    },
    createRoutes: createAutomationMarketRoutes,
    specs: AUTOMATION_MARKET_ROUTES,
    permissions: AUTOMATION_MARKET_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      entitlementChecker:
        typeof (deps.entitlementChecker
          ?? deps.service?.entitlementChecker) === "function",
      installPort:
        typeof (deps.installPort
          ?? deps.service?.installPort) === "function",
      runtimePort:
        typeof (deps.runtimePort
          ?? deps.service?.runtimePort) === "function",
      installVerifier:
        typeof (deps.installVerifier
          ?? deps.service?.installVerifier) === "function",
      // Market-manager/super-admin grant absent =
      // denied; sync/withdraw/report work refuses
      // tenant users, paid entitlement stays pending,
      // install/run stay honestly unbound.
      marketManager: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createSsoProviderWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new SsoProviderService(opts);
    },
    createRoutes: createSsoProviderRoutes,
    specs: SSO_ROUTES,
    permissions: SSO_PROVIDER_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      tokenSigner:
        typeof (deps.tokenSigner
          ?? deps.service?.tokenSigner) === "function",
      profileResolver:
        typeof (deps.profileResolver
          ?? deps.service?.profileResolver) === "function",
      // Security-operator/super-admin grant absent =
      // denied; idToken stays honestly null, tokens
      // stay opaque, userinfo carries sub only.
      securityOperator: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createHostingStructureWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new HostingStructureService(opts);
    },
    createRoutes: createHostingStructureRoutes,
    specs: HOSTING_STRUCTURE_ROUTES,
    permissions: HOSTING_STRUCTURE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      domainVerificationPort: bound(deps,
        "domainVerificationPort"),
      sslPort: bound(deps, "sslPort"),
      // Reviewer/super-admin grant absent = denied;
      // domains stay pending_verification, SSL stays
      // pending, and live stays false everywhere.
      reviewer: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

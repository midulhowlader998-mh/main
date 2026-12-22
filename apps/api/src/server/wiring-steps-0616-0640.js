/**
 * Steps 616-640 — api key / webhook delivery / AI
 * gateway / model routing / cost ceiling shared
 * wiring (coordinator merge; all five teams finished
 * with no collision in their own files, module tests
 * 35+29+23+37+34 = 158/158 counted by the
 * coordinator).
 *
 * Spec paths translate to /api/v1: api key 12, webhook
 * delivery 12, AI gateway 10, model routing 22, cost
 * ceiling 13 — 69 operations, each exactly once;
 * catalog stays 49 (developer already discovered),
 * router 2374 -> 2443. Three exact collisions with
 * the live surface were counted: the older developer
 * api-keys surface already owns POST/GET
 * /developer/api-keys and DELETE
 * /developer/api-keys/:id, so the newer api-key
 * tenant family (10 operations) mounts under
 * /api/v1/developer/api-key/api-keys/... and the
 * older surface keeps its canonical paths; the
 * module still receives its own spec path in
 * dispatch, and its admin audit/stats family keeps
 * the canonical /admin/developer/api-keys paths (no
 * collision counted there). Parameter-pattern overlap
 * against the live surface is otherwise zero, and
 * internal literal segments (api-keys usage/screen/
 * authenticate, webhooks events/screen, ai complete/
 * embed/usage/screen, model-routing simulate/route/
 * decisions/screen, cost-ceiling caps/alerts/ledger/
 * reservations/summary) mount before :id segments so
 * a literal is never captured as an id. One DELETE
 * route exists in this cycle — api-key revoke, a
 * state change; no key, endpoint, delivery, request,
 * model, rule, override, decision, cap, reservation
 * or ledger entry is hard-deleted.
 *
 * Gates (existing catalog codes only, no new RBAC
 * code; gate necessary not sufficient, each module
 * re-checks its own table per request): all five
 * tenant surfaces use tenant.resource.read. Staff
 * grant absent = denied: no tenant user is a
 * security operator, safety reviewer, cost manager,
 * system actor or super admin by claim — api-key and
 * webhook and AI and routing and cost audit/stats,
 * webhook event emission (system/super-admin only),
 * routing model/rule writes (super-admin only) and
 * cost cap proposal/approval (cost-manager/super-
 * admin only, four-eyes) all refuse tenant users, so
 * nothing self-approves a live key, a model, a rule
 * or a spending cap.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js):
 * privileged members (owner/admin/staff/teacher) act
 * as developer on api key, webhook delivery, AI
 * gateway and cost ceiling; on model routing the
 * tenant owner/admin act as tenant_admin (narrowing
 * overrides only), staff/teacher as developer, and
 * every other member as member (read/simulate/route
 * under the age restriction). Other members carry no
 * developer-module role on the api-key/webhook/AI/
 * cost surfaces and are refused there. Age band and
 * age class come from the child-safety store per
 * request: the AI gateway subject receives
 * adult/minor/unknown and model routing receives
 * child/teen/adult/unknown — minor and unknown are
 * both restricted, unknown age is never proven
 * adult, so adult-only AI tasks and non-child-safe
 * models stay closed to an unproven-age member. The
 * raw api/AI key reaches a module only through the
 * Authorization header and the client IP only from
 * the host-resolved ctx.ip; body/query role/tenant/
 * actor/money/adult/ops claims never reach a module
 * as authority (each route factory overwrites tenant/
 * actor from the host context, and the modules reject
 * claim fields in the body).
 *
 * Ports: none of the five modules exposes an audit
 * sink port (each keeps an internal append-only
 * audit), so auditChain is false everywhere, honestly
 * declared.
 *
 * Honestly unbound by default (blocked, never fake
 * success): api-key liveActivationChecker (test keys
 * work end to end; a live key answers honest 503
 * PORT_UNBOUND and no live key is minted); webhook
 * transport/dnsResolver/secretSealer (a test event
 * stays pending, sent:false, never delivered, attempt
 * count untouched; the signing secret is shown once
 * and only its hash is listed); AI provider and model
 * catalog (with a host-configured model the call
 * answers honest 503 PROVIDER_UNBOUND, no canned
 * answer, no usage ledger entry; without one the
 * model is honestly unknown); routing providerHealth
 * (health is "unknown", never fake healthy, and with
 * no super-admin grant no model or rule exists to
 * route to, so simulate/route answer honest NO_ROUTE);
 * cost providerUsagePort (no cap can be proposed
 * without a cost-manager grant, reservation fails
 * closed CAP_NOT_CONFIGURED, and settlement without a
 * provider echo would answer honest 503
 * PROVIDER_UNBOUND with the ledger empty — no fake
 * spend, billing or paid state). Every JSON answer
 * from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  ApiKeyService, createApiKeyRoutes, API_KEY_ROUTES,
} from "../modules/developer/api-key/index.js";
import {
  WebhookDeliveryService, createWebhookRoutes,
  WEBHOOK_ROUTES,
} from "../modules/developer/webhook-delivery/index.js";
import {
  AiGatewayService, createAiGatewayRoutes,
  AI_GATEWAY_ROUTES,
} from "../modules/developer/ai-gateway/index.js";
import {
  ModelRoutingService, createModelRoutingRoutes,
  MODEL_ROUTING_ROUTES,
} from "../modules/developer/model-routing/index.js";
import {
  CostCeilingService, createCostCeilingRoutes,
  COST_CEILING_ROUTES,
} from "../modules/developer/cost-ceiling/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export { API_KEY_ROUTES, WEBHOOK_ROUTES,
  AI_GATEWAY_ROUTES, MODEL_ROUTING_ROUTES,
  COST_CEILING_ROUTES };

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  let livePath;
  if (specPath.startsWith("/api/developer/api-keys")) {
    // Api-key tenant family: prefixed so its create/
    // list/delete never shadow the older developer
    // api-keys surface, which keeps its canonical
    // paths; the whole family moves together so
    // collection, item and action paths stay coherent.
    livePath = specPath.replace(/^\/api\/developer\/api-keys/,
      "/api/v1/developer/api-key/api-keys");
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

export const API_KEY_ROUTE_PERMISSIONS =
  permissionsFor(API_KEY_ROUTES);
export const WEBHOOK_DELIVERY_ROUTE_PERMISSIONS =
  permissionsFor(WEBHOOK_ROUTES);
export const AI_GATEWAY_ROUTE_PERMISSIONS =
  permissionsFor(AI_GATEWAY_ROUTES);
export const MODEL_ROUTING_ROUTE_PERMISSIONS =
  permissionsFor(MODEL_ROUTING_ROUTES);
export const COST_CEILING_ROUTE_PERMISSIONS =
  permissionsFor(COST_CEILING_ROUTES);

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
      isCostManager: _icm, staffGrant: _sg,
      developerSlug: _ds, ...query } = ctx.query ?? {};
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
    // Raw key only via Authorization, idempotency only
    // via its header, client IP only host-resolved;
    // no other header reaches a module.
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
      // AI subject: the session account itself, age
      // band from the child-safety store; unknown is
      // restricted, never proven adult.
      subject: { subjectId: ctx.accountId, ageBand },
      actor: { tenantId: actor.tenantId,
        accountId: ctx.accountId, actorId: ctx.accountId,
        role: actor.role ?? "member",
        // Staff grant is never bound here: security/
        // safety/cost/system/super-admin power cannot
        // be claimed by a tenant user.
        staffGrant: false,
        audience: actor.audience === "adult" ? "adult" : "unknown",
        ageBand, ageClass,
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
  // Static segments before :id/:ref segments, segment
  // by segment, stable within each class, so
  // api-keys/usage, api-keys/screen, webhooks/screen,
  // ai/usage and cost-ceiling/summary are never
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

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createApiKeyWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new ApiKeyService(opts);
    },
    createRoutes: createApiKeyRoutes,
    specs: API_KEY_ROUTES,
    permissions: API_KEY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      liveActivationChecker:
        bound(deps, "liveActivationChecker"),
      // Security-operator/super-admin grant absent =
      // denied; test keys work, live keys honest
      // PORT_UNBOUND, audit/stats refuse developers.
      securityOperator: false,
      superAdmin: false,
      staffGrant: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createWebhookDeliveryWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new WebhookDeliveryService(opts);
    },
    createRoutes: createWebhookRoutes,
    specs: WEBHOOK_ROUTES,
    permissions: WEBHOOK_DELIVERY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      transport: bound(deps, "transport"),
      dnsResolver: bound(deps, "dnsResolver"),
      secretSealer: bound(deps, "secretSealer"),
      // System/super-admin grant absent = denied;
      // event emission and audit/stats refuse tenant
      // users and a test event stays pending, never
      // delivered, without a transport.
      system: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createAiGatewayWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new AiGatewayService(opts);
    },
    createRoutes: createAiGatewayRoutes,
    specs: AI_GATEWAY_ROUTES,
    permissions: AI_GATEWAY_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      provider: Boolean(deps.provider ??
        deps.service?.provider),
      modelCatalog: Array.isArray(deps.models)
        ? deps.models.length > 0
        : Boolean(deps.service?.models?.length),
      // Safety-reviewer/super-admin grant absent =
      // denied; no canned answer and no usage ledger
      // entry without a provider echo.
      safetyReviewer: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createModelRoutingWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, now: _n, ...opts } = d;
      return new ModelRoutingService(opts);
    },
    createRoutes: createModelRoutingRoutes,
    specs: MODEL_ROUTING_ROUTES,
    permissions: MODEL_ROUTING_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      providerHealth:
        typeof (deps.providerHealth ??
          deps.service?.providerHealth) === "function",
      // Super-admin grant absent = denied; no model or
      // rule can be registered here, health stays
      // unknown, never fake healthy.
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCostCeilingWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, now: _n, ...opts } = d;
      return new CostCeilingService(opts);
    },
    createRoutes: createCostCeilingRoutes,
    specs: COST_CEILING_ROUTES,
    permissions: COST_CEILING_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      providerUsagePort:
        typeof (deps.providerUsagePort ??
          deps.service?.providerUsagePort) === "function",
      // Cost-manager/super-admin grant absent = denied;
      // no cap self-approves, reservation fails closed
      // without a cap, and no spend is written without
      // a provider echo.
      costManager: false,
      superAdmin: false,
      internalAudit: true,
      auditChain: false,
    }) });
}

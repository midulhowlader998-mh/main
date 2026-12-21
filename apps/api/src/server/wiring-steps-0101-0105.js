/**
 * Steps 101-105 — billing plan shared-wiring follow-up.
 *
 * The billing/plans module passed QA/Security at module level
 * (docs/qa/steps-0101-0105-qa.md,
 * docs/security/steps-0101-0105-security.md; design
 * docs/architecture/steps-0101-0105-billing-plan-design.md).
 * What remained was the shared wiring. This module is that wiring,
 * as a drop-in route table; it does not edit wiring.js /
 * money-wiring.js itself — the coordinator mounts it there (exact
 * instructions below).
 *
 * COORDINATOR INSTRUCTIONS (mandatory, in order):
 *  1. Construct ONE instance and share it everywhere:
 *       const billingPlans101 = createBillingPlanWiring({
 *         // ALL THREE resolvers are host truth, re-read per request;
 *         // omit one and that power simply does not exist here
 *         // (fail-closed, see below) — never fake a return value.
 *         isPlatformAdmin,  // (ctx) -> boolean, RBAC-derived only
 *         membershipRole,   // (tenantId, accountId) ->
 *                           //   "owner"|"admin"|"manager"|"member"|
 *                           //   "viewer"|null, same re-read the
 *                           //   tenant.* routes already do
 *         tenantType,       // (tenantId) -> string|null, from the
 *                           //   tenant record (e.g. "school")
 *         usagePort,        // { getUsage(tenantId) -> { seats,
 *                           //   storageBytes, apiCallsPerMonth } }
 *                           //   real counts, or omit (see 4)
 *         paymentAvailable, // see 3 — default false, keep it so
 *                           //   until a real adapter exists
 *       });
 *     Routes, confirmPaidChange and checkEntitlement MUST use this
 *     same instance/service, or a plan published through one store
 *     stays unknown to another. `billingPlans101.service` is the
 *     underlying BillingPlanService if a host port needs it.
 *  2. Mount `billingPlans101.routes` beside the existing billing
 *     routes (money-wiring.js) and merge
 *     BILLING_PLAN_ROUTE_PERMISSIONS into that wiring's permission
 *     table exactly as exported. `platform.billing.plan.manage` is
 *     a NEW RBAC catalog code: add it to the catalog granted to
 *     platform admins only. Until it exists the gate denies with
 *     unknown_permission — that fail-closed denial is correct, do
 *     not substitute platform.billing.read/refund to "make it work".
 *     There is deliberately NO delete route: plans are deactivated
 *     via PATCH status, never deleted.
 *  3. PAYMENT — `paymentAvailable` defaults to false and the change
 *     route then answers an honest 503 PAYMENT_UNAVAILABLE with no
 *     state change. Flip it to true ONLY when a real licensed
 *     payment adapter is wired, and complete changes ONLY by
 *     calling `billingPlans101.confirmPaidChange({ requestId,
 *     proof })` from that adapter's signature-verified webhook /
 *     server callback (proof: provider, reference, amountMinor,
 *     currency, signatureVerified: true — amount+currency must
 *     match the server snapshot exactly; the module enforces it).
 *     confirmPaidChange is host-only: never expose it as a client
 *     route, never call it on a browser's say-so. A pending_payment
 *     request is never an active subscription.
 *  4. USAGE — pass the real usage port (seat / storage / API-call
 *     counts for the tenant). With NO usage port a limit-reducing
 *     change fails closed with 503 USAGE_UNVERIFIED; limit-raising
 *     or first subscriptions still work. Do not invent usage
 *     numbers to unblock a downgrade.
 *  5. Remaining coordinator work, not claimed here: OpenAPI
 *     entries, PROGRESS-BANGLA.md, migration
 *     billing/plans/migrations/0001 in sequence + live PostgreSQL
 *     proof, persistent store, browser/mobile screens.
 *
 * Routes (module paths /api/... are internal; mounted under v1):
 *  - GET   /api/v1/billing/plans               authenticated
 *  - GET   /api/v1/billing/subscription        tenant.billing.read
 *  - POST  /api/v1/admin/billing/plans         platform.billing.plan.manage
 *  - PATCH /api/v1/admin/billing/plans/:id     platform.billing.plan.manage
 *  - POST  /api/v1/billing/subscription/change tenant.billing.write
 * The dotted gate is necessary, not sufficient: the module
 * re-checks the session actor's role on every call (platform_admin
 * manages plans, tenant_owner alone requests a change, member only
 * reads). The table delegates to the module's own
 * billing/plans/routes.js factory, so plan/subscription semantics
 * stay the module's; this layer only binds the session actor, the
 * permission table and HttpError translation.
 *
 * Actor identity is the verified session only (ctx.accountId +
 * ctx.tenantId) plus the coordinator's resolvers above: role is
 * platform_admin only when deps.isPlatformAdmin(ctx) === true,
 * tenant_owner only when the re-read membership role is "owner",
 * otherwise member (least privilege); tenantType comes only from
 * deps.tenantType(tenantId). Body/query fields naming an actor,
 * tenant, role, amount, limits or usage are never read here (the
 * module ignores them too; price/limits are server snapshot).
 * With deps.membershipRole supplied, a non-member gets 403 before
 * the module is touched (platform admins need no membership).
 * Without the resolvers nobody is admin or owner here — plan
 * management and plan change stay impossible until the host
 * supplies truthful resolvers, by design.
 *
 * Honest limits: default store is the module's in-memory reference
 * store (not persistent, single process). No payment adapter and
 * no usage port are configured by this file. Customers 0,
 * revenue 0, pilot 0.
 */
import { HttpError } from "./errors.js";
import {
  BillingPlanService, createBillingPlanRoutes,
} from "../modules/billing/plans/index.js";

/** Every billing-plan route and its gate; the coordinator mounts
 *  exactly these, so route-table drift is visible in one place. */
export const BILLING_PLAN_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/billing/plans": "authenticated",
  "GET /api/v1/billing/subscription": "tenant.billing.read",
  "POST /api/v1/admin/billing/plans": "platform.billing.plan.manage",
  "PATCH /api/v1/admin/billing/plans/:id": "platform.billing.plan.manage",
  "POST /api/v1/billing/subscription/change": "tenant.billing.write",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  422: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};
const BN_BY_CODE = {
  PAYMENT_UNAVAILABLE:
    "পেমেন্ট এখন উপলব্ধ নয় — প্ল্যান বদল সম্পন্ন হয়নি",
  USAGE_UNVERIFIED:
    "বর্তমান ব্যবহার যাচাই করা যায়নি — সীমা কমানো আটকানো হয়েছে",
  FORBIDDEN: "এই কাজের অনুমতি আপনার নেই",
  UNAUTHENTICATED: "প্রথমে লগইন করতে হবে",
};

/** Translate a billing-plan module error (code + statusCode) into
 *  the server HttpError. Details are allowlisted to `exceeded`
 *  (which limit keys the current usage passes — the caller needs
 *  it to act); nothing else rides out. */
export function billingPlanWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    const status = err.statusCode ?? err.status ?? 400;
    const details = {};
    if (err.details && typeof err.details === "object" &&
        Array.isArray(err.details.exceeded) &&
        err.details.exceeded.every((x) => typeof x === "string"))
      details.exceeded = [...err.details.exceeded];
    return new HttpError(status, err.code,
      String(err.messageEn ?? err.message ?? err.code),
      err.messageBn ?? BN_BY_CODE[err.code] ??
        BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
  }
  return err;
}

/** Defensive strip for response bodies: the module's views are
 *  already clean, but audit/idempotency internals must not ride
 *  out even if a future view grows them. */
const STRIP_KEYS = new Set(["auditLog", "idempotencyKey",
  "confirmedRefs", "writeLog", "previous"]);
export function sanitizeBillingPlanBody(value) {
  if (Array.isArray(value)) return value.map(sanitizeBillingPlanBody);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (STRIP_KEYS.has(k)) continue;
    out[k] = sanitizeBillingPlanBody(v);
  }
  return out;
}

/**
 * Build the steps 101-105 billing-plan wiring.
 * deps: { service?, paymentAvailable?, usagePort?,
 *         isPlatformAdmin?, membershipRole?, tenantType?,
 *         now?, idGen?, maxWritesPerMinute? }
 * paymentAvailable is honoured only as the literal `true`
 * (default false: honest 503, see header step 3); usagePort absent
 * means limit-reducing changes fail closed (header step 4). An
 * injected service wins; paymentAvailable/usagePort deps, when
 * present, are applied to it. A present-but-malformed dep throws
 * TypeError at construction: a half-configured host fails at
 * boot, never silently degrades. Returns { routes, service,
 * paymentAvailable, usageConfigured, confirmPaidChange,
 * checkEntitlement }.
 */
export function createBillingPlanWiring(deps = {}) {
  for (const fn of ["isPlatformAdmin", "membershipRole", "tenantType"])
    if (deps[fn] !== undefined && deps[fn] !== null &&
        typeof deps[fn] !== "function")
      throw new TypeError(
        `createBillingPlanWiring ${fn} must be a function`);
  if (deps.usagePort !== undefined && deps.usagePort !== null &&
      typeof deps.usagePort.getUsage !== "function")
    throw new TypeError(
      "createBillingPlanWiring usagePort must expose getUsage(tenantId)");

  let service = deps.service ?? null;
  if (service) {
    for (const method of ["createPlan", "updatePlan", "listPlans",
      "getSubscription", "requestChange", "confirmPaidChange",
      "checkEntitlement"]) {
      if (typeof service[method] !== "function")
        throw new TypeError(
          `createBillingPlanWiring needs a billing plan service (missing ${method})`);
    }
    if ("paymentAvailable" in deps)
      service.paymentAvailable = deps.paymentAvailable === true;
    if ("usagePort" in deps) service.usagePort = deps.usagePort ?? null;
  } else {
    const { service: _s, isPlatformAdmin, membershipRole, tenantType,
      paymentAvailable, usagePort, ...serviceOptions } = deps;
    service = new BillingPlanService({
      paymentAvailable: paymentAvailable === true,
      usagePort: usagePort ?? null,
      ...serviceOptions,
    });
  }
  const handle = createBillingPlanRoutes(service);

  const requireSession = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
  };

  /**
   * Session actor for the module: identity from the verified
   * session, role/tenantType only from the coordinator's
   * resolvers (header). Least privilege by default: no resolver,
   * no admin/owner. A supplied membershipRole that answers null
   * for a non-admin is a 403 before the module is touched.
   */
  const actorFor = async (ctx) => {
    requireSession(ctx);
    const tenantId = ctx.tenantId ?? null;
    const isAdmin = typeof deps.isPlatformAdmin === "function" &&
      (await deps.isPlatformAdmin(ctx)) === true;
    if (isAdmin)
      return { accountId: ctx.accountId, tenantId,
        role: "platform_admin", tenantType: null };
    let role = "member";
    if (typeof deps.membershipRole === "function") {
      const membership = tenantId
        ? await deps.membershipRole(tenantId, ctx.accountId) : null;
      if (!membership)
        throw new HttpError(403, "PERMISSION_DENIED",
          "this module requires membership of the bound tenant",
          "এই প্রতিষ্ঠানের সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
          { reason: "not_tenant_member" });
      if (membership === "owner") role = "tenant_owner";
    }
    const tenantType = tenantId &&
        typeof deps.tenantType === "function"
      ? (await deps.tenantType(tenantId)) ?? null : null;
    return { accountId: ctx.accountId, tenantId, role,
      tenantType: typeof tenantType === "string" && tenantType
        ? tenantType : null };
  };

  // Delegate to the module route factory with the session actor;
  // its { status, body } / error envelope becomes { status, body }
  // or a thrown HttpError, matching every other server wiring.
  const delegate = async (ctx, method, modulePath, body) => {
    const actor = await actorFor(ctx);
    const res = await handle({ method, path: modulePath, actor,
      body: body ?? {}, query: ctx.query ?? {} });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      const err = new Error(e.message?.en ?? e.code ?? "billing plan error");
      err.code = e.code ?? "INTERNAL";
      err.statusCode = res.status;
      err.messageBn = e.message?.bn;
      err.details = e.details;
      throw billingPlanWiringHttpError(err);
    }
    return { status: res.status,
      body: sanitizeBillingPlanBody(res.body) };
  };

  const route = (method, path, fn) => {
    const permission =
      BILLING_PLAN_ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permission)
      throw new TypeError(
        `wiring-steps-0101-0105: no gate declared for ${method} ${path}`);
    return { method, path, permission, handler: fn };
  };

  const routes = [
    route("GET", "/api/v1/billing/plans",
      (ctx) => delegate(ctx, "GET", "/api/billing/plans")),
    route("GET", "/api/v1/billing/subscription",
      (ctx) => delegate(ctx, "GET", "/api/billing/subscription")),
    route("POST", "/api/v1/admin/billing/plans",
      (ctx) => delegate(ctx, "POST", "/api/admin/billing/plans",
        ctx.body ?? {})),
    route("PATCH", "/api/v1/admin/billing/plans/:id", (ctx) =>
      delegate(ctx, "PATCH",
        `/api/admin/billing/plans/${encodeURIComponent(ctx.params.id)}`,
        ctx.body ?? {})),
    route("POST", "/api/v1/billing/subscription/change",
      // Only planId/currency/interval/idempotencyKey are read by
      // the module; body tenantId/amount/limits/usage are ignored.
      (ctx) => delegate(ctx, "POST",
        "/api/billing/subscription/change", ctx.body ?? {})),
  ];

  /**
   * Host-only completion (header step 3): call ONLY from the real
   * payment adapter's signature-verified callback. Never a client
   * route. Returns the module result or throws HttpError
   * (422 unverified/mismatched proof, 409 reused reference).
   */
  const confirmPaidChange = (input) => {
    try {
      const r = service.confirmPaidChange(input);
      return { ...r,
        subscription: sanitizeBillingPlanBody(r.subscription) };
    } catch (err) {
      throw billingPlanWiringHttpError(err);
    }
  };

  /** Entitlement check for neighbour modules (server-side only):
   *  role + limit from the subscription snapshot; no subscription
   *  or unknown usage answers allowed:false, never a guess. */
  const checkEntitlement = (input) => service.checkEntitlement(input);

  return {
    routes,
    service,
    get paymentAvailable() { return service.paymentAvailable === true; },
    get usageConfigured() {
      return typeof service.usagePort?.getUsage === "function";
    },
    confirmPaidChange,
    checkEntitlement,
  };
}

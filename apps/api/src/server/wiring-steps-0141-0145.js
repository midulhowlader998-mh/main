/**
 * Steps 141-145 — rate-limit shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: GET /api/v1/admin/rate-limits and
 * PATCH /api/v1/admin/rate-limits/:id (platform.system.configure;
 * actor platform_admin derived from that grant, never the body).
 *
 * Reconciliation with the existing server limiter (no double-counting
 * of one dimension under two rule sets):
 *  - This category layer is the ONE authority for the specific
 *    dimensions: login subject + login IP, and user/tenant/IP for
 *    search, upload, payment and general traffic. wiring.js therefore
 *    suppresses the server auth-strict bucket and the declared
 *    identity IP bucket on exactly the login paths this layer covers
 *    (POST /auth/login, /auth/login/mfa, /identity/accounts), whose
 *    old limits the login rule replaces (IP 30/15min, plus the new
 *    per-subject 10/15min the old buckets never had).
 *  - The server layer keeps only AGGREGATE ceilings that measure a
 *    different thing: global per-IP (all paths together, incl.
 *    404/401 floods this layer never sees because it runs after
 *    routing/auth) and per-account (all categories together), plus
 *    the strict buckets this layer does not cover (sso, webhook,
 *    slug, invite, and auth-strict on the remaining credential
 *    routes). Declared per-route identity buckets also stay, except
 *    the two login IP buckets named above.
 *  - Signed-webhook receivers are exempt here: the server webhook
 *    strict bucket (per provider) is their one authority, and a
 *    gateway's legitimate retries must not burn a payment-category
 *    bucket keyed by the gateway's IP.
 *  - rateLimit.enabled=false (host kill switch) disables this layer
 *    too, and the suppressions above switch off with it, so the old
 *    buckets return exactly as before. The admin routes stay mounted
 *    and report middlewareEnabled honestly.
 *
 * Shared store: when the server limiter has a shared store (PostgreSQL
 * in database mode, or a host-injected one) this layer counts in the
 * SAME store under a steps141: key namespace. A cost-aware store
 * (createPostgresRateLimitStore, supportsCost) takes one atomic hit
 * with the upload cost; a unit store is hit once per cost unit, so
 * upload cost is never undercounted (the empty-bucket oversize
 * allowance is then only guaranteed by the in-memory/cost-aware
 * paths, said honestly). Without a shared store the buckets are
 * per-process reference state and multiply across instances.
 * Actor/IP come from the verified session + server-resolved socket
 * IP (XFF only under trustProxy, resolved in app.js); the login
 * subject is the submitted identifier, hashed inside the service and
 * never retained raw.
 */
import { HttpError } from "./errors.js";
import {
  RateLimitService, createRateLimitRoutes, classify, errorMessages,
} from "../modules/platform/rate-limit/index.js";

export const RATE_LIMIT_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/rate-limits": "platform.system.configure",
  "PATCH /api/v1/admin/rate-limits/:id": "platform.system.configure",
});

/** Login paths whose old IP buckets this layer replaces (see header). */
export const RATE_LIMIT_LOGIN_PATHS = Object.freeze([
  "/api/v1/auth/login",
  "/api/v1/auth/login/mfa",
  "/api/v1/identity/accounts",
]);

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  409: "নিয়ম এর মধ্যে বদলে গেছে; আবার দেখে চেষ্টা করুন",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "হার-সীমা যাচাই সাময়িকভাবে অনুপলব্ধ; কিছুক্ষণ পরে আবার চেষ্টা করুন",
};

/**
 * Adapt a server shared store ({ hit(key,{max,windowMs,now}) }) to the
 * category service's cost-bearing contract. Keys are namespaced so a
 * category bucket can never collide with a server bucket in the same
 * table. Unit stores are hit once per cost unit: cost is counted in
 * full, never silently dropped to 1.
 */
export function adaptSharedRateLimitStore(store) {
  if (!store || typeof store.hit !== "function") {
    throw new TypeError("adaptSharedRateLimitStore needs a store with hit()");
  }
  return Object.freeze({
    shared: true,
    supportsCost: store.supportsCost === true,
    async hit(key, { max, windowMs, now, cost = 1 }) {
      const namespaced = `steps141:${key}`;
      if (store.supportsCost === true || cost === 1) {
        return store.hit(namespaced, { max, windowMs, now, cost });
      }
      let last = null;
      for (let i = 0; i < cost; i += 1) {
        last = await store.hit(namespaced, { max, windowMs, now, cost: 1 });
        if (!last?.allowed) return last;
      }
      return last;
    },
  });
}

export function createRateLimitWiring(deps = {}) {
  const enabled = deps.enabled !== false;
  let service = deps.service ?? null;
  if (!service) {
    const {
      service: _s, isPlatformAdmin, enabled: _e, store, ...opts
    } = deps;
    service = new RateLimitService({
      ...opts,
      // IP arrives already resolved by app.js (trustProxy applied
      // there); this layer must not re-read X-Forwarded-For itself.
      trustProxy: false,
      ...(store ? { store: adaptSharedRateLimitStore(store) } : {}),
    });
  }
  const handle = createRateLimitRoutes(service);
  const adminActor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    const admin = typeof deps.isPlatformAdmin === "function"
      ? deps.isPlatformAdmin(ctx) === true : false;
    return { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
      role: admin ? "platform_admin" : "member" };
  };
  const delegate = async (ctx, method, path, body) => {
    const res = await handle({ method, path, actor: adminActor(ctx),
      body: body ?? {},
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn" } });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      const code = e.code ?? "INTERNAL";
      const messages = e.messages ?? errorMessages(code);
      const details = {};
      if (typeof e.details?.field === "string") details.field = e.details.field;
      if (typeof e.details?.reason === "string") details.reason = e.details.reason;
      throw new HttpError(res.status, code, messages.en ?? code,
        messages.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
        Object.keys(details).length ? details : undefined);
    }
    return { status: res.status,
      body: { ...res.body, middlewareEnabled: enabled,
        sharedStore: service.shared === true } };
  };
  const routes = [
    { method: "GET", path: "/api/v1/admin/rate-limits",
      permission: RATE_LIMIT_ROUTE_PERMISSIONS["GET /api/v1/admin/rate-limits"],
      handler: (ctx) => delegate(ctx, "GET", "/api/admin/rate-limits") },
    { method: "PATCH", path: "/api/v1/admin/rate-limits/:id",
      permission:
        RATE_LIMIT_ROUTE_PERMISSIONS["PATCH /api/v1/admin/rate-limits/:id"],
      handler: (ctx) => delegate(ctx, "PATCH",
        `/api/admin/rate-limits/${encodeURIComponent(ctx.params?.id ?? "")}`,
        // Allowlist: role/tenantId in the body never reach the service.
        Object.fromEntries(
          ["limit", "windowMs", "ipLimit", "tenantLimit", "enabled",
            "expectedVersion"]
            .filter((k) => ctx.body?.[k] !== undefined)
            .map((k) => [k, ctx.body[k]]))) },
  ];

  /**
   * Category check for one request (app.js pipeline + the login
   * subject phase in wiring.js). Returns ratelimit headers to merge;
   * throws a generic 429/503 HttpError that names no bucket,
   * dimension, rule or subject. The exact login route is deferred:
   * app.js calls this before the body is parsed, when the subject is
   * not yet known, so wiring.js calls checkLogin() after parsing and
   * the request is counted exactly once, subject + IP together.
   */
  async function check({ method, path, accountId = null, tenantId = null,
    ip = null, subjectKey = null, costBytes = null,
    permission = null } = {}) {
    if (!enabled) return {};
    if (permission === "public:signature-verified") return {};
    if (method === "POST" && path === "/api/v1/auth/login" &&
        subjectKey === null) return {}; // deferred to checkLogin
    if (classify(method, path) === null) return {};
    let result;
    try {
      result = await service.check({
        method, path,
        actor: accountId ? { accountId, tenantId } : null,
        ip, subjectKey, costBytes,
      });
    } catch (err) {
      const code = err?.code ?? "RATE_LIMIT_UNAVAILABLE";
      const retry = err?.details?.retryAfterSeconds;
      const httpErr = new HttpError(
        code === "RATE_LIMITED" ? 429 : 503, code,
        code === "RATE_LIMITED"
          ? "too many requests; try again later"
          : "rate limiting is temporarily unavailable; try again later",
        BN_BY_STATUS[code === "RATE_LIMITED" ? 429 : 503],
        Number.isInteger(retry) ? { retryAfterSeconds: retry } : undefined);
      if (Number.isInteger(retry))
        httpErr.headers = { "retry-after": String(retry) };
      throw httpErr;
    }
    return result.headers ?? {};
  }

  return {
    routes, service, enabled,
    sharedStore: service.shared === true,
    check,
    checkLogin: ({ ip, subjectKey }) => check({
      method: "POST", path: "/api/v1/auth/login", ip,
      // A missing/non-string identifier still counts the IP bucket;
      // the empty subject is not a shared bucket for everyone.
      subjectKey: typeof subjectKey === "string" && subjectKey.trim()
        ? subjectKey : "",
    }),
    suppressAuthStrict: (method, path) =>
      enabled && method === "POST" && RATE_LIMIT_LOGIN_PATHS.includes(path),
    suppressDeclared: (method, path) =>
      enabled && method === "POST" &&
      (path === "/api/v1/auth/login" || path === "/api/v1/auth/login/mfa"),
  };
}

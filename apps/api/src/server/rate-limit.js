/**
 * Server-layer rate limiting (Wave 9, closes the server half of SEC-15).
 *
 * Fixed-window buckets:
 *  - global: per client IP, every request except GET /health
 *    (liveness) and OPTIONS preflight — default 300 / minute.
 *  - auth:   per client IP, credential endpoints (POST /api/v1/auth/*,
 *    POST /api/v1/identity/accounts) — default 30 / 15 minutes, on top
 *    of the global bucket. This is the credential-stuffing brake;
 *    per-account lockout still belongs to the identity module.
 *  - account: per authenticated accountId (Wave 14, SEC-15 residual),
 *    checked after session verification — default 600 / minute. An IP
 *    bucket alone lets one account rotate IPs for unbounded throughput
 *    and punishes everyone behind one NAT for one abuser; the account
 *    bucket bounds the account wherever it connects from. Public
 *    routes have no account yet and stay on the IP buckets.
 *  - strict named buckets (Wave 21, SEC-15 tail), per client IP, on top
 *    of global: sso (POST token/introspect/revoke — credential guessing
 *    against client secrets / token probing), webhook (POST
 *    /api/v1/<module>/webhooks/<provider> — signature-verification CPU
 *    flood; keyed per provider so one gateway cannot exhaust another's
 *    bucket), slug (tenant create + slug/domain claim/rename/release
 *    and slug check/suggestions enumeration), invite (Wave 26:
 *    tenant invite creation incl. invite-by-email/handle — the
 *    response is uniform, this bounds probing/spam volume).
 * Exceeding either answers 429 RATE_LIMITED with Retry-After and
 * RateLimit-Limit / -Remaining / -Reset headers.
 *
 * Client IP is the socket address. X-Forwarded-For is honoured ONLY
 * with trustProxy: true (set it solely behind a proxy you control that
 * overwrites the header) — otherwise any client could mint a fresh
 * bucket per request by spoofing it.
 *
 * Shared store (Wave 21): inject `rateLimit.store` — any object with
 * `async hit(key, { max, windowMs, now })` returning the same result
 * shape as RateLimiter.check — and every bucket (global, strict,
 * account, identity declared) counts in that store, so instances
 * share one limit. createPostgresRateLimitStore() below is the
 * PostgreSQL implementation (atomic upsert, keys SHA-256-hashed
 * before they reach the DB; table from packages/db/migrations
 * 0001_db_roles_grants.sql). A store failure FAILS CLOSED: the
 * request is refused 503 RATE_LIMIT_UNAVAILABLE rather than silently
 * falling back to per-process counters that would multiply limits.
 * Without a store, counters live in this process's memory: exact for
 * the single-instance deployment, multiplying across instances. The
 * in-memory key map is size-capped (expired windows pruned, then
 * oldest evicted) so rotating source IPs cannot grow it unbounded.
 */
import { createHash } from "node:crypto";


export const DEFAULT_RATE_LIMIT = Object.freeze({
  enabled: true,
  windowMs: 60_000,
  max: 300,
  authWindowMs: 15 * 60_000,
  authMax: 30,
  accountWindowMs: 60_000,
  accountMax: 600,
  ssoWindowMs: 15 * 60_000,
  ssoMax: 60,
  webhookWindowMs: 60_000,
  webhookMax: 300,
  slugWindowMs: 15 * 60_000,
  slugMax: 30,
  inviteWindowMs: 15 * 60_000,
  inviteMax: 30,
  trustProxy: false,
  maxKeys: 10_000,
});

export function normalizeRateLimitConfig(input) {
  if (input === false) return Object.freeze({ ...DEFAULT_RATE_LIMIT, enabled: false });
  const config = { ...DEFAULT_RATE_LIMIT, ...(input ?? {}) };
  for (const key of ["windowMs", "max", "authWindowMs", "authMax", "accountWindowMs", "accountMax", "ssoWindowMs", "ssoMax", "webhookWindowMs", "webhookMax", "slugWindowMs", "slugMax", "inviteWindowMs", "inviteMax", "maxKeys"]) {
    if (!Number.isInteger(config[key]) || config[key] <= 0) {
      throw new TypeError(`rateLimit.${key} must be a positive integer: ${config[key]}`);
    }
  }
  config.enabled = config.enabled !== false;
  config.trustProxy = config.trustProxy === true;
  if (config.now !== undefined && typeof config.now !== "function") {
    throw new TypeError("rateLimit.now must be a function");
  }
  if (config.store !== undefined && config.store !== null &&
      typeof config.store?.hit !== "function") {
    throw new TypeError(
      "rateLimit.store must provide async hit(key, { max, windowMs, now }) " +
      "(see createPostgresRateLimitStore)");
  }
  config.store = config.store ?? null;
  return Object.freeze(config);
}

export class RateLimiter {
  #windows = new Map(); // key -> { count, resetAt }
  #now;
  #maxKeys;
  #store;

  constructor({ now = Date.now, maxKeys = DEFAULT_RATE_LIMIT.maxKeys, store = null } = {}) {
    if (store !== null && typeof store?.hit !== "function") {
      throw new TypeError("RateLimiter store must provide async hit(key, { max, windowMs, now })");
    }
    this.#now = now;
    this.#maxKeys = maxKeys;
    this.#store = store;
  }

  get size() { return this.#windows.size; }
  get shared() { return this.#store !== null; }

  /**
   * Async check: shared store when injected, else the in-memory
   * window. Store errors propagate — callers fail closed (503),
   * never silently degrade to per-process counting.
   */
  async checkAsync(key, { max, windowMs }) {
    if (!this.#store) return this.check(key, { max, windowMs });
    const result = await this.#store.hit(key, { max, windowMs, now: this.#now() });
    if (!result || typeof result.allowed !== "boolean" ||
        !Number.isFinite(result.resetAt)) {
      throw new TypeError("rate-limit store returned a malformed result");
    }
    return {
      allowed: result.allowed,
      limit: max,
      remaining: Math.max(0, Math.min(max, result.remaining ?? 0)),
      resetAt: result.resetAt,
      retryAfterMs: result.allowed ? 0
        : Math.max(0, result.retryAfterMs ?? (result.resetAt - this.#now())),
    };
  }

  /**
   * Count one hit against `key`. Returns
   * { allowed, limit, remaining, resetAt, retryAfterMs }.
   * Denied hits do not extend the window (no self-perpetuating lockout).
   */
  check(key, { max, windowMs }) {
    const now = this.#now();
    let entry = this.#windows.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      this.#windows.set(key, entry);
      this.#prune(now);
    }
    if (entry.count >= max) {
      return { allowed: false, limit: max, remaining: 0, resetAt: entry.resetAt, retryAfterMs: entry.resetAt - now };
    }
    entry.count += 1;
    return {
      allowed: true,
      limit: max,
      remaining: max - entry.count,
      resetAt: entry.resetAt,
      retryAfterMs: 0,
    };
  }

  #prune(now) {
    if (this.#windows.size <= this.#maxKeys) return;
    for (const [key, entry] of this.#windows) {
      if (entry.resetAt <= now) this.#windows.delete(key);
    }
    // Still full of live windows: evict oldest-inserted first.
    while (this.#windows.size > this.#maxKeys) {
      const oldest = this.#windows.keys().next().value;
      if (oldest === undefined) break;
      this.#windows.delete(oldest);
    }
  }
}

const IP_RE = /^[0-9a-fA-F:.]+$/;

/** Client IP for bucketing; XFF only when the proxy is trusted. */
export function clientIp(req, { trustProxy = false } = {}) {
  if (trustProxy) {
    const forwarded = req.headers?.["x-forwarded-for"];
    const first = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "";
    if (first && IP_RE.test(first)) return first;
  }
  return req.socket?.remoteAddress ?? "unknown";
}

/** Credential endpoints get the strict bucket, whatever module wires them. */
export function isAuthSensitive(method, pathname) {
  if (method !== "POST") return false;
  return pathname.startsWith("/api/v1/auth/") ||
    pathname === "/api/v1/identity/accounts" ||
    // SEC-25: community invite-code guessing gets the strict bucket.
    /^\/api\/v1\/community\/groups\/[^/]+\/join$/.test(pathname);
}

/**
 * Strict named bucket for a request, or null (global/account only).
 * Returns { bucket, keySuffix } — keySuffix separates sub-buckets
 * (webhook provider) inside the bucket. Wave 21 (SEC-15 tail):
 * SSO credential endpoints, signed-webhook receivers and slug/domain
 * claims were global-only, so one IP could spend its whole global
 * budget guessing client secrets, flooding signature checks, or
 * enumerating/claiming slugs.
 */
export function strictRateLimitBucket(method, pathname) {
  if (method === "POST") {
    if (isAuthSensitive(method, pathname)) return { bucket: "auth", keySuffix: "" };
    if (/^\/api\/v1\/sso\/(token|introspect|revoke)$/.test(pathname)) {
      return { bucket: "sso", keySuffix: "" };
    }
    // Legacy /api/v1/<module>/webhooks/<provider> plus steps 116-120
    // /api/v1/webhooks/payments/<provider>.
    const webhook = /^\/api\/v1\/([a-z][a-z0-9-]*)\/webhooks\/([^/]+)$/.exec(pathname) ??
      /^\/api\/v1\/(webhooks)\/payments\/([^/]+)$/.exec(pathname);
    if (webhook) {
      // Per module+provider: a flooding gateway cannot starve another.
      return { bucket: "webhook", keySuffix: `:${webhook[1]}/${webhook[2]}` };
    }
    if (/^\/api\/v1\/tenants\/[^/]+\/members(\/invite)?$/.test(pathname)) {
      return { bucket: "invite", keySuffix: "" };
    }
    if (pathname === "/api/v1/tenants" || // slug claim at tenant create
        pathname === "/api/v1/domains/slug" ||
        pathname === "/api/v1/domains/custom") {
      return { bucket: "slug", keySuffix: "" };
    }
  }
  if (method === "PATCH" || method === "DELETE") {
    if (pathname === "/api/v1/domains/slug") return { bucket: "slug", keySuffix: "" };
  }
  if (method === "GET" &&
      (pathname === "/api/v1/domains/slug/check" ||
       pathname === "/api/v1/domains/slug/suggestions" ||
       // Steps 36-40: tenant slug availability is the same
       // enumeration surface; the creation layer's per-account
       // slug-check budget sits on top of this per-IP bucket.
       /^\/api\/v1\/tenants\/slug-check\/[^/]+$/.test(pathname))) {
    return { bucket: "slug", keySuffix: "" }; // availability enumeration
  }
  return null;
}

/** Config limits for a strict bucket name. */
export function strictBucketLimits(config, bucket) {
  const limits = {
    auth: { max: config.authMax, windowMs: config.authWindowMs },
    sso: { max: config.ssoMax, windowMs: config.ssoWindowMs },
    webhook: { max: config.webhookMax, windowMs: config.webhookWindowMs },
    slug: { max: config.slugMax, windowMs: config.slugWindowMs },
    invite: { max: config.inviteMax, windowMs: config.inviteWindowMs },
  }[bucket];
  if (!limits) throw new TypeError(`unknown strict rate-limit bucket: ${bucket}`);
  return limits;
}

/**
 * PostgreSQL shared counter store (Wave 21). Duck-typed adapter:
 * anything with `query(sql, params) -> { rows }` (packages/db
 * adapter). One atomic upsert per hit against rate_limit_buckets
 * (packages/db/migrations/0001_db_roles_grants.sql); the window is
 * aligned to the epoch so every instance computes the same
 * window_start without coordination. Keys are SHA-256-hashed: the
 * table never holds raw IPs, account ids, emails or token digests
 * in a form an operator dump would expose. Denied hits cap the
 * counter at max+1 instead of growing it without bound. Expired
 * rows are pruned opportunistically by prune() (call from a cron /
 * readiness job); correctness never depends on pruning because the
 * primary key includes window_start.
 */
export function createPostgresRateLimitStore(adapter, { table = "rate_limit_buckets" } = {}) {
  if (typeof adapter?.query !== "function") {
    throw new TypeError("createPostgresRateLimitStore needs an adapter with query(sql, params)");
  }
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) {
    throw new TypeError(`invalid rate-limit table name: ${table}`);
  }
  const hashKey = (key) => createHash("sha256").update(String(key)).digest("hex");
  return Object.freeze({
    shared: true,
    // Steps 141-145: one atomic hit can carry a cost (upload size
    // units). An oversize first hit in an empty window is allowed
    // and counted in full (count === cost), matching the category
    // service's empty-bucket rule; later hits must fit under max.
    supportsCost: true,
    async hit(key, { max, windowMs, now = Date.now(), cost = 1 }) {
      if (!Number.isInteger(cost) || cost < 1 || cost > 10_000) {
        throw new TypeError(`rate-limit cost must be an integer 1..10000: ${cost}`);
      }
      const windowStart = Math.floor(now / windowMs) * windowMs;
      const resetAt = windowStart + windowMs;
      const { rows } = await adapter.query(
        `INSERT INTO ${table} (bucket_key, window_start, hit_count, reset_at)
         VALUES ($1, $2, $5, $3)
         ON CONFLICT (bucket_key, window_start)
         DO UPDATE SET hit_count = LEAST(${table}.hit_count + $5, $4)
         RETURNING hit_count`,
        [hashKey(key), new Date(windowStart).toISOString(),
         new Date(resetAt).toISOString(), max + cost, cost],
      );
      const count = Number(rows?.[0]?.hit_count);
      if (!Number.isInteger(count) || count < 1) {
        throw new TypeError("rate-limit store query returned no hit_count");
      }
      const allowed = count <= max || count === cost;
      return {
        allowed,
        limit: max,
        remaining: allowed ? max - count : 0,
        resetAt,
        retryAfterMs: allowed ? 0 : Math.max(0, resetAt - now),
      };
    },
    async prune(now = Date.now()) {
      const { rows } = await adapter.query(
        `DELETE FROM ${table} WHERE reset_at <= $1 RETURNING bucket_key`,
        [new Date(now).toISOString()],
      );
      return rows?.length ?? 0;
    },
  });
}

export function rateLimitHeaders(result, now = Date.now()) {
  return {
    "ratelimit-limit": String(result.limit),
    "ratelimit-remaining": String(result.remaining),
    "ratelimit-reset": String(Math.max(0, Math.ceil((result.resetAt - now) / 1000))),
  };
}

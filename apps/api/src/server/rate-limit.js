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
 * Exceeding either answers 429 RATE_LIMITED with Retry-After and
 * RateLimit-Limit / -Remaining / -Reset headers.
 *
 * Client IP is the socket address. X-Forwarded-For is honoured ONLY
 * with trustProxy: true (set it solely behind a proxy you control that
 * overwrites the header) — otherwise any client could mint a fresh
 * bucket per request by spoofing it.
 *
 * Honest limits: counters live in this process's memory. That is exact
 * for the single-instance deployment this server is today; behind
 * multiple instances each process counts separately, so the effective
 * limit multiplies — swap in a shared store before scaling out. The
 * key map is size-capped (expired windows pruned, then oldest evicted)
 * so rotating source IPs cannot grow it without bound.
 */

export const DEFAULT_RATE_LIMIT = Object.freeze({
  enabled: true,
  windowMs: 60_000,
  max: 300,
  authWindowMs: 15 * 60_000,
  authMax: 30,
  accountWindowMs: 60_000,
  accountMax: 600,
  trustProxy: false,
  maxKeys: 10_000,
});

export function normalizeRateLimitConfig(input) {
  if (input === false) return Object.freeze({ ...DEFAULT_RATE_LIMIT, enabled: false });
  const config = { ...DEFAULT_RATE_LIMIT, ...(input ?? {}) };
  for (const key of ["windowMs", "max", "authWindowMs", "authMax", "accountWindowMs", "accountMax", "maxKeys"]) {
    if (!Number.isInteger(config[key]) || config[key] <= 0) {
      throw new TypeError(`rateLimit.${key} must be a positive integer: ${config[key]}`);
    }
  }
  config.enabled = config.enabled !== false;
  config.trustProxy = config.trustProxy === true;
  if (config.now !== undefined && typeof config.now !== "function") {
    throw new TypeError("rateLimit.now must be a function");
  }
  return Object.freeze(config);
}

export class RateLimiter {
  #windows = new Map(); // key -> { count, resetAt }
  #now;
  #maxKeys;

  constructor({ now = Date.now, maxKeys = DEFAULT_RATE_LIMIT.maxKeys } = {}) {
    this.#now = now;
    this.#maxKeys = maxKeys;
  }

  get size() { return this.#windows.size; }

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

export function rateLimitHeaders(result, now = Date.now()) {
  return {
    "ratelimit-limit": String(result.limit),
    "ratelimit-remaining": String(result.remaining),
    "ratelimit-reset": String(Math.max(0, Math.ceil((result.resetAt - now) / 1000))),
  };
}

import { fail } from "./errors.js";

/**
 * Sliding-window rate limiter, per tenant + user + action.
 * In-memory reference implementation: correct for a single instance only.
 * A multi-instance deployment must swap this for a shared store (e.g.
 * Redis/PostgreSQL) with the same check() contract — limits are NOT
 * enforced across instances by this class, and the README says so.
 */
export const DEFAULT_RATE_LIMITS = Object.freeze({
  send: Object.freeze({ limit: 30, windowMs: 60_000 }),
  createConversation: Object.freeze({ limit: 20, windowMs: 3_600_000 }),
  addMember: Object.freeze({ limit: 60, windowMs: 3_600_000 }),
  edit: Object.freeze({ limit: 30, windowMs: 60_000 }),
  reaction: Object.freeze({ limit: 60, windowMs: 60_000 }),
  report: Object.freeze({ limit: 10, windowMs: 3_600_000 }),
  block: Object.freeze({ limit: 30, windowMs: 3_600_000 }),
});

export class RateLimiter {
  constructor({ limits = {}, clock = () => new Date() } = {}) {
    this.clock = clock;
    this.limits = { ...DEFAULT_RATE_LIMITS };
    for (const [action, rule] of Object.entries(limits)) {
      if (!rule || !Number.isInteger(rule.limit) || rule.limit < 1 ||
          !Number.isFinite(rule.windowMs) || rule.windowMs < 1) {
        fail("INVALID_RATE_LIMIT", `invalid rate limit for ${action}`);
      }
      this.limits[action] = { limit: rule.limit, windowMs: rule.windowMs };
    }
    this.hits = new Map(); // key -> number[] (epoch ms, ascending)
  }

  /** Throws RATE_LIMITED (with retryAfterMs) or records the hit. */
  check(tenantId, userId, action) {
    const rule = this.limits[action];
    if (!rule) return;
    const now = this.clock().getTime();
    const key = `${action}:${tenantId}:${userId}`;
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < rule.windowMs);
    if (recent.length >= rule.limit) {
      const retryAfterMs = Math.max(1, recent[0] + rule.windowMs - now);
      this.hits.set(key, recent);
      fail("RATE_LIMITED", "you are doing this too often; wait a little and try again",
        { statusCode: 429, retryAfterMs });
    }
    recent.push(now);
    this.hits.set(key, recent);
  }
}

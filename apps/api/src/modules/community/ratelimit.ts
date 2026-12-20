// Sliding-window rate limiter, per user + action. In-memory reference;
// a multi-instance deployment swaps this for a shared store with the
// same check() contract.

import { fail } from "./errors.ts";
import type { Deps } from "./store.ts";

export class RateLimiter {
  private hits = new Map<string, number[]>();

  check(deps: Deps, userId: string, action: string): void {
    const rule = deps.config.rateLimits[action];
    if (!rule) return;
    const now = deps.now();
    const key = `${action}:${userId}`;
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < rule.windowMs);
    if (recent.length >= rule.limit) {
      fail("RATE_LIMITED", "you are doing this too often; wait a little and try again", "আপনি খুব ঘন ঘন করছেন; একটু অপেক্ষা করে আবার চেষ্টা করুন");
    }
    recent.push(now);
    this.hits.set(key, recent);
  }
}

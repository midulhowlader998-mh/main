import { createHash, createHmac } from "node:crypto";

/**
 * Bounded in-memory rate guard for password recovery (steps 21-25).
 *
 * Keys are SHA-256 hashes of the normalized email / client IP /
 * token hash, purpose-prefixed: raw emails and IPs are never held.
 * Suppression is silent by design — the service answers identically
 * whether a mail was queued or suppressed, and suppressing a repeat
 * request leaves the previously delivered link alive, so an
 * attacker flooding requests can neither fill the mailbox nor kill
 * the owner's working link nor lock the owner out.
 *
 * Memory is hard-bounded: entries expire with their window and the
 * map never exceeds maxEntries (oldest-inserted evicted first), so
 * a flood of distinct keys cannot grow the process without limit.
 * Multi-instance shared counting is honestly out of scope here;
 * the route-level IP bucket and queue coalescing still apply.
 */

interface GuardEntry {
  /** Timestamps (ms) of allowed events inside the window, ascending. */
  hits: number[];
  lastAllowedAt: number;
}

/**
 * Key for one guard bucket / audit hash. With a secret this is
 * HMAC-SHA256, so a leaked audit table cannot be reversed by
 * scanning the IPv4 space or testing guessed emails; the service
 * always supplies one (host-injected for cross-instance
 * correlation, otherwise an ephemeral per-process secret).
 * Without a secret it is plain SHA-256 and gives no secrecy —
 * only suitable for high-entropy values.
 */
export function guardKey(purpose: string, value: string, secret?: string): string {
  const material = `${purpose}:${value}`;
  return secret
    ? createHmac("sha256", secret).update(material, "utf8").digest("hex")
    : createHash("sha256").update(material, "utf8").digest("hex");
}

export interface GuardRequest {
  key: string;
  limit: number;
  windowMs: number;
  minGapMs?: number;
}

export class RecoveryGuard {
  private readonly entries = new Map<string, GuardEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries: number) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new TypeError(`maxEntries must be a positive integer, got ${String(maxEntries)}`);
    }
    this.maxEntries = maxEntries;
  }

  /** Current entry count, for tests and inspection. */
  get size(): number {
    return this.entries.size;
  }

  /**
   * Ask whether one event for `key` may proceed. When allowed, the
   * event is recorded; when refused, nothing is recorded (a refused
   * attempt must not extend its own suppression or push the owner's
   * next legitimate request further out).
   *
   * `minGapMs` additionally refuses events that arrive too soon
   * after the last allowed one, however few there have been.
   */
  tryAcquire(
    key: string,
    nowMs: number,
    limit: number,
    windowMs: number,
    minGapMs = 0,
  ): boolean {
    return this.tryAcquireAll([{ key, limit, windowMs, minGapMs }], nowMs);
  }

  /**
   * Acquire several buckets as ONE step: every bucket is checked
   * first, and hits are recorded only when every bucket allows.
   * A request suppressed by one bucket therefore spends nothing
   * from the other — an attacker whose IP bucket is full cannot
   * burn the mailbox owner's email quota without a single mail
   * being sent (QA-1), and a gap-suppressed repeat cannot burn a
   * shared IP bucket either.
   */
  tryAcquireAll(requests: readonly GuardRequest[], nowMs: number): boolean {
    if (!Number.isFinite(nowMs)) return false;
    for (const req of requests) {
      if (!Number.isInteger(req.limit) || req.limit < 1 ||
          !Number.isFinite(req.windowMs) || req.windowMs <= 0 ||
          (req.minGapMs !== undefined &&
            (!Number.isFinite(req.minGapMs) || req.minGapMs < 0))) {
        return false; // a broken limit refuses, never waves through
      }
    }
    const prepared: { req: GuardRequest; entry: GuardEntry }[] = [];
    for (const req of requests) {
      let entry = this.entries.get(req.key);
      if (entry) {
        const cutoff = nowMs - req.windowMs;
        entry.hits = entry.hits.filter((t) => t > cutoff);
        if (entry.hits.length === 0 && nowMs - entry.lastAllowedAt >= req.windowMs) {
          this.entries.delete(req.key);
          entry = undefined;
        }
      }
      if (entry) {
        if ((req.minGapMs ?? 0) > 0 && nowMs - entry.lastAllowedAt < (req.minGapMs ?? 0)) {
          return false;
        }
        if (entry.hits.length >= req.limit) return false;
      } else {
        entry = { hits: [], lastAllowedAt: Number.NEGATIVE_INFINITY };
      }
      prepared.push({ req, entry });
    }
    for (const { req, entry } of prepared) {
      if (!this.entries.has(req.key) && this.entries.size >= this.maxEntries) {
        this.evictOldest();
      }
      entry.hits.push(nowMs);
      entry.lastAllowedAt = nowMs;
      // Refresh insertion order so eviction drops the stalest key.
      this.entries.delete(req.key);
      this.entries.set(req.key, entry);
    }
    return true;
  }

  /** Would one more event for `key` be allowed, recording nothing? */
  peek(key: string, nowMs: number, limit: number, windowMs: number): boolean {
    if (!Number.isFinite(nowMs) || !Number.isInteger(limit) || limit < 1 ||
        !Number.isFinite(windowMs) || windowMs <= 0) return false;
    const entry = this.entries.get(key);
    if (!entry) return true;
    const cutoff = nowMs - windowMs;
    return entry.hits.filter((t) => t > cutoff).length < limit;
  }

  /**
   * Give back one recorded hit (e.g. the mail enqueue failed, so
   * the request must not consume the owner's quota). Removes a
   * single hit at `atMs`; lastAllowedAt is recomputed from what
   * remains, so the gap also reopens.
   */
  release(key: string, atMs: number): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    const idx = entry.hits.lastIndexOf(atMs);
    if (idx >= 0) entry.hits.splice(idx, 1);
    entry.lastAllowedAt = entry.hits.length
      ? entry.hits[entry.hits.length - 1]!
      : Number.NEGATIVE_INFINITY;
    if (entry.hits.length === 0) this.entries.delete(key);
  }

  private evictOldest(): void {
    // O(1): drop least-recently-used entries (insertion order is
    // refreshed on every acquire) until there is room. Scanning
    // the whole map for expired entries made each new key cost
    // milliseconds once the guard was full (QA-2). Evicting a live
    // entry can only loosen a limit under extreme flood, never
    // tighten one against the mailbox owner.
    for (const key of this.entries.keys()) {
      if (this.entries.size < this.maxEntries) return;
      this.entries.delete(key);
    }
  }
}

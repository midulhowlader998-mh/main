// Rate limit (steps 141-145): per-route-category rules counted
// server-side per subject/user, tenant and source address.
//
// Design decisions (Architect, step 141):
// - Categories: login/search/upload/payment are sensitive (stricter,
//   cannot be disabled); general is the rest. Health/OPTIONS exempt.
// - Identity is bound from the host session actor + socket address.
//   Client-supplied user/tenant headers or body fields are never read;
//   X-Forwarded-For counts only with trustProxy (a proxy the operator
//   controls that overwrites it), else it is a spoofing vector.
// - Dimensions are checked most-specific first (subject/user, tenant,
//   address) so one abuser's denials do not burn the shared NAT /
//   tenant bucket, while identity rotation still runs into the tenant
//   and address buckets. Address limits are deliberately generous so
//   many members of one institution behind one NAT are not one user.
// - Denied hits do not extend the window: no permanent lockout, the
//   answer is an honest 429 with retryAfter, never a silent drop and
//   never a fake success. The answer does not say which dimension or
//   rule tripped, and carries no bucket key, IP or other tenant's data.
// - Counting-store failure fails CLOSED (503) for every category:
//   silently allowing would remove the brake exactly when it matters.
//   (Earlier dimensions in the sequence may already have counted.)
// - Upload cost grows with size but is capped, and a single request
//   whose cost exceeds an empty bucket is allowed once (counted in
//   full) so a legitimate large upload is never permanently blocked.
// - Repeated denials create a deduplicated abuse event + alert flag.
//   Only SHA-256 hashes of subject/address are kept, never raw IPs,
//   emails, passwords, queries or payment data.
// - Rule changes are platform_admin only, bounded, versioned,
//   audited, and effective on the very next check (counts are kept,
//   so lowering a limit bites immediately and raising frees at once).
//   Changing windowMs applies to windows started after the change.
// - Default buckets are per-process reference state. Multi-instance
//   deployments inject a shared store { async hit(key,{max,windowMs,
//   now,cost}) } (the existing PostgreSQL rate_limit_buckets table);
//   without it limits multiply across instances -- said honestly.
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const CATEGORIES = Object.freeze(
  ["login", "search", "upload", "payment", "general"]);
export const SENSITIVE = Object.freeze(
  ["login", "search", "upload", "payment"]);

export const DEFAULT_RULES = Object.freeze([
  { id: "login", category: "login", limit: 10, windowMs: 900_000,
    ipLimit: 30, tenantLimit: 100, enabled: true, sensitive: true },
  { id: "search", category: "search", limit: 60, windowMs: 60_000,
    ipLimit: 300, tenantLimit: 600, enabled: true, sensitive: true },
  { id: "upload", category: "upload", limit: 20, windowMs: 60_000,
    ipLimit: 100, tenantLimit: 200, enabled: true, sensitive: true },
  { id: "payment", category: "payment", limit: 20, windowMs: 900_000,
    ipLimit: 60, tenantLimit: 200, enabled: true, sensitive: true },
  { id: "general", category: "general", limit: 300, windowMs: 60_000,
    ipLimit: 2000, tenantLimit: 3000, enabled: true, sensitive: false },
]);

const hash = (v) => createHash("sha256").update(String(v)).digest("hex");
const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;

/** Category for a request path; null = exempt (health, preflight). */
export function classify(method, path) {
  const clean = String(path ?? "").split("?")[0];
  if (method === "OPTIONS" || clean === "/health" ||
      clean === "/api/health") return null;
  if (method === "POST" &&
      (/\/auth\/(login|signin|password)/.test(clean) ||
       clean.endsWith("/identity/accounts"))) return "login";
  if (/\/search(\/|$)/.test(clean)) return "search";
  if (method === "POST" && /\/(uploads?|files)(\/|$)/.test(clean)) return "upload";
  if (method === "POST" &&
      /\/(payments?|checkout|pay)(\/|$)/.test(clean)) return "payment";
  return "general";
}

/** Upload cost units: grows with size, capped so one file is bounded. */
export function uploadCost(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 1;
  return Math.min(10, 1 + Math.floor(bytes / (10 * 1024 * 1024)));
}

export class RateLimitService {
  #rules = new Map(); #buckets = new Map(); #denials = new Map();
  #abuse = []; #audit = []; #now; #store; #trustProxy; #maxKeys;
  #abuseThreshold; #auditPort; #seq = 0;

  constructor({ now = Date.now, store = null, trustProxy = false,
    maxKeys = 10_000, abuseThreshold = 3, auditPort = null,
    rules = null } = {}) {
    if (store !== null && typeof store?.hit !== "function") {
      throw new TypeError("store must provide async hit(key,{max,windowMs,now,cost})");
    }
    this.#now = now; this.#store = store;
    this.#trustProxy = trustProxy === true; this.#maxKeys = maxKeys;
    this.#abuseThreshold = abuseThreshold; this.#auditPort = auditPort;
    for (const r of rules ?? DEFAULT_RULES) {
      this.#rules.set(r.id, { ...r, version: 1, updatedAt: null, updatedBy: null });
    }
  }

  get shared() { return this.#store !== null; }
  get bucketCount() { return this.#buckets.size; }

  #requireAdmin(actor) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
  }

  listRules(actor) {
    this.#requireAdmin(actor);
    return {
      rules: [...this.#rules.values()].map((r) => ({ ...r })),
      abuseEvents: this.#abuse.map((e) => ({ ...e })),
      audit: this.#audit.map((e) => ({ ...e })),
    };
  }

  async patchRule(actor, id, patch = {}) {
    this.#requireAdmin(actor);
    const rule = this.#rules.get(id);
    if (!rule) fail("NOT_FOUND");
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
      fail("VALIDATION_FAILED");
    }
    const allowed = ["limit", "windowMs", "ipLimit", "tenantLimit",
      "enabled", "expectedVersion"];
    for (const k of Object.keys(patch)) {
      if (!allowed.includes(k)) fail("VALIDATION_FAILED", { field: k });
    }
    if (patch.expectedVersion !== undefined &&
        patch.expectedVersion !== rule.version) fail("VERSION_CONFLICT");
    const next = { ...rule };
    for (const k of ["limit", "ipLimit", "tenantLimit"]) {
      if (patch[k] !== undefined) {
        if (!Number.isInteger(patch[k]) || patch[k] < 1 || patch[k] > 100_000) {
          fail("VALIDATION_FAILED", { field: k });
        }
        next[k] = patch[k];
      }
    }
    if (patch.windowMs !== undefined) {
      if (!Number.isInteger(patch.windowMs) || patch.windowMs < 1_000 ||
          patch.windowMs > 86_400_000) fail("VALIDATION_FAILED", { field: "windowMs" });
      next.windowMs = patch.windowMs;
    }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") fail("VALIDATION_FAILED", { field: "enabled" });
      if (rule.sensitive && patch.enabled === false) {
        fail("VALIDATION_FAILED", { field: "enabled", reason: "sensitive" });
      }
      next.enabled = patch.enabled;
    }
    next.version = rule.version + 1;
    next.updatedAt = new Date(this.#now()).toISOString();
    next.updatedBy = actor.accountId;
    const entry = { action: "rate_limit.rule_patched", ruleId: id,
      actorId: actor.accountId, version: next.version, at: next.updatedAt,
      changed: Object.keys(patch).filter((k) => k !== "expectedVersion") };
    // Audit before applying: a rule change that cannot be audited
    // must not take effect.
    if (this.#auditPort) {
      try { await this.#auditPort.record(entry); }
      catch { fail("RATE_LIMIT_UNAVAILABLE"); }
    }
    this.#rules.set(id, next);
    this.#audit.push(entry);
    return { ...next };
  }

  #clientIp(ip, headers) {
    if (this.#trustProxy) {
      const fwd = headers?.["x-forwarded-for"];
      const first = typeof fwd === "string" ? fwd.split(",")[0].trim() : "";
      if (first && IP_RE.test(first)) return first;
    }
    return typeof ip === "string" && IP_RE.test(ip) ? ip : "unknown";
  }

  async #hit(key, max, windowMs, cost) {
    const now = this.#now();
    if (this.#store) {
      let r;
      try { r = await this.#store.hit(hash(key), { max, windowMs, now, cost }); }
      catch { fail("RATE_LIMIT_UNAVAILABLE"); }
      if (!r || typeof r.allowed !== "boolean" || !Number.isFinite(r.resetAt)) {
        fail("RATE_LIMIT_UNAVAILABLE");
      }
      return { allowed: r.allowed, limit: max,
        remaining: Math.max(0, Math.min(max, r.remaining ?? 0)),
        resetAt: r.resetAt,
        retryAfterMs: r.allowed ? 0
          : Math.max(0, r.retryAfterMs ?? (r.resetAt - now)) };
    }
    let b = this.#buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + windowMs };
      this.#buckets.set(key, b); this.#prune(now);
    }
    // Empty bucket: one oversize-cost request is allowed and counted
    // in full, so it can never be blocked forever by its own size.
    if (b.count > 0 && b.count + cost > max) {
      return { allowed: false, limit: max, remaining: Math.max(0, max - b.count),
        resetAt: b.resetAt, retryAfterMs: b.resetAt - now };
    }
    b.count += cost;
    return { allowed: true, limit: max,
      remaining: Math.max(0, max - b.count), resetAt: b.resetAt, retryAfterMs: 0 };
  }

  #prune(now) {
    if (this.#buckets.size <= this.#maxKeys) return;
    for (const [k, b] of this.#buckets) {
      if (b.resetAt <= now) this.#buckets.delete(k);
    }
    while (this.#buckets.size > this.#maxKeys) {
      const oldest = this.#buckets.keys().next().value;
      if (oldest === undefined) break;
      this.#buckets.delete(oldest);
    }
  }

  #recordDenial(category, dimension, key, tenantId) {
    const now = this.#now();
    const dKey = `${category}:${dimension}:${hash(key)}`;
    let d = this.#denials.get(dKey);
    if (!d || d.resetAt <= now) {
      d = { count: 0, resetAt: now + 900_000, reported: false };
      this.#denials.set(dKey, d);
    }
    d.count += 1;
    if (this.#denials.size > this.#maxKeys) {
      for (const [k, v] of this.#denials) {
        if (v.resetAt <= now) this.#denials.delete(k);
      }
      while (this.#denials.size > this.#maxKeys) {
        const oldest = this.#denials.keys().next().value;
        if (oldest === undefined) break;
        this.#denials.delete(oldest);
      }
    }
    if (d.count >= this.#abuseThreshold && !d.reported) {
      d.reported = true;
      const event = { id: `abuse-${++this.#seq}`, category, dimension,
        subjectHash: hash(key), tenantId: tenantId ?? null,
        denialCount: d.count, alert: true,
        at: new Date(now).toISOString() };
      this.#abuse.push(event);
      if (this.#abuse.length > 1000) this.#abuse.shift();
      this.#audit.push({ action: "rate_limit.abuse_event",
        ruleId: category, actorId: null, version: null,
        at: event.at, changed: [] });
      if (this.#auditPort) {
        // Fire-and-forget is not claimed as audited; the in-service
        // record above is the proof, the port is best-effort here.
        Promise.resolve(this.#auditPort.record(
          { action: "rate_limit.abuse_event", category, dimension,
            subjectHash: event.subjectHash, at: event.at })).catch(() => {});
      }
    }
  }

  /**
   * Count one request. actor/ip come from the host session/socket;
   * subjectKey (login identifier) is hashed immediately and never
   * retained raw. Returns the decision; throws RATE_LIMITED (429,
   * details.retryAfterSeconds) or RATE_LIMIT_UNAVAILABLE (503).
   */
  async check({ method = "GET", path = "/", category = null, actor = null,
    ip = null, headers = {}, subjectKey = null, costBytes = null,
    cost = null } = {}) {
    const cat = category ?? classify(method, path);
    if (cat === null) return { allowed: true, exempt: true, category: null };
    if (!CATEGORIES.includes(cat)) fail("VALIDATION_FAILED", { field: "category" });
    const rule = this.#rules.get(cat);
    if (!rule.enabled) return { allowed: true, disabled: true, category: cat };
    const units = cost ?? (cat === "upload" ? uploadCost(costBytes) : 1);
    if (!Number.isInteger(units) || units < 1 || units > 10_000) {
      fail("VALIDATION_FAILED", { field: "cost" });
    }
    const clientIp = this.#clientIp(ip, headers);
    // Most-specific first. Login counts the targeted subject (so
    // password guessing against one account trips even from many
    // addresses) plus the address; authenticated work counts the
    // account, then tenant, then address.
    const dims = [];
    if (cat === "login" && subjectKey) {
      // Normalised so case/space variants are one subject, not many.
      dims.push(["subject",
        `login:subject:${hash(String(subjectKey).trim().toLowerCase())}`,
        rule.limit]);
    } else if (actor?.accountId) {
      dims.push(["user", `${cat}:user:${actor.accountId}`, rule.limit]);
    }
    if (actor?.tenantId) {
      dims.push(["tenant", `${cat}:tenant:${actor.tenantId}`, rule.tenantLimit]);
    }
    dims.push(["ip", `${cat}:ip:${clientIp}`,
      actor?.accountId || subjectKey ? rule.ipLimit
        : Math.min(rule.ipLimit, rule.limit * 3)]);
    let tightest = null;
    for (const [dimension, key, max] of dims) {
      const r = await this.#hit(key, max, rule.windowMs, units);
      if (!r.allowed) {
        this.#recordDenial(cat, dimension, key, actor?.tenantId ?? null);
        fail("RATE_LIMITED", {
          retryAfterSeconds: Math.max(1, Math.ceil(r.retryAfterMs / 1000)),
          category: cat });
      }
      if (!tightest || r.remaining < tightest.remaining) tightest = r;
    }
    return { allowed: true, category: cat, limit: tightest.limit,
      remaining: tightest.remaining, resetAt: tightest.resetAt,
      headers: {
        "ratelimit-limit": String(tightest.limit),
        "ratelimit-remaining": String(tightest.remaining),
        "ratelimit-reset": String(Math.max(0,
          Math.ceil((tightest.resetAt - this.#now()) / 1000))),
      } };
  }
}

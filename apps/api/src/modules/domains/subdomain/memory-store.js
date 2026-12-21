import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { DomainsStore } from "../store.js";

/**
 * In-memory SubdomainStore over the SAME DomainsStore the existing
 * DomainsService uses, so ops bans and custom domains share one slug
 * truth with this layer (no second copy to drift).
 *
 * Every mutation is one synchronous critical section: validation of
 * current state and the write happen with no await between them, so
 * concurrent claims/renames in this process cannot interleave.
 * Rename snapshots both records first and restores them on any throw:
 * the old address stays intact when the change fails midway.
 *
 * Honest limit: multiple processes each holding a memory store do
 * NOT share these guarantees; PostgreSQL is the real path.
 */
export class MemorySubdomainStore {
  constructor(domainsStore = new DomainsStore()) {
    this.domainsStore = domainsStore;
    this.attempts = []; // {actorAccountId, tenantId, kind, at}
    this.requests = new Map(); // actor|tenant|key -> record
  }

  #audit(entry) {
    this.domainsStore.audit.push({
      id: `aud_sub_${randomUUID()}`,
      at: entry.at,
      actorId: entry.actorAccountId ?? null,
      tenantId: entry.tenantId ?? null,
      action: entry.action,
      entity: "slug",
      entityId: entry.slug,
      detail: entry.detail ?? {},
    });
  }

  async getSlug(slug) {
    const rec = this.domainsStore.slugs.get(slug);
    return rec ? structuredClone(rec) : null;
  }

  async getActiveSlugForTenant(tenantId) {
    for (const rec of this.domainsStore.slugs.values()) {
      if (rec.status === "active" && rec.tenantId === tenantId) {
        return structuredClone(rec);
      }
    }
    return null;
  }

  #claimable(rec, tenantId, now) {
    if (!rec) return;
    if (rec.status === "active") {
      if (rec.tenantId === tenantId) return "yours";
      fail("SLUG_TAKEN", "slug is already claimed", { slug: rec.slug });
    }
    if (rec.status === "banned") {
      fail("NAME_RESERVED", "slug is banned", { slug: rec.slug });
    }
    // released tombstone
    const banUntil = rec.reuseBanUntil ? new Date(rec.reuseBanUntil) : null;
    if (banUntil && banUntil > now && rec.tenantId !== tenantId) {
      fail("SLUG_REUSE_BANNED", "slug is under a reuse ban",
        { slug: rec.slug });
    }
  }

  async claim({ slug, tenantId, actorAccountId, at }) {
    const now = new Date(at);
    const existing = this.domainsStore.slugs.get(slug);
    if (this.#claimable(existing, tenantId, now) === "yours") {
      return { record: structuredClone(existing), duplicate: true };
    }
    // Synchronous lookup: an await here would let a concurrent claim
    // interleave between the check above and the write below.
    let active = null;
    for (const rec of this.domainsStore.slugs.values()) {
      if (rec.status === "active" && rec.tenantId === tenantId) active = rec;
    }
    if (active) {
      fail("TENANT_HAS_SLUG", "tenant already has an active slug",
        { slug: active.slug });
    }
    const record = {
      slug, tenantId, status: "active", claimedAt: at,
      releasedAt: null, reuseBanUntil: null,
    };
    const previous = existing ? structuredClone(existing) : null;
    try {
      this.domainsStore.slugs.set(slug, record);
      this.#audit({ at, actorAccountId, tenantId,
        action: "slug.claimed", slug });
    } catch (err) {
      if (previous) this.domainsStore.slugs.set(slug, previous);
      else this.domainsStore.slugs.delete(slug);
      throw err;
    }
    return { record: structuredClone(record), duplicate: false };
  }

  async rename({ tenantId, oldSlug, newSlug, actorAccountId, at,
    reuseBanUntil }) {
    const now = new Date(at);
    const current = this.domainsStore.slugs.get(oldSlug);
    if (!current || current.status !== "active" ||
        current.tenantId !== tenantId) {
      fail("SLUG_NOT_YOURS", "tenant has no such active slug",
        { slug: oldSlug });
    }
    if (newSlug === oldSlug) {
      return { record: structuredClone(current), previousSlug: oldSlug,
        duplicate: true };
    }
    const target = this.domainsStore.slugs.get(newSlug);
    this.#claimable(target, tenantId, now);
    // One synchronous section: tombstone the old, activate the new,
    // audit. Any throw restores both snapshots — never address-less.
    const oldSnapshot = structuredClone(current);
    const targetSnapshot = target ? structuredClone(target) : null;
    const record = {
      slug: newSlug, tenantId, status: "active", claimedAt: at,
      releasedAt: null, reuseBanUntil: null,
    };
    try {
      this.domainsStore.slugs.set(oldSlug, {
        ...current, status: "released", releasedAt: at, reuseBanUntil,
      });
      this.domainsStore.slugs.set(newSlug, record);
      this.#audit({ at, actorAccountId, tenantId, action: "slug.renamed",
        slug: newSlug, detail: { previousSlug: oldSlug } });
    } catch (err) {
      this.domainsStore.slugs.set(oldSlug, oldSnapshot);
      if (targetSnapshot) this.domainsStore.slugs.set(newSlug, targetSnapshot);
      else this.domainsStore.slugs.delete(newSlug);
      throw err;
    }
    return { record: structuredClone(record), previousSlug: oldSlug,
      duplicate: false };
  }

  async release({ tenantId, slug, actorAccountId, at, reuseBanUntil,
    reason = null }) {
    const rec = this.domainsStore.slugs.get(slug);
    if (!rec || rec.status !== "active" || rec.tenantId !== tenantId) {
      fail("SLUG_NOT_YOURS", "slug is not an active slug of this tenant",
        { slug });
    }
    const snapshot = structuredClone(rec);
    const record = { ...rec, status: "released", releasedAt: at,
      reuseBanUntil };
    try {
      this.domainsStore.slugs.set(slug, record);
      this.#audit({ at, actorAccountId, tenantId, action: "slug.released",
        slug, detail: { reason } });
    } catch (err) {
      this.domainsStore.slugs.set(slug, snapshot);
      throw err;
    }
    return { record: structuredClone(record), duplicate: false };
  }

  /**
   * Atomic budget reservation: count + record in one synchronous
   * section, BEFORE the work runs, so a concurrent burst cannot all
   * read the same old count and pass.
   */
  async reserveAttempt({ actorAccountId, tenantId, kind, at,
    windowMs, limit }) {
    const nowMs = new Date(at).getTime();
    const since = nowMs - windowMs;
    // Prune only this key's expired rows to bound growth.
    this.attempts = this.attempts.filter((a) =>
      a.kind !== kind || new Date(a.at).getTime() > since);
    const mine = this.attempts.filter((a) =>
      a.actorAccountId === actorAccountId && a.tenantId === tenantId &&
      a.kind === kind);
    if (mine.length >= limit) {
      const oldest = Math.min(...mine.map((a) => new Date(a.at).getTime()));
      return { allowed: false, remaining: 0,
        retryAfterMs: Math.max(0, oldest + windowMs - nowMs) };
    }
    this.attempts.push({ actorAccountId, tenantId, kind, at });
    return { allowed: true, remaining: limit - mine.length - 1,
      retryAfterMs: 0 };
  }

  #requestKey({ actorAccountId, tenantId, idempotencyKey }) {
    return `${actorAccountId}\n${tenantId}\n${idempotencyKey}`;
  }

  async getRequest(query) {
    const rec = this.requests.get(this.#requestKey(query));
    return rec ? structuredClone(rec) : null;
  }

  async putRequest(record) {
    const key = this.#requestKey(record);
    if (this.requests.has(key)) {
      fail("IDEMPOTENCY_CONFLICT", "idempotency key already recorded");
    }
    this.requests.set(key, structuredClone(record));
    return structuredClone(record);
  }

  async countSuccessfulRenames({ tenantId, since }) {
    let count = 0;
    for (const rec of this.requests.values()) {
      if (rec.tenantId === tenantId && rec.kind === "rename" &&
          rec.status === "succeeded" &&
          new Date(rec.createdAt).getTime() >= new Date(since).getTime()) {
        count += 1;
      }
    }
    return count;
  }
}

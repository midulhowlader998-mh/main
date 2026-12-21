import { randomUUID } from "node:crypto";
import { fail, SubdomainError } from "./errors.js";

/**
 * PostgreSQL SubdomainStore over the packages/db adapter port.
 * Requires domains migrations 0001 + 0002 + 0003 (this topic).
 *
 * Claim/rename/release each run in ONE transaction: slug rows are
 * locked FOR UPDATE in slug order (deadlock-safe), state is verified
 * under the lock, both records and the audit row are written, then
 * commit. A failure anywhere rolls the whole change back — the old
 * address is never tombstoned without the new one becoming active.
 *
 * Connection contract: claim/availability/host resolution read across
 * tenants (uniqueness, reuse bans), so this store runs on the
 * service-role connection (BYPASSRLS), like the existing hydrate
 * path. Authorization is enforced in SubdomainService before any
 * store call. On an RLS tenant connection these queries fail closed
 * (rows invisible / policy denial), never leak.
 *
 * Honest scope: tested against a recording fake pool for SQL shape
 * and transaction boundaries; no live PostgreSQL has been exercised.
 */

const SLUG_COLS = "slug, tenant_id, status, claimed_at, released_at, reuse_ban_until";

function isoOpt(value) {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString()
    : new Date(value).toISOString();
}

function toSlug(r) {
  return {
    slug: r.slug, tenantId: r.tenant_id ?? null, status: r.status,
    claimedAt: isoOpt(r.claimed_at), releasedAt: isoOpt(r.released_at),
    reuseBanUntil: isoOpt(r.reuse_ban_until),
  };
}

function mapDbError(err) {
  if (err instanceof SubdomainError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("one_active_per_tenant")) {
      return new SubdomainError("TENANT_HAS_SLUG",
        "tenant already has an active slug");
    }
    if (constraint.includes("subdomain_requests")) {
      return new SubdomainError("IDEMPOTENCY_CONFLICT",
        "idempotency key already recorded");
    }
    if (constraint.includes("domains_slugs")) {
      return new SubdomainError("SLUG_TAKEN", "slug is already claimed");
    }
    return new SubdomainError("SUBDOMAIN_FAILED",
      "unique constraint violated; re-read and retry");
  }
  return null;
}

export class PostgresSubdomainStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresSubdomainStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async getSlug(slug) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${SLUG_COLS} FROM domains_slugs WHERE slug = $1`, [slug]);
      return rows[0] ? toSlug(rows[0]) : null;
    });
  }

  async getActiveSlugForTenant(tenantId) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${SLUG_COLS} FROM domains_slugs
          WHERE tenant_id = $1 AND status = 'active'`, [tenantId]);
      return rows[0] ? toSlug(rows[0]) : null;
    });
  }

  async #lockSlugs(tx, slugs) {
    const ordered = [...new Set(slugs)].sort();
    const { rows } = await tx.query(
      `SELECT ${SLUG_COLS} FROM domains_slugs
        WHERE slug = ANY($1) ORDER BY slug FOR UPDATE`, [ordered]);
    return new Map(rows.map((r) => [r.slug, toSlug(r)]));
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
    const banUntil = rec.reuseBanUntil ? new Date(rec.reuseBanUntil) : null;
    if (banUntil && banUntil > now && rec.tenantId !== tenantId) {
      fail("SLUG_REUSE_BANNED", "slug is under a reuse ban",
        { slug: rec.slug });
    }
  }

  async #audit(tx, { at, actorAccountId, tenantId, action, slug, detail }) {
    await tx.query(
      `INSERT INTO domains_audit_log
         (id, actor_id, tenant_id, action, entity, entity_id, detail, created_at)
       VALUES ($1,$2,$3,$4,'slug',$5,$6,$7)`,
      [`aud_sub_${randomUUID()}`, actorAccountId ?? null, tenantId ?? null,
        action, slug, JSON.stringify(detail ?? {}), at]);
  }

  async #upsertActive(tx, { slug, tenantId, at }) {
    const { rows } = await tx.query(
      `INSERT INTO domains_slugs
         (slug, tenant_id, status, claimed_at, released_at, reuse_ban_until,
          created_at, updated_at)
       VALUES ($1,$2,'active',$3,NULL,NULL,$3,$3)
       ON CONFLICT (slug) DO UPDATE SET
         tenant_id = EXCLUDED.tenant_id, status = 'active',
         claimed_at = EXCLUDED.claimed_at, released_at = NULL,
         reuse_ban_until = NULL, updated_at = EXCLUDED.updated_at
       RETURNING ${SLUG_COLS}`,
      [slug, tenantId, at]);
    return toSlug(rows[0]);
  }

  async claim({ slug, tenantId, actorAccountId, at }) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const locked = await this.#lockSlugs(tx, [slug]);
      const existing = locked.get(slug) ?? null;
      if (this.#claimable(existing, tenantId, new Date(at)) === "yours") {
        return { record: existing, duplicate: true };
      }
      const { rows: activeRows } = await tx.query(
        `SELECT ${SLUG_COLS} FROM domains_slugs
          WHERE tenant_id = $1 AND status = 'active' FOR UPDATE`,
        [tenantId]);
      if (activeRows[0]) {
        fail("TENANT_HAS_SLUG", "tenant already has an active slug",
          { slug: activeRows[0].slug });
      }
      const record = await this.#upsertActive(tx, { slug, tenantId, at });
      await this.#audit(tx, { at, actorAccountId, tenantId,
        action: "slug.claimed", slug });
      return { record, duplicate: false };
    }));
  }

  async rename({ tenantId, oldSlug, newSlug, actorAccountId, at,
    reuseBanUntil }) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const locked = await this.#lockSlugs(tx, [oldSlug, newSlug]);
      const current = locked.get(oldSlug) ?? null;
      if (!current || current.status !== "active" ||
          current.tenantId !== tenantId) {
        fail("SLUG_NOT_YOURS", "tenant has no such active slug",
          { slug: oldSlug });
      }
      if (newSlug === oldSlug) {
        return { record: current, previousSlug: oldSlug, duplicate: true };
      }
      this.#claimable(locked.get(newSlug) ?? null, tenantId, new Date(at));
      await tx.query(
        `UPDATE domains_slugs
            SET status = 'released', released_at = $2,
                reuse_ban_until = $3, updated_at = $2
          WHERE slug = $1`,
        [oldSlug, at, reuseBanUntil]);
      const record = await this.#upsertActive(tx,
        { slug: newSlug, tenantId, at });
      await this.#audit(tx, { at, actorAccountId, tenantId,
        action: "slug.renamed", slug: newSlug,
        detail: { previousSlug: oldSlug } });
      return { record, previousSlug: oldSlug, duplicate: false };
    }));
  }

  async release({ tenantId, slug, actorAccountId, at, reuseBanUntil,
    reason = null }) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const locked = await this.#lockSlugs(tx, [slug]);
      const rec = locked.get(slug) ?? null;
      if (!rec || rec.status !== "active" || rec.tenantId !== tenantId) {
        fail("SLUG_NOT_YOURS", "slug is not an active slug of this tenant",
          { slug });
      }
      const { rows } = await tx.query(
        `UPDATE domains_slugs
            SET status = 'released', released_at = $2,
                reuse_ban_until = $3, updated_at = $2
          WHERE slug = $1 RETURNING ${SLUG_COLS}`,
        [slug, at, reuseBanUntil]);
      await this.#audit(tx, { at, actorAccountId, tenantId,
        action: "slug.released", slug, detail: { reason } });
      return { record: toSlug(rows[0]), duplicate: false };
    }));
  }

  async reserveAttempt({ actorAccountId, tenantId, kind, at, windowMs,
    limit }) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const key = `subdomain-attempt:${actorAccountId}:${tenantId}:${kind}`;
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
      const since = new Date(new Date(at).getTime() - windowMs).toISOString();
      const { rows } = await tx.query(
        `SELECT count(*)::int AS n, min(created_at) AS oldest
           FROM domains_subdomain_attempts
          WHERE actor_account_id = $1 AND tenant_id = $2 AND kind = $3
            AND created_at > $4`,
        [actorAccountId, tenantId, kind, since]);
      const count = rows[0]?.n ?? 0;
      if (count >= limit) {
        const oldest = rows[0]?.oldest
          ? new Date(rows[0].oldest).getTime() : new Date(at).getTime();
        return { allowed: false, remaining: 0,
          retryAfterMs: Math.max(0,
            oldest + windowMs - new Date(at).getTime()) };
      }
      await tx.query(
        `INSERT INTO domains_subdomain_attempts
           (id, actor_account_id, tenant_id, kind, created_at)
         VALUES ($1,$2,$3,$4,$5)`,
        [`att_${randomUUID()}`, actorAccountId, tenantId, kind, at]);
      return { allowed: true, remaining: limit - count - 1, retryAfterMs: 0 };
    }));
  }

  async getRequest({ actorAccountId, tenantId, idempotencyKey }) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT actor_account_id, tenant_id, idempotency_key, kind,
                fingerprint, status, result, created_at
           FROM domains_subdomain_requests
          WHERE actor_account_id = $1 AND tenant_id = $2
            AND idempotency_key = $3`,
        [actorAccountId, tenantId, idempotencyKey]);
      if (!rows[0]) return null;
      const r = rows[0];
      return {
        actorAccountId: r.actor_account_id, tenantId: r.tenant_id,
        idempotencyKey: r.idempotency_key, kind: r.kind,
        fingerprint: r.fingerprint, status: r.status,
        result: typeof r.result === "string" ? JSON.parse(r.result) : r.result,
        createdAt: isoOpt(r.created_at),
      };
    });
  }

  async putRequest(record) {
    return this.#guard(async () => {
      await this.db.query(
        `INSERT INTO domains_subdomain_requests
           (id, actor_account_id, tenant_id, idempotency_key, kind,
            fingerprint, status, result, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [`req_${randomUUID()}`, record.actorAccountId, record.tenantId,
          record.idempotencyKey, record.kind, record.fingerprint,
          record.status, JSON.stringify(record.result ?? null),
          record.createdAt]);
      return structuredClone(record);
    });
  }

  async countSuccessfulRenames({ tenantId, since }) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT count(*)::int AS n FROM domains_subdomain_requests
          WHERE tenant_id = $1 AND kind = 'rename'
            AND status = 'succeeded' AND created_at >= $2`,
        [tenantId, since]);
      return rows[0]?.n ?? 0;
    });
  }
}

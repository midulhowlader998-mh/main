import { DomainsError } from "./errors.js";
import { DomainsService } from "./service.js";
import { DomainsStore } from "./store.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Domains over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresDomainsStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions }); // DomainsService
 * Requires migrations 0001 + 0002 applied.
 *
 * Honest scope: DomainsService is synchronous over in-memory Maps,
 * so this adapter is the durable layer beside it, NOT a drop-in
 * store: hydrate() loads a snapshot at boot and the write methods
 * persist each record in the exact shapes the service produces.
 * Wiring every service mutation through to these writes is
 * host/coordinator work; nothing here claims the live service is
 * already database-backed, no DNS/SSL check happens here (statuses
 * are stored exactly as the service decided them), and no live
 * PostgreSQL has been exercised by the tests (recording fake pool).
 *
 * Isolation: slugs/custom domains/audit are FORCE RLS by text
 * tenant_id (0002); tenant writes run through db.withTenant, while
 * tenantless tombstones (banned names), reserved names, kill-switch
 * and the whole-store hydrate run on the plain connection, which
 * must be the BYPASSRLS service role. Slug/domain tombstones are
 * never deleted here either: reuse bans must survive. The TXT token
 * itself never crosses this layer -- only its SHA-256 hash, and a
 * record carrying a plaintext token field is refused. Static
 * reserved names are seeded by 0001 and also live in reserved.js;
 * hydrate restores only dynamic (ops-added) names into the store.
 * Kill-switch history is not stored (current flags only, 0001).
 */

const SLUG_COLS =
  "slug, tenant_id, status, claimed_at, released_at, reuse_ban_until, created_at, updated_at";
const DOMAIN_COLS =
  "id, tenant_id, domain, status, token_hash, token_expires_at, " +
  "verified_at, verified_ever, last_checked_at, last_check_outcome, " +
  "attempts, ssl_status, ssl_reason, ssl_expires_at, ssl_issuer, " +
  "ssl_checked_at, routing_status, routing_evidence, created_at, " +
  "updated_at, removed_at, reuse_ban_until";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}

function toSlug(r) {
  return {
    slug: r.slug, tenantId: r.tenant_id ?? null, status: r.status,
    claimedAt: isoOpt(r.claimed_at), releasedAt: isoOpt(r.released_at),
    reuseBanUntil: isoOpt(r.reuse_ban_until),
  };
}
function toDomain(r) {
  return {
    id: r.id, tenantId: r.tenant_id, domain: r.domain, status: r.status,
    tokenHash: r.token_hash ?? null,
    tokenExpiresAt: isoOpt(r.token_expires_at),
    verifiedAt: isoOpt(r.verified_at), verifiedEver: r.verified_ever,
    lastCheckedAt: isoOpt(r.last_checked_at),
    lastCheckOutcome: r.last_check_outcome ?? null, attempts: r.attempts,
    sslStatus: r.ssl_status, sslReason: r.ssl_reason ?? null,
    sslExpiresAt: isoOpt(r.ssl_expires_at), sslIssuer: r.ssl_issuer ?? null,
    sslCheckedAt: isoOpt(r.ssl_checked_at),
    routingStatus: r.routing_status,
    routingEvidence: r.routing_evidence ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    removedAt: isoOpt(r.removed_at),
    reuseBanUntil: isoOpt(r.reuse_ban_until),
  };
}

function mapDbError(err) {
  if (err instanceof DomainsError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("one_active_per_tenant")) {
      return new DomainsError("TENANT_HAS_SLUG",
        "tenant already has an active slug; use renameSlug");
    }
    if (constraint.includes("one_live")) {
      return new DomainsError("DOMAIN_TAKEN", "domain is already claimed");
    }
    if (constraint.includes("domains_slugs")) {
      return new DomainsError("SLUG_TAKEN", "slug is already claimed");
    }
    return new DomainsError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresDomainsStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresDomainsStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #scoped(tenantId, fn) {
    if (tenantId && typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return this.db.transaction(fn);
  }

  /** Upsert a slug record (active/released/banned tombstone alike). */
  async upsertSlug(record, { at } = {}) {
    return this.#guard(() => this.#scoped(record.tenantId, async (tx) => {
      const now = at ?? new Date().toISOString();
      const { rows } = await tx.query(
        `INSERT INTO domains_slugs (${SLUG_COLS}) VALUES (${placeholders(8)}) ` +
          "ON CONFLICT (slug) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, " +
          "status = EXCLUDED.status, claimed_at = EXCLUDED.claimed_at, " +
          "released_at = EXCLUDED.released_at, " +
          "reuse_ban_until = EXCLUDED.reuse_ban_until, " +
          `updated_at = EXCLUDED.updated_at RETURNING ${SLUG_COLS}`,
        [record.slug, record.tenantId ?? null, record.status,
          record.claimedAt ?? null, record.releasedAt ?? null,
          record.reuseBanUntil ?? null, record.claimedAt ?? now, now]);
      return toSlug(rows[0]);
    }));
  }

  async upsertCustomDomain(record) {
    for (const field of ["token", "txtValue", "verificationToken"]) {
      if (field in record) {
        throw new DomainsError("VALIDATION_ERROR",
          `custom domains persist the token hash only; refusing plaintext field: ${field}`);
      }
    }
    return this.#guard(() => this.#scoped(record.tenantId, async (tx) => {
      const sets = DOMAIN_COLS.split(", ")
        .filter((col) => col !== "id" && col !== "created_at")
        .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
      const { rows } = await tx.query(
        `INSERT INTO domains_custom_domains (${DOMAIN_COLS}) ` +
          `VALUES (${placeholders(22)}) ON CONFLICT (id) DO UPDATE SET ${sets} ` +
          `RETURNING ${DOMAIN_COLS}`,
        [record.id, record.tenantId, record.domain, record.status,
          record.tokenHash ?? null, record.tokenExpiresAt ?? null,
          record.verifiedAt ?? null, Boolean(record.verifiedEver),
          record.lastCheckedAt ?? null, record.lastCheckOutcome ?? null,
          record.attempts, record.sslStatus, record.sslReason ?? null,
          record.sslExpiresAt ?? null, record.sslIssuer ?? null,
          record.sslCheckedAt ?? null, record.routingStatus,
          record.routingEvidence ?? null, record.createdAt,
          record.updatedAt, record.removedAt ?? null,
          record.reuseBanUntil ?? null]);
      return toDomain(rows[0]);
    }));
  }

  /** Persist one ops-added reserved name (static seeds live in 0001). */
  async upsertReservedName(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO domains_reserved_names (name, category, added_by, reason, created_at) " +
          "VALUES ($1,'ops',$2,$3,$4) ON CONFLICT (name) DO UPDATE SET " +
          "added_by = EXCLUDED.added_by, reason = EXCLUDED.reason",
        [record.name, record.addedBy, record.reason, record.addedAt]);
      return structuredClone(record);
    });
  }

  async insertAudit(entry) {
    return this.#guard(() => this.#scoped(entry.tenantId, async (tx) => {
      await tx.query(
        "INSERT INTO domains_audit_log (id, actor_id, tenant_id, action, entity, entity_id, detail, created_at) " +
          `VALUES (${placeholders(8)}) ON CONFLICT (id) DO NOTHING`,
        [entry.id, entry.actorId ?? null, entry.tenantId ?? null,
          entry.action, entry.entity, entry.entityId,
          JSON.stringify(entry.detail ?? {}), entry.at]);
    }));
  }

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO domains_kill_switch (flag, enabled, changed_by, reason, changed_at) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (flag) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, " +
          "reason = EXCLUDED.reason, changed_at = EXCLUDED.changed_at",
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const slugs = await this.db.query(
        `SELECT ${SLUG_COLS} FROM domains_slugs ORDER BY slug`);
      const domains = await this.db.query(
        `SELECT ${DOMAIN_COLS} FROM domains_custom_domains ORDER BY created_at, id`);
      const reserved = await this.db.query(
        "SELECT name, added_by, reason, created_at FROM domains_reserved_names " +
          "WHERE category = 'ops' AND added_by IS NOT NULL ORDER BY name");
      const audit = await this.db.query(
        "SELECT id, actor_id, tenant_id, action, entity, entity_id, detail, created_at " +
          "FROM domains_audit_log ORDER BY created_at, id");
      const killSwitch = await this.db.query(
        "SELECT flag, enabled FROM domains_kill_switch");
      return {
        slugs: slugs.rows.map(toSlug),
        customDomains: domains.rows.map(toDomain),
        dynamicReserved: reserved.rows.map((r) => ({
          name: r.name, addedBy: r.added_by, reason: r.reason,
          addedAt: iso(r.created_at),
        })),
        audit: audit.rows.map((r) => ({
          id: r.id, at: iso(r.created_at), actorId: r.actor_id ?? null,
          tenantId: r.tenant_id ?? null, action: r.action,
          entity: r.entity, entityId: r.entity_id,
          detail: structuredClone(r.detail ?? {}),
        })),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.flag, r.enabled])),
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const store = new DomainsStore();
    for (const slug of snapshot.slugs) store.slugs.set(slug.slug, slug);
    for (const domain of snapshot.customDomains) {
      store.customDomains.set(domain.id, domain);
    }
    for (const reserved of snapshot.dynamicReserved) {
      store.dynamicReserved.set(reserved.name, reserved);
    }
    store.audit = snapshot.audit;
    const killSwitch = serviceOptions.killSwitch ?? new KillSwitch();
    for (const [flag, value] of Object.entries(snapshot.killSwitchFlags)) {
      if (flag in killSwitch.flags) killSwitch.flags[flag] = value;
    }
    const service = new DomainsService({ ...serviceOptions, store, killSwitch });
    const suffix = (id) => Number(/_(\d+)$/.exec(id)?.[1] ?? 0);
    service.seq = Math.max(0,
      ...snapshot.customDomains.map((d) => suffix(d.id)),
      ...snapshot.audit.map((a) => suffix(a.id)));
    return service;
  }
}

export function createPostgresDomainsStore(db) {
  return new PostgresDomainsStore(db);
}

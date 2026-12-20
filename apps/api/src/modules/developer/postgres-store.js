import { DeveloperError } from "./errors.js";
import { DeveloperRegistry } from "./registry.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Developer over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresDeveloperStore(createPostgresAdapter({ env }));
 *   const registry = await pg.hydrate({ registryOptions });
 * Requires migration 0001 applied.
 *
 * Honest scope: DeveloperRegistry is synchronous over in-memory Maps,
 * so this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot and the write methods persist
 * each record in the exact shapes the registry produces. Wiring every
 * registry mutation through to these writes (or making the registry
 * async) is host/coordinator work; nothing here claims the live
 * registry is already database-backed, and no live PostgreSQL has
 * been exercised by the tests (recording fake pool).
 *
 * Isolation: platform-level marketplace, no tenant_id and no RLS in
 * 0001, so this adapter must only run on the service connection,
 * never a user-facing one. Versions are immutable (0001 trigger):
 * insertVersion is insert-only and the state methods move status
 * conditionally along submitted -> approved|rejected -> published ->
 * yanked, so a racing writer loses with INVALID_TRANSITION instead of
 * resurrecting a yanked/rejected version. API keys persist only the
 * SHA-256 hash + prefix from api-keys.js; the raw key never reaches
 * this layer. The in-memory key record carries no id/owner, so
 * insertApiKey takes both explicitly (0001 header contract).
 *
 * Money: price_amount_minor is BIGINT (pg returns strings); converted
 * with a safe-integer check, never rounded silently.
 */

const DEV_COLS = "id, name, email, created_at";
const LISTING_COLS = "slug, kind, owner_id, current_version, created_at, updated_at";
const VERSION_COLS =
  "slug, kind, version, status, manifest, submitted_at, " +
  "review_reviewer_id, review_decision, review_reason, reviewed_at, " +
  "yanked_by, yank_reason, yanked_at";
const KEY_COLS =
  "id, developer_id, prefix, key_hash, scopes, created_at, expires_at, revoked_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`developer ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function toDeveloper(r) {
  return { id: r.id, name: r.name, email: r.email, createdAt: iso(r.created_at) };
}
function toVersionRecord(r) {
  return {
    manifest: structuredClone(r.manifest),
    status: r.status,
    submittedAt: iso(r.submitted_at),
    review: r.review_decision === null || r.review_decision === undefined
      ? null
      : {
          reviewerId: r.review_reviewer_id,
          decision: r.review_decision,
          reason: r.review_reason ?? null,
          at: iso(r.reviewed_at),
        },
    ...(r.status === "yanked"
      ? { yank: { by: r.yanked_by, reason: r.yank_reason, at: iso(r.yanked_at) } }
      : {}),
  };
}
function toApiKey(r) {
  return {
    id: r.id, developerId: r.developer_id, prefix: r.prefix,
    keyHash: r.key_hash, scopes: [...(r.scopes ?? [])],
    createdAt: iso(r.created_at), expiresAt: isoOpt(r.expires_at),
    revokedAt: isoOpt(r.revoked_at),
  };
}

function mapDbError(err) {
  if (err instanceof DeveloperError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("developer_developers")) {
      return new DeveloperError("DUPLICATE_DEVELOPER", "developer exists");
    }
    if (constraint.includes("developer_listings")) {
      return new DeveloperError("DUPLICATE_SLUG", "slug taken");
    }
    if (constraint.includes("developer_listing_versions")) {
      return new DeveloperError("VERSION_IMMUTABLE", "version already exists");
    }
    return new DeveloperError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresDeveloperStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresDeveloperStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  // ---- developers ----

  /** Insert-only: a duplicate id is DUPLICATE_DEVELOPER, never an overwrite. */
  async insertDeveloper(dev) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `INSERT INTO developer_developers (${DEV_COLS}) ` +
          `VALUES (${placeholders(4)}) RETURNING ${DEV_COLS}`,
        [dev.id, dev.name, dev.email, dev.createdAt]);
      return toDeveloper(rows[0]);
    });
  }

  async getDeveloper(id) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${DEV_COLS} FROM developer_developers WHERE id = $1`, [id]);
      return rows.length ? toDeveloper(rows[0]) : null;
    });
  }

  // ---- listings + versions ----

  /**
   * Create a listing with its first submitted version, atomically.
   * `record` is the registry's version record ({ manifest, status,
   * submittedAt, review }); only a fresh submitted record is accepted,
   * matching createListing.
   */
  async createListing(ownerId, record) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const m = record.manifest;
      await tx.query(
        "INSERT INTO developer_listings (slug, kind, owner_id, current_version) " +
          "VALUES ($1,$2,$3,NULL)",
        [m.slug, m.kind, ownerId]);
      await this.#insertVersion(tx, record);
      return { slug: m.slug, kind: m.kind, ownerId, currentVersion: null };
    }));
  }

  async #insertVersion(tx, record) {
    const m = record.manifest;
    if (record.status !== "submitted" || record.review) {
      throw new DeveloperError("INVALID_TRANSITION",
        "only a fresh submitted version can be inserted; review/publish/yank move it afterwards");
    }
    await tx.query(
      "INSERT INTO developer_listing_versions (slug, kind, version, status, " +
        "manifest, name, entry, permissions, network_hosts, " +
        "price_amount_minor, price_currency, min_platform_version, submitted_at) " +
        `VALUES (${placeholders(13)})`,
      [m.slug, m.kind, m.version, "submitted", JSON.stringify(m), m.name,
        m.entry, m.permissions ?? [], m.networkHosts ?? [],
        m.price ? bigint(m.price.amountMinor, "price.amountMinor") : null,
        m.price ? m.price.currency : null,
        m.minPlatformVersion ?? null, record.submittedAt]);
  }

  /** Insert-only (versions are immutable); duplicate is VERSION_IMMUTABLE. */
  async insertVersion(record) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      await this.#insertVersion(tx, record);
      return structuredClone(record);
    }));
  }

  /** Conditional submitted -> approved|rejected; the 0001 trigger also refuses self-review. */
  async reviewVersion(slug, version, review) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE developer_listing_versions SET status = $3, " +
          "review_reviewer_id = $4, review_decision = $3, " +
          "review_reason = $5, reviewed_at = $6 " +
          "WHERE slug = $1 AND version = $2 AND status = 'submitted' " +
          `RETURNING ${VERSION_COLS}`,
        [slug, version, review.decision, review.reviewerId,
          review.reason ?? null, review.at]);
      if (!rows.length) {
        throw new DeveloperError("INVALID_TRANSITION",
          `cannot review ${slug}@${version}: not in submitted status`);
      }
      return toVersionRecord(rows[0]);
    });
  }

  /**
   * approved -> published + publication row + current_version, one
   * transaction, so publishedHistory and currentVersion never diverge.
   */
  async publishVersion(slug, version, { actorId, at } = {}) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const { rows } = await tx.query(
        "UPDATE developer_listing_versions SET status = 'published' " +
          "WHERE slug = $1 AND version = $2 AND status = 'approved' " +
          `RETURNING ${VERSION_COLS}`,
        [slug, version]);
      if (!rows.length) {
        throw new DeveloperError("INVALID_TRANSITION",
          `only approved versions publish (${slug}@${version})`);
      }
      await tx.query(
        "INSERT INTO developer_listing_publications " +
          "(slug, version, action, actor_id, created_at) VALUES ($1,$2,'publish',$3,$4)",
        [slug, version, actorId, at ?? new Date().toISOString()]);
      await tx.query(
        "UPDATE developer_listings SET current_version = $2, updated_at = now() " +
          "WHERE slug = $1",
        [slug, version]);
      return toVersionRecord(rows[0]);
    }));
  }

  /** Rollback to a still-published version: publication row + current_version. */
  async rollbackListing(slug, toVersion, { actorId, at } = {}) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const { rows } = await tx.query(
        "SELECT status FROM developer_listing_versions " +
          "WHERE slug = $1 AND version = $2",
        [slug, toVersion]);
      if (!rows.length || rows[0].status !== "published") {
        throw new DeveloperError("INVALID_TRANSITION",
          "rollback target must be a published (not yanked) version");
      }
      await tx.query(
        "INSERT INTO developer_listing_publications " +
          "(slug, version, action, actor_id, created_at) VALUES ($1,$2,'rollback',$3,$4)",
        [slug, toVersion, actorId, at ?? new Date().toISOString()]);
      await tx.query(
        "UPDATE developer_listings SET current_version = $2, updated_at = now() " +
          "WHERE slug = $1",
        [slug, toVersion]);
      return { slug, currentVersion: toVersion };
    }));
  }

  /**
   * published -> yanked; when the yanked version was current, fall
   * back to the newest publication still published (registry rule),
   * computed inside the same transaction.
   */
  async yankVersion(slug, version, yank) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const { rows } = await tx.query(
        "UPDATE developer_listing_versions SET status = 'yanked', " +
          "yanked_by = $3, yank_reason = $4, yanked_at = $5 " +
          "WHERE slug = $1 AND version = $2 AND status = 'published' " +
          `RETURNING ${VERSION_COLS}`,
        [slug, version, yank.by, yank.reason, yank.at]);
      if (!rows.length) {
        throw new DeveloperError("INVALID_TRANSITION",
          "only a published version can be yanked");
      }
      const listing = await tx.query(
        "SELECT current_version FROM developer_listings WHERE slug = $1",
        [slug]);
      let currentVersion = listing.rows[0]?.current_version ?? null;
      if (currentVersion === version) {
        const fallback = await tx.query(
          "SELECT p.version FROM developer_listing_publications p " +
            "JOIN developer_listing_versions v " +
            "ON v.slug = p.slug AND v.version = p.version " +
            "WHERE p.slug = $1 AND v.status = 'published' " +
            "ORDER BY p.seq DESC LIMIT 1",
          [slug]);
        currentVersion = fallback.rows[0]?.version ?? null;
        await tx.query(
          "UPDATE developer_listings SET current_version = $2, updated_at = now() " +
            "WHERE slug = $1",
          [slug, currentVersion]);
      }
      return { ...toVersionRecord(rows[0]), currentVersion };
    }));
  }

  // ---- API keys (hash only; raw key never reaches this layer) ----

  async insertApiKey(developerId, id, record) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `INSERT INTO developer_api_keys (${KEY_COLS}) ` +
          `VALUES (${placeholders(8)}) RETURNING ${KEY_COLS}`,
        [id, developerId, record.prefix, record.keyHash,
          record.scopes ?? [], record.createdAt,
          record.expiresAt ?? null, record.revokedAt ?? null]);
      return toApiKey(rows[0]);
    });
  }

  /** Lookup by hash for verifyApiKey; null when unknown. */
  async findApiKeyByHash(keyHash) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${KEY_COLS} FROM developer_api_keys WHERE key_hash = $1`,
        [keyHash]);
      return rows.length ? toApiKey(rows[0]) : null;
    });
  }

  /** Conditional revoke; already-revoked returns the row unchanged. */
  async revokeApiKey(id, at) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE developer_api_keys SET revoked_at = $2 " +
          `WHERE id = $1 AND revoked_at IS NULL RETURNING ${KEY_COLS}`,
        [id, at ?? new Date().toISOString()]);
      if (rows.length) return toApiKey(rows[0]);
      const existing = await this.db.query(
        `SELECT ${KEY_COLS} FROM developer_api_keys WHERE id = $1`, [id]);
      if (!existing.rows.length) {
        throw new DeveloperError("NOT_FOUND", `no api key: ${id}`);
      }
      return toApiKey(existing.rows[0]);
    });
  }

  async listApiKeys(developerId) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${KEY_COLS} FROM developer_api_keys WHERE developer_id = $1 ` +
          "ORDER BY created_at, id",
        [developerId]);
      return rows.map(toApiKey);
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  // ---- kill switch (0002; deny-all RLS, service connection only) ----

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO developer_kill_switch_history " +
          "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  async loadKillSwitchHistory() {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM developer_kill_switch_history ORDER BY id");
      return rows.map((r) => ({
        flag: r.flag, value: r.value, by: r.actor_id,
        reason: r.reason ?? null,
        at: r.created_at instanceof Date
          ? r.created_at.toISOString() : String(r.created_at),
      }));
    });
  }

  /** KillSwitch with persisted flags replayed (latest per flag wins). */
  async hydrateKillSwitch() {
    const killSwitch = new KillSwitch();
    killSwitch.restoreHistory(await this.loadKillSwitchHistory());
    return killSwitch;
  }

  async loadSnapshot() {
    return this.#guard(async () => {
      const developers = await this.db.query(
        `SELECT ${DEV_COLS} FROM developer_developers ORDER BY created_at, id`);
      const listings = await this.db.query(
        `SELECT ${LISTING_COLS} FROM developer_listings ORDER BY created_at, slug`);
      const versions = await this.db.query(
        `SELECT ${VERSION_COLS} FROM developer_listing_versions ` +
          "ORDER BY slug, submitted_at, version");
      const publications = await this.db.query(
        "SELECT slug, version FROM developer_listing_publications ORDER BY seq");
      const apiKeys = await this.db.query(
        `SELECT ${KEY_COLS} FROM developer_api_keys ORDER BY created_at, id`);
      return {
        developers: developers.rows.map(toDeveloper),
        listings: listings.rows.map((r) => ({
          slug: r.slug, kind: r.kind, ownerId: r.owner_id,
          currentVersion: r.current_version ?? null,
          publishedHistory: publications.rows
            .filter((p) => p.slug === r.slug).map((p) => p.version),
          versions: versions.rows.filter((v) => v.slug === r.slug)
            .map((v) => ({ version: v.version, record: toVersionRecord(v) })),
        })),
        apiKeys: apiKeys.rows.map(toApiKey),
      };
    });
  }

  async hydrate({ registryOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const killSwitch = registryOptions.killSwitch ??
      await this.hydrateKillSwitch();
    const registry = new DeveloperRegistry({ ...registryOptions, killSwitch });
    for (const dev of snapshot.developers) registry.developers.set(dev.id, dev);
    for (const listing of snapshot.listings) {
      registry.listings.set(listing.slug, {
        slug: listing.slug, kind: listing.kind, ownerId: listing.ownerId,
        currentVersion: listing.currentVersion,
        publishedHistory: [...listing.publishedHistory],
        versions: new Map(listing.versions.map((v) => [v.version, v.record])),
      });
    }
    return registry;
  }
}

export function createPostgresDeveloperStore(db) {
  return new PostgresDeveloperStore(db);
}

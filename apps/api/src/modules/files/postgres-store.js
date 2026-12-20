import { FilesError } from "./errors.js";
import { KillSwitch, KILL_SWITCH_FLAGS } from "./kill-switch.js";
import { Quota } from "./quota.js";
import { Store } from "./store.js";

/**
 * PostgreSQL persistence for Files over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresFilesStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate(tenantId);        // Store
 *   const quota = await pg.hydrateQuota(tenantId);   // Quota
 *   const links = new SignedLinks({ secret });
 *   await pg.hydrateSignedLinks(tenantId, links);
 *   const service = new FilesService({ store, quota, signedLinks: links,
 *     killSwitch: await pg.loadKillSwitch() });
 * Requires migrations 0001 + 0002 + 0003 + 0004 applied (0003 is
 * the SEC-17 owner-scoped idempotency index; 0004 records issued
 * signed links so revoke-all-per-file and download caps survive a
 * restart).
 *
 * Honest scope: FilesService is synchronous over the in-memory
 * Store/Quota/SignedLinks, so this adapter is the durable layer
 * beside it, NOT a drop-in store: hydrate loads one tenant's
 * metadata and the write methods persist each record in the exact
 * shapes the service produces. File BYTES never touch this layer
 * (host object storage under storageKey, as in 0001); nothing here
 * claims a file is stored, scanned clean, or byte-deleted. Wiring
 * every service mutation through to these writes is
 * host/coordinator work; no live PostgreSQL has been exercised by
 * the tests (recording fake pool).
 *
 * Race-prone transitions are conditional in SQL: upload initiation
 * is idempotent per SEC-17 scope (tenant + owner + key) and
 * returns the original file on replay; quota reservation is a
 * single conditional update against the tenant's limits, so
 * parallel initiations cannot oversubscribe; signed-link
 * redemption increments downloads_used only while under the cap
 * and unrevoked; scan verdicts require scanner + scanned_at in
 * the schema (0001), so no row can claim a verdict nobody produced.
 *
 * Isolation: files_* tenant tables are FORCE RLS on app.tenant_id
 * (0002/0004), so tenant operations run through
 * db.withTenant(tenantId, ...) when the adapter provides it AND
 * filter tenant_id in SQL. files_kill_switches is read-only for
 * the app role and files_audit_log platform rows (tenant_id NULL)
 * are service-role only (0002): those writes need the BYPASSRLS
 * service connection. storageKey/declarationHash are server state
 * and are stored whole; stripping them from views stays in
 * FilesService.
 */

const FILE_COLS =
  "id, tenant_id, owner_id, visibility, filename, extension, content_type, " +
  "category, size_bytes, sha256, storage_key, status, scan_status, scanner, " +
  "scanned_at, scan_detail, declaration_hash, idempotency_key, " +
  "upload_expires_at, completed_at, created_at, updated_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`files ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function toFile(r) {
  return {
    id: r.id, tenantId: r.tenant_id, ownerId: r.owner_id,
    visibility: r.visibility, filename: r.filename,
    extension: r.extension, contentType: r.content_type,
    category: r.category, sizeBytes: bigint(r.size_bytes, "size_bytes"),
    sha256: r.sha256 ?? null, storageKey: r.storage_key,
    status: r.status, scanStatus: r.scan_status,
    scanner: r.scanner ?? null, scannedAt: isoOpt(r.scanned_at),
    scanDetail: r.scan_detail ?? null,
    declarationHash: r.declaration_hash,
    uploadExpiresAt: iso(r.upload_expires_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    completedAt: isoOpt(r.completed_at),
  };
}
function fileParams(f, idempotencyKey) {
  return [f.id, f.tenantId, f.ownerId, f.visibility, f.filename,
    f.extension, f.contentType, f.category, f.sizeBytes, f.sha256 ?? null,
    f.storageKey, f.status, f.scanStatus, f.scanner ?? null,
    f.scannedAt ?? null, f.scanDetail ?? null, f.declarationHash,
    idempotencyKey ?? null, f.uploadExpiresAt, f.completedAt ?? null,
    f.createdAt, f.updatedAt];
}

function pgCause(err) { return err?.cause ?? err; }
function mapDbError(err) {
  if (err instanceof FilesError) return err;
  const cause = pgCause(err);
  if (cause?.code !== "23505") return null;
  const constraint = String(cause.constraint ?? "");
  if (constraint.includes("storage_key")) {
    return new FilesError("CONFLICT",
      "storage key already exists", { statusCode: 409 });
  }
  return new FilesError("CONFLICT",
    `duplicate record (${constraint || "unique constraint"})`, { statusCode: 409 });
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresFilesStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresFilesStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #scoped(tenantId, fn) {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }
  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  // ---- files ----

  /**
   * Insert a pending-upload file record. SEC-17 idempotent replay
   * (same tenant + owner + key) inserts nothing and returns the
   * original file with created=false; the caller compares
   * declarationHash to distinguish replay from IDEMPOTENCY_CONFLICT,
   * exactly as initiateUpload does in memory. The idempotency key
   * is not part of the file record, so it is passed explicitly.
   */
  async insertFile(file, { idempotencyKey = null } = {}) {
    return this.#scoped(file.tenantId, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO files_files (${FILE_COLS}) VALUES (${placeholders(22)}) ` +
          "ON CONFLICT (tenant_id, owner_id, idempotency_key) " +
          "WHERE idempotency_key IS NOT NULL DO NOTHING " +
          `RETURNING ${FILE_COLS}`,
        fileParams(file, idempotencyKey));
      if (inserted.rows.length) {
        return { file: toFile(inserted.rows[0]), created: true };
      }
      const existing = await tx.query(
        `SELECT ${FILE_COLS} FROM files_files WHERE tenant_id = $1 ` +
          "AND owner_id = $2 AND idempotency_key = $3",
        [file.tenantId, file.ownerId, idempotencyKey]);
      return { file: toFile(existing.rows[0]), created: false };
    });
  }

  /** Persist file mutations (complete/abort/expire/scan/delete tombstone). */
  async saveFile(file) {
    // Renumber without idempotency_key: the key is write-once at
    // insert and packages/db refuses placeholder gaps.
    const cols = FILE_COLS.split(", ");
    const params = fileParams(file, null)
      .filter((_, i) => cols[i] !== "idempotency_key");
    const sets = cols.slice(2)
      .filter((col) => col !== "idempotency_key")
      .map((col, i) => `${col} = $${i + 3}`).join(", ");
    const { rows } = await this.#scoped(file.tenantId, (q) => q.query(
      `UPDATE files_files SET ${sets} WHERE tenant_id = $2 AND id = $1 RETURNING id`,
      params));
    if (!rows.length) {
      throw new FilesError("FILE_NOT_FOUND", "file not found", { statusCode: 404 });
    }
    return structuredClone(file);
  }

  async getFile(tenantId, fileId) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      `SELECT ${FILE_COLS} FROM files_files WHERE tenant_id = $1 AND id = $2`,
      [tenantId, fileId]));
    return rows.length ? toFile(rows[0]) : null;
  }

  async listFiles(tenantId, { status = null, ownerId = null, limit = 200 } = {}) {
    const params = [tenantId];
    let where = "tenant_id = $1 AND status <> 'deleted'";
    if (status) { params.push(status); where += ` AND status = $${params.length}`; }
    if (ownerId) { params.push(ownerId); where += ` AND owner_id = $${params.length}`; }
    params.push(limit);
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      `SELECT ${FILE_COLS} FROM files_files WHERE ${where} ` +
        `ORDER BY created_at, id LIMIT $${params.length}`,
      params));
    return rows.map(toFile);
  }

  // ---- quota (conditional reservation; see header) ----

  /**
   * Reserve quota for a pending upload in one conditional update:
   * the row is created on first use, then reserved/file/pending
   * counters only move while every limit still holds. Returns
   * { ok, usage } in quota.js shape; ok=false names the exceeded
   * limit without having reserved anything.
   */
  async reserveQuota(tenantId, bytes, limits, at = null) {
    return this.#scoped(tenantId, async (tx) => {
      await tx.query(
        "INSERT INTO files_quota_usage (tenant_id, limits) VALUES ($1,$2::jsonb) " +
          "ON CONFLICT (tenant_id) DO NOTHING",
        [tenantId, JSON.stringify(limits)]);
      const { rows } = await tx.query(
        "UPDATE files_quota_usage SET reserved_bytes = reserved_bytes + $2, " +
          "file_count = file_count + 1, pending_count = pending_count + 1, " +
          "updated_at = COALESCE($6::timestamptz, now()) " +
          "WHERE tenant_id = $1 AND pending_count + 1 <= $3 " +
          "AND file_count + 1 <= $4 " +
          "AND reserved_bytes + stored_bytes + $2 <= $5 " +
          "RETURNING reserved_bytes, stored_bytes, file_count, pending_count, limits",
        [tenantId, bytes, limits.maxPendingUploads, limits.maxFiles,
          limits.maxStorageBytes, at]);
      if (rows.length) return { ok: true, usage: this.#usage(rows[0], limits) };
      const current = await tx.query(
        "SELECT reserved_bytes, stored_bytes, file_count, pending_count, limits " +
          "FROM files_quota_usage WHERE tenant_id = $1",
        [tenantId]);
      const usage = this.#usage(current.rows[0], limits);
      const exceeded = usage.pendingCount + 1 > limits.maxPendingUploads
        ? "pendingUploads"
        : usage.fileCount + 1 > limits.maxFiles ? "files" : "storageBytes";
      return { ok: false, exceeded, usage };
    });
  }

  #usage(r, limits) {
    const reservedBytes = bigint(r.reserved_bytes, "reserved_bytes");
    const storedBytes = bigint(r.stored_bytes, "stored_bytes");
    const effectiveLimits = limits ?? json(r.limits) ?? {};
    return {
      reservedBytes, storedBytes,
      fileCount: r.file_count, pendingCount: r.pending_count,
      usedBytes: reservedBytes + storedBytes,
      limits: effectiveLimits,
      remainingBytes: Math.max(0,
        (effectiveLimits.maxStorageBytes ?? 0) - reservedBytes - storedBytes),
    };
  }

  /** Persist quota counters/limits wholesale (commit/release/setLimits). */
  async saveQuotaUsage(tenantId, usage, limits, at = null) {
    await this.#scoped(tenantId, (q) => q.query(
      "INSERT INTO files_quota_usage (tenant_id, reserved_bytes, stored_bytes, " +
        "file_count, pending_count, limits, updated_at) " +
        "VALUES ($1,$2,$3,$4,$5,$6::jsonb,COALESCE($7::timestamptz, now())) " +
        "ON CONFLICT (tenant_id) DO UPDATE SET reserved_bytes = EXCLUDED.reserved_bytes, " +
        "stored_bytes = EXCLUDED.stored_bytes, file_count = EXCLUDED.file_count, " +
        "pending_count = EXCLUDED.pending_count, limits = EXCLUDED.limits, " +
        "updated_at = EXCLUDED.updated_at",
      [tenantId, usage.reservedBytes, usage.storedBytes, usage.fileCount,
        usage.pendingCount, JSON.stringify(limits), at]));
  }

  async loadQuotaUsage(tenantId) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "SELECT reserved_bytes, stored_bytes, file_count, pending_count, limits " +
        "FROM files_quota_usage WHERE tenant_id = $1",
      [tenantId]));
    if (!rows.length) return null;
    const limits = json(rows[0].limits) ?? {};
    return {
      usage: {
        reservedBytes: bigint(rows[0].reserved_bytes, "reserved_bytes"),
        storedBytes: bigint(rows[0].stored_bytes, "stored_bytes"),
        fileCount: rows[0].file_count, pendingCount: rows[0].pending_count,
      },
      limits: Object.keys(limits).length ? limits : null,
    };
  }

  /** Quota instance with this tenant's counters (and limit override). */
  async hydrateQuota(tenantId, quota = new Quota()) {
    const loaded = await this.loadQuotaUsage(tenantId);
    if (loaded) {
      quota.usage.set(tenantId, loaded.usage);
      if (loaded.limits) {
        quota.overrides.set(tenantId, { ...quota.defaults, ...loaded.limits });
      }
    }
    return quota;
  }

  // ---- signed links (issued / revoked / redeemed) ----

  /** Record an issued link's metadata (never the token or secret). */
  async recordIssuedLink({ jti, tenantId, fileId, purpose, maxDownloads = null, expiresAt }) {
    await this.#scoped(tenantId, (q) => q.query(
      "INSERT INTO files_issued_links (jti, tenant_id, file_id, purpose, " +
        "max_downloads, expires_at) VALUES ($1,$2,$3,$4,$5,$6) " +
        "ON CONFLICT (jti) DO NOTHING",
      [jti, tenantId, fileId, purpose, maxDownloads, expiresAt]));
  }

  async revokeLink(tenantId, { jti, fileId, revokedBy = null, at = null }) {
    await this.#scoped(tenantId, (q) => q.query(
      "INSERT INTO files_link_revocations (jti, tenant_id, file_id, revoked_by, revoked_at) " +
        "VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, now())) " +
        "ON CONFLICT (jti) DO NOTHING",
      [jti, tenantId, fileId, revokedBy, at]));
    return { jti, revoked: true };
  }

  /** Revoke every issued link for a file, incl. pre-restart ones (0004). */
  async revokeAllLinksForFile(tenantId, fileId, { revokedBy = null, at = null } = {}) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "INSERT INTO files_link_revocations (jti, tenant_id, file_id, revoked_by, revoked_at) " +
        "SELECT jti, tenant_id, file_id, $3, COALESCE($4::timestamptz, now()) " +
        "FROM files_issued_links WHERE tenant_id = $1 AND file_id = $2 " +
        "ON CONFLICT (jti) DO NOTHING RETURNING jti",
      [tenantId, fileId, revokedBy, at]));
    return { fileId, revokedCount: rows.length };
  }

  /**
   * Consume one redemption atomically: increments only while the
   * link is unrevoked and under its download cap. Returns
   * { downloadsUsed, downloadsRemaining } in SignedLinks.consume
   * shape, or null when the cap is reached / link revoked (caller
   * maps to LINK_DOWNLOAD_LIMIT / LINK_REVOKED after re-checking).
   */
  async consumeLink(tenantId, { jti, fileId, maxDownloads = null, at = null }) {
    return this.#scoped(tenantId, async (tx) => {
      const { rows } = await tx.query(
        "INSERT INTO files_link_redemptions (jti, tenant_id, file_id, downloads_used, last_used_at) " +
          "SELECT $1,$2,$3,1,COALESCE($5::timestamptz, now()) " +
          "WHERE NOT EXISTS (SELECT 1 FROM files_link_revocations WHERE jti = $1) " +
          "ON CONFLICT (jti) DO UPDATE SET " +
          "downloads_used = files_link_redemptions.downloads_used + 1, " +
          "last_used_at = EXCLUDED.last_used_at " +
          "WHERE $4::integer IS NULL OR files_link_redemptions.downloads_used < $4 " +
          "RETURNING downloads_used",
        [jti, tenantId, fileId, maxDownloads, at]);
      if (!rows.length) return null;
      const downloadsUsed = rows[0].downloads_used;
      return {
        downloadsUsed,
        downloadsRemaining: maxDownloads == null
          ? null : maxDownloads - downloadsUsed,
      };
    });
  }

  /**
   * Restore a SignedLinks instance's revocation/redemption/byFile
   * state for one tenant. Revoked values are epoch seconds (the
   * sweep clock), matching SignedLinks.revoke.
   */
  async hydrateSignedLinks(tenantId, links) {
    const data = await this.#scoped(tenantId, async (q) => {
      const issued = await q.query(
        "SELECT jti, file_id FROM files_issued_links WHERE tenant_id = $1",
        [tenantId]);
      const revoked = await q.query(
        "SELECT jti, revoked_at FROM files_link_revocations WHERE tenant_id = $1",
        [tenantId]);
      const redemptions = await q.query(
        "SELECT jti, downloads_used FROM files_link_redemptions WHERE tenant_id = $1",
        [tenantId]);
      return { issued: issued.rows, revoked: revoked.rows, redemptions: redemptions.rows };
    });
    for (const r of data.issued) {
      if (!links.byFile.has(r.file_id)) links.byFile.set(r.file_id, new Set());
      links.byFile.get(r.file_id).add(r.jti);
    }
    for (const r of data.revoked) {
      links.revoked.set(r.jti, Math.floor(Date.parse(iso(r.revoked_at)) / 1000));
    }
    for (const r of data.redemptions) links.redemptions.set(r.jti, r.downloads_used);
    return links;
  }

  // ---- audit log ----

  async appendAudit(entry) {
    const run = (q) => q.query(
      "INSERT INTO files_audit_log (actor, action, tenant_id, file_id, detail, created_at) " +
        "VALUES ($1,$2,$3,$4,$5::jsonb,$6)",
      [entry.actor ?? null, entry.action, entry.tenantId ?? null,
        entry.fileId ?? null, JSON.stringify(entry.detail ?? {}), entry.at]);
    if (entry.tenantId) await this.#scoped(entry.tenantId, run);
    else await this.#guard(() => run(this.db));
  }

  async listAudit(tenantId, limit = 1000) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "SELECT actor, action, tenant_id, file_id, detail, created_at " +
        "FROM files_audit_log WHERE tenant_id = $1 ORDER BY id LIMIT $2",
      [tenantId, limit]));
    return rows.map((r) => ({
      at: iso(r.created_at), actor: r.actor ?? null, action: r.action,
      tenantId: r.tenant_id, fileId: r.file_id ?? null,
      detail: json(r.detail) ?? {},
    }));
  }

  // ---- kill switches (service connection for writes; see header) ----

  async loadKillSwitch() {
    const { rows } = await this.#guard(() => this.db.query(
      "SELECT scope, enabled FROM files_kill_switches"));
    const flags = {};
    for (const r of rows) {
      if (KILL_SWITCH_FLAGS.includes(r.scope)) flags[r.scope] = r.enabled;
    }
    return new KillSwitch({ flags });
  }

  async setKillSwitch(flag, value, { by, reason = null, at = null } = {}) {
    if (!KILL_SWITCH_FLAGS.includes(flag)) {
      throw new FilesError("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    }
    if (!by) throw new FilesError("ACTOR_REQUIRED", "kill-switch change requires an actor (by)");
    if (!value && !reason) {
      throw new FilesError("REASON_REQUIRED", "disabling requires a reason");
    }
    await this.#guard(() => this.db.query(
      "INSERT INTO files_kill_switches (scope, enabled, updated_by, reason, updated_at) " +
        "VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, now())) " +
        "ON CONFLICT (scope) DO UPDATE SET enabled = EXCLUDED.enabled, " +
        "updated_by = EXCLUDED.updated_by, reason = EXCLUDED.reason, " +
        "updated_at = EXCLUDED.updated_at",
      [flag, Boolean(value), by, reason, at]));
    return { flag, value: Boolean(value), by, reason, at };
  }

  // ---- snapshot / hydrate (one tenant) ----

  async loadSnapshot(tenantId) {
    const data = await this.#scoped(tenantId, async (q) => {
      const files = await q.query(
        `SELECT ${FILE_COLS} FROM files_files WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      return {
        files: files.rows.map((r) => ({
          file: toFile(r), idempotencyKey: r.idempotency_key ?? null,
        })),
      };
    });
    const audit = await this.listAudit(tenantId, 100000);
    return { ...data, audit };
  }

  /**
   * Load one tenant into a Store ready for FilesService, rebuilding
   * the SEC-17 idempotency scope map from stored keys.
   */
  async hydrate(tenantId, store = new Store()) {
    const snapshot = await this.loadSnapshot(tenantId);
    for (const { file, idempotencyKey } of snapshot.files) {
      store.put(file);
      if (idempotencyKey) {
        store.idempotency.set(
          JSON.stringify([tenantId, `account:${file.ownerId}`,
            "upload.initiate", idempotencyKey]),
          file.id);
      }
    }
    store.audit.push(...snapshot.audit);
    return store;
  }
}

export function createPostgresFilesStore(db) {
  return new PostgresFilesStore(db);
}

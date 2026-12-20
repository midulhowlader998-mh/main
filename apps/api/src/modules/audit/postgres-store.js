import { AuditError } from "./errors.js";
import { genesisHash } from "./hash.js";
import { KillSwitch, KILL_SWITCH_FLAGS } from "./kill-switch.js";
import { AuditStore } from "./store.js";

/**
 * PostgreSQL persistence for Audit over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresAuditStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate(tenantId);   // AuditStore
 *   const service = new AuditService({ store, killSwitch: await pg.hydrateKillSwitch() });
 * Requires migrations 0001 + 0002 applied (FORCE RLS; kill-switch
 * history deny-all for the app role).
 *
 * Honest scope: AuditService is synchronous over the in-memory
 * AuditStore, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate(tenantId) loads one tenant's chain (via
 * AuditStore.load — hashes are NOT trusted on load, run verify()
 * after, exactly as the store contract says) and the write methods
 * persist each record in the exact shapes the service produces.
 * Wiring every service mutation through to these writes is
 * host/coordinator work; nothing here claims the live service is
 * already database-backed, and no live PostgreSQL has been
 * exercised by the tests (recording fake pool).
 *
 * Chain safety in SQL, not just code (0001): appends serialise per
 * tenant on an advisory lock, then re-check head seq/prevHash
 * inside the transaction before inserting — a forked append is
 * CHAIN_FORK, never stored. The (tenant, seq), (tenant, prev_hash)
 * and idempotency unique indexes are the backstop and map to the
 * same domain codes. UPDATE is trigger-refused; DELETE only runs
 * through purgePrefix, which sets app.audit_retention='on' inside
 * its transaction and anchors the chain in the same transaction —
 * a legal hold blocks it in the trigger as well as here. That
 * retention path needs the retention role named in 0001; on the
 * plain app role the purge fails closed in the trigger.
 *
 * Isolation: audit_entries/anchors/legal_holds are FORCE RLS on
 * app.tenant_id (0001), so tenant operations run through
 * db.withTenant(tenantId, ...) when the adapter provides it AND
 * filter tenant_id in SQL. audit_kill_switch_history is deny-all
 * for the app role (0002): history load/append only work on the
 * BYPASSRLS service connection. seq/purged_count are BIGINT,
 * returned by pg as strings; converted with a safe-integer check.
 */

const ENTRY_COLS =
  "tenant_id, seq, id, version, prev_hash, hash, actor_id, actor_type, " +
  "action, resource_type, resource_id, outcome, occurred_at, recorded_at, " +
  "metadata, changes, context, redacted_paths, idempotency_key";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`audit ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function toEntry(r) {
  return {
    version: r.version, tenantId: r.tenant_id, actorId: r.actor_id,
    actorType: r.actor_type, action: r.action,
    resourceType: r.resource_type, resourceId: r.resource_id ?? null,
    outcome: r.outcome, occurredAt: iso(r.occurred_at),
    metadata: json(r.metadata) ?? {},
    changes: r.changes === null || r.changes === undefined ? null : json(r.changes),
    context: json(r.context) ?? {},
    redactedPaths: [...(r.redacted_paths ?? [])],
    idempotencyKey: r.idempotency_key ?? null,
    id: r.id, seq: bigint(r.seq, "seq"), recordedAt: iso(r.recorded_at),
    prevHash: r.prev_hash, hash: r.hash,
  };
}
function entryParams(e) {
  return [e.tenantId, e.seq, e.id, e.version, e.prevHash, e.hash,
    e.actorId, e.actorType, e.action, e.resourceType, e.resourceId ?? null,
    e.outcome, e.occurredAt, e.recordedAt, JSON.stringify(e.metadata ?? {}),
    e.changes === null || e.changes === undefined
      ? null : JSON.stringify(e.changes),
    JSON.stringify(e.context ?? {}), [...(e.redactedPaths ?? [])],
    e.idempotencyKey ?? null];
}
function toAnchor(r) {
  if (!r) return null;
  return {
    throughSeq: bigint(r.through_seq, "through_seq"),
    throughHash: r.through_hash,
    purgedCount: bigint(r.purged_count, "purged_count"),
    purgedAt: iso(r.purged_at), purgedBy: r.purged_by,
    reason: r.reason, retentionDays: r.retention_days,
  };
}

function pgCause(err) { return err?.cause ?? err; }
function mapDbError(err) {
  if (err instanceof AuditError) return err;
  const cause = pgCause(err);
  if (cause?.code !== "23505") return null;
  const constraint = String(cause.constraint ?? "");
  if (constraint.includes("idempotency")) {
    return new AuditError("IDEMPOTENCY_CONFLICT",
      "idempotencyKey was already used with a different payload");
  }
  // (tenant, seq) PK or (tenant, prev_hash)/(tenant, hash) unique:
  // somebody else appended first — the chain forked, do not store.
  return new AuditError("CHAIN_FORK",
    `append does not follow the current head (${constraint || "unique constraint"})`);
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresAuditStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresAuditStore needs a packages/db adapter ({ query, transaction, withTenant })");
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

  async #head(q, tenantId) {
    const anchor = await q.query(
      "SELECT tenant_id, through_seq, through_hash, purged_count, purged_at, " +
        "purged_by, reason, retention_days FROM audit_anchors WHERE tenant_id = $1",
      [tenantId]);
    const last = await q.query(
      "SELECT seq, hash FROM audit_entries WHERE tenant_id = $1 " +
        "ORDER BY seq DESC LIMIT 1",
      [tenantId]);
    const count = await q.query(
      "SELECT count(*) AS n FROM audit_entries WHERE tenant_id = $1",
      [tenantId]);
    const anchorRow = anchor.rows[0] ?? null;
    if (last.rows.length) {
      return {
        seq: bigint(last.rows[0].seq, "seq"), hash: last.rows[0].hash,
        count: bigint(count.rows[0].n, "count"), anchor: toAnchor(anchorRow),
      };
    }
    return {
      seq: anchorRow ? bigint(anchorRow.through_seq, "through_seq") : 0,
      hash: anchorRow ? anchorRow.through_hash : genesisHash(tenantId),
      count: 0, anchor: toAnchor(anchorRow),
    };
  }

  /** Chain head in AuditStore.head shape (anchor-aware). */
  async head(tenantId) {
    return this.#scoped(tenantId, (q) => this.#head(q, tenantId));
  }

  /**
   * Append one entry. Serialises per tenant (advisory lock) and
   * re-checks seq/prevHash against the stored head inside the
   * transaction, mirroring AuditStore.append: a fork is CHAIN_FORK.
   * Idempotent replay (same tenant + key) returns the stored entry
   * with created=false; payload comparison stays the caller's
   * service-level check, as in AuditService.append.
   */
  async appendEntry(entry) {
    return this.#scoped(entry.tenantId, async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))",
        [`audit:${entry.tenantId}`]);
      if (entry.idempotencyKey) {
        const prior = await tx.query(
          `SELECT ${ENTRY_COLS} FROM audit_entries ` +
            "WHERE tenant_id = $1 AND idempotency_key = $2",
          [entry.tenantId, entry.idempotencyKey]);
        if (prior.rows.length) {
          return { entry: toEntry(prior.rows[0]), created: false };
        }
      }
      const head = await this.#head(tx, entry.tenantId);
      if (entry.seq !== head.seq + 1 || entry.prevHash !== head.hash) {
        throw new AuditError("CHAIN_FORK",
          `seq ${entry.seq} does not follow head seq ${head.seq} ` +
            `for tenant ${entry.tenantId}`);
      }
      const { rows } = await tx.query(
        `INSERT INTO audit_entries (${ENTRY_COLS}) VALUES (${placeholders(19)}) ` +
          `RETURNING ${ENTRY_COLS}`,
        entryParams(entry));
      return { entry: toEntry(rows[0]), created: true };
    });
  }

  async byIdempotencyKey(tenantId, key) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      `SELECT ${ENTRY_COLS} FROM audit_entries ` +
        "WHERE tenant_id = $1 AND idempotency_key = $2",
      [tenantId, key]));
    return rows.length ? toEntry(rows[0]) : null;
  }

  /** Retained entries, oldest first; cursor by seq. */
  async listEntries(tenantId, { afterSeq = 0, limit = 10000 } = {}) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      `SELECT ${ENTRY_COLS} FROM audit_entries ` +
        "WHERE tenant_id = $1 AND seq > $2 ORDER BY seq LIMIT $3",
      [tenantId, afterSeq, limit]));
    return rows.map(toEntry);
  }

  // ---- legal hold ----

  async getLegalHold(tenantId) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "SELECT held_by, reason, held_at FROM audit_legal_holds WHERE tenant_id = $1",
      [tenantId]));
    if (!rows.length) return null;
    return { by: rows[0].held_by, reason: rows[0].reason, at: iso(rows[0].held_at) };
  }

  async setLegalHold(tenantId, hold) {
    if (!hold) {
      const { rows } = await this.#scoped(tenantId, (q) => q.query(
        "DELETE FROM audit_legal_holds WHERE tenant_id = $1 RETURNING tenant_id",
        [tenantId]));
      return rows.length > 0;
    }
    await this.#scoped(tenantId, (q) => q.query(
      "INSERT INTO audit_legal_holds (tenant_id, held_by, reason, held_at) " +
        "VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id) DO UPDATE SET " +
        "held_by = EXCLUDED.held_by, reason = EXCLUDED.reason, held_at = EXCLUDED.held_at",
      [tenantId, hold.by, hold.reason, hold.at]));
    return true;
  }

  // ---- retention purge (retention role; see header) ----

  /**
   * Purge the contiguous prefix seq <= throughSeq and anchor the
   * chain at the last purged entry, in one transaction. Refuses
   * under legal hold (the 0001 trigger refuses too). anchorMeta is
   * { purgedAt, purgedBy, reason, retentionDays } as the service
   * passes to AuditStore.purgePrefix.
   */
  async purgePrefix(tenantId, throughSeq, anchorMeta) {
    return this.#scoped(tenantId, async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))",
        [`audit:${tenantId}`]);
      const hold = await tx.query(
        "SELECT held_by, held_at FROM audit_legal_holds WHERE tenant_id = $1",
        [tenantId]);
      if (hold.rows.length) {
        throw new AuditError("LEGAL_HOLD",
          `tenant ${tenantId} is under legal hold by ${hold.rows[0].held_by} ` +
            `since ${iso(hold.rows[0].held_at)}; purge blocked`);
      }
      const head = await this.#head(tx, tenantId);
      if (throughSeq <= (head.anchor?.throughSeq ?? 0)) {
        return { purged: 0, anchor: head.anchor };
      }
      const last = await tx.query(
        "SELECT seq, hash FROM audit_entries WHERE tenant_id = $1 AND seq <= $2 " +
          "ORDER BY seq DESC LIMIT 1",
        [tenantId, throughSeq]);
      if (!last.rows.length) return { purged: 0, anchor: head.anchor };
      await tx.query("SELECT set_config('app.audit_retention', 'on', true)");
      const deleted = await tx.query(
        "DELETE FROM audit_entries WHERE tenant_id = $1 AND seq <= $2 RETURNING seq",
        [tenantId, throughSeq]);
      const purgedCount = (head.anchor?.purgedCount ?? 0) + deleted.rows.length;
      const { rows } = await tx.query(
        "INSERT INTO audit_anchors (tenant_id, through_seq, through_hash, " +
          "purged_count, purged_at, purged_by, reason, retention_days) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (tenant_id) DO UPDATE SET " +
          "through_seq = EXCLUDED.through_seq, through_hash = EXCLUDED.through_hash, " +
          "purged_count = EXCLUDED.purged_count, purged_at = EXCLUDED.purged_at, " +
          "purged_by = EXCLUDED.purged_by, reason = EXCLUDED.reason, " +
          "retention_days = EXCLUDED.retention_days " +
          "RETURNING tenant_id, through_seq, through_hash, purged_count, purged_at, " +
          "purged_by, reason, retention_days",
        [tenantId, bigint(last.rows[0].seq, "seq"), last.rows[0].hash,
          purgedCount, anchorMeta.purgedAt, anchorMeta.purgedBy,
          anchorMeta.reason, anchorMeta.retentionDays]);
      return { purged: deleted.rows.length, anchor: toAnchor(rows[0]) };
    });
  }

  // ---- kill-switch history (service connection only; see header) ----

  async appendKillSwitchHistory(record) {
    await this.#guard(() => this.db.query(
      "INSERT INTO audit_kill_switch_history (flag, value, actor, reason, created_at) " +
        "VALUES ($1,$2,$3,$4,$5)",
      [record.flag, Boolean(record.value), record.by, record.reason ?? null,
        record.at]));
  }

  async loadKillSwitchHistory(limit = 1000) {
    const { rows } = await this.#guard(() => this.db.query(
      "SELECT flag, value, actor, reason, created_at FROM audit_kill_switch_history " +
        "ORDER BY id DESC LIMIT $1", [limit]));
    return rows.reverse().map((r) => ({
      flag: r.flag, value: r.value, by: r.actor,
      reason: r.reason ?? null, at: iso(r.created_at),
    }));
  }

  async hydrateKillSwitch(options = {}) {
    const history = await this.loadKillSwitchHistory();
    const flags = {};
    for (const rec of history) {
      if (KILL_SWITCH_FLAGS.includes(rec.flag)) flags[rec.flag] = rec.value;
    }
    const killSwitch = new KillSwitch({ ...options, flags });
    killSwitch.history.push(...history);
    return killSwitch;
  }

  // ---- snapshot / hydrate (one tenant) ----

  async loadSnapshot(tenantId) {
    const head = await this.head(tenantId);
    const entries = await this.listEntries(tenantId, { limit: 1000000 });
    const legalHold = await this.getLegalHold(tenantId);
    return { entries, anchor: head.anchor, legalHold };
  }

  /**
   * Load one tenant into an AuditStore ready for AuditService.
   * Hashes are not trusted on load — call service.verify() after
   * hydrating, as the AuditStore.load contract requires.
   */
  async hydrate(tenantId, store = new AuditStore()) {
    const snapshot = await this.loadSnapshot(tenantId);
    store.load(tenantId, snapshot.entries, snapshot.anchor);
    if (snapshot.legalHold) store.setLegalHold(tenantId, snapshot.legalHold);
    return store;
  }
}

export function createPostgresAuditStore(db) {
  return new PostgresAuditStore(db);
}

import { AnalyticsError } from "./errors.js";
import { AnalyticsService } from "./service.js";
import { AnalyticsStore } from "./store.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Analytics over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresAnalyticsStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions });
 * Requires migrations 0001 + 0002 + 0003 applied (0003 is the
 * SEC-17 idempotency scope).
 *
 * Honest scope: AnalyticsService is synchronous over in-memory
 * tenant buckets, so this adapter is the durable layer beside it,
 * NOT a drop-in store: hydrate() loads a snapshot at boot and the
 * write methods persist each record in the exact shapes the store
 * produces. Wiring every ingestion through to these writes is
 * host/coordinator work; nothing here claims the live service is
 * already database-backed, and no live PostgreSQL has been
 * exercised by the tests (recording fake pool).
 *
 * Isolation: events/opt-outs are FORCE RLS by text tenant_id
 * (0001/0002); tenant writes run through db.withTenant(tenantId),
 * kill-switch history and the whole-store hydrate on the plain
 * connection, which must be the BYPASSRLS service role. There is
 * deliberately no cross-tenant read method here either.
 *
 * Privacy: properties/context are stored exactly as validated by
 * the service (PII keys refused there and by the 0001 CHECK);
 * subject/anonymous ids are pseudonymous. Idempotency scope is
 * tenant + identity + key (SEC-17): same scope + same fingerprint
 * is a duplicate, different payload is IDEMPOTENCY_CONFLICT, and a
 * different identity reusing the key is a separate event.
 */

const EVENT_COLS =
  "id, tenant_id, name, subject_id, anonymous_id, session_id, " +
  "occurred_at, received_at, properties, context, idempotency_key, seq";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`analytics ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function toEvent(r) {
  const occurredAt = iso(r.occurred_at);
  return Object.freeze({
    id: r.id, seq: bigint(r.seq, "seq"), tenantId: r.tenant_id,
    name: r.name, subjectId: r.subject_id ?? null,
    anonymousId: r.anonymous_id ?? null,
    identity: r.subject_id ?? r.anonymous_id,
    sessionId: r.session_id ?? null, occurredAt,
    occurredAtMs: Date.parse(occurredAt), receivedAt: iso(r.received_at),
    properties: Object.freeze(structuredClone(r.properties ?? {})),
    context: Object.freeze(structuredClone(r.context ?? {})),
    idempotencyKey: r.idempotency_key ?? null,
  });
}

function fingerprintOf(event) {
  return AnalyticsStore.fingerprint({
    name: event.name, subjectId: event.subjectId,
    anonymousId: event.anonymousId, sessionId: event.sessionId,
    occurredAtMs: event.occurredAtMs ?? Date.parse(event.occurredAt),
    properties: event.properties, context: event.context,
  });
}

function mapDbError(err) {
  if (err instanceof AnalyticsError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    return new AnalyticsError("CONFLICT",
      `unique constraint violated (${String(cause.constraint ?? "unknown")}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresAnalyticsStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresAnalyticsStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #tenant(tenantId, fn) {
    if (typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return this.db.transaction(fn);
  }

  /**
   * Persist one stored event. Returns { status: "stored"|"duplicate",
   * event } exactly like AnalyticsStore.insert.
   */
  async insertEvent(event) {
    return this.#guard(() => this.#tenant(event.tenantId, async (tx) => {
      const conflict = event.idempotencyKey
        ? "ON CONFLICT (tenant_id, COALESCE(subject_id, anonymous_id), " +
          "idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING "
        : "";
      const inserted = await tx.query(
        `INSERT INTO analytics_events (${EVENT_COLS}) ` +
          `VALUES (${placeholders(12)}) ${conflict}RETURNING ${EVENT_COLS}`,
        [event.id, event.tenantId, event.name, event.subjectId ?? null,
          event.anonymousId ?? null, event.sessionId ?? null,
          event.occurredAt, event.receivedAt,
          JSON.stringify(event.properties ?? {}),
          JSON.stringify(event.context ?? {}),
          event.idempotencyKey ?? null, event.seq]);
      if (inserted.rows.length) {
        return { status: "stored", event: toEvent(inserted.rows[0]) };
      }
      const { rows } = await tx.query(
        `SELECT ${EVENT_COLS} FROM analytics_events WHERE tenant_id = $1 ` +
          "AND COALESCE(subject_id, anonymous_id) = $2 AND idempotency_key = $3",
        [event.tenantId, event.identity, event.idempotencyKey]);
      const existing = toEvent(rows[0]);
      if (fingerprintOf(existing) !== fingerprintOf(event)) {
        throw new AnalyticsError("IDEMPOTENCY_CONFLICT",
          "idempotencyKey already used for a different event by this identity in this tenant");
      }
      return { status: "duplicate", event: existing };
    }));
  }

  async setOptOut(tenantId, identity, optedOut, { at } = {}) {
    return this.#guard(() => this.#tenant(tenantId, async (tx) => {
      if (optedOut) {
        await tx.query(
          "INSERT INTO analytics_opt_outs (tenant_id, identity, opted_out_at) " +
            "VALUES ($1,$2,$3) ON CONFLICT (tenant_id, identity) DO NOTHING",
          [tenantId, identity, at ?? new Date().toISOString()]);
      } else {
        await tx.query(
          "DELETE FROM analytics_opt_outs WHERE tenant_id = $1 AND identity = $2",
          [tenantId, identity]);
      }
      return { tenantId, identity, optedOut: Boolean(optedOut) };
    }));
  }

  /** Right-to-erasure for one identity in one tenant; returns count. */
  async eraseIdentity(tenantId, identity) {
    return this.#guard(() => this.#tenant(tenantId, async (tx) => {
      const { rows } = await tx.query(
        "DELETE FROM analytics_events WHERE tenant_id = $1 AND " +
          "(subject_id = $2 OR anonymous_id = $2) RETURNING id",
        [tenantId, identity]);
      return rows.length;
    }));
  }

  /** Retention purge for one tenant; returns deleted count. */
  async purgeOlderThan(tenantId, cutoffMs) {
    return this.#guard(() => this.#tenant(tenantId, async (tx) => {
      const { rows } = await tx.query(
        "DELETE FROM analytics_events WHERE tenant_id = $1 AND occurred_at < $2 " +
          "RETURNING id",
        [tenantId, new Date(cutoffMs).toISOString()]);
      return rows.length;
    }));
  }

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO analytics_kill_switch_history (flag, value, actor, reason, created_at) " +
          `VALUES (${placeholders(5)})`,
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const events = await this.db.query(
        `SELECT ${EVENT_COLS} FROM analytics_events ORDER BY seq`);
      const optOuts = await this.db.query(
        "SELECT tenant_id, identity FROM analytics_opt_outs " +
          "ORDER BY tenant_id, identity");
      const killSwitch = await this.db.query(
        "SELECT flag, value, actor, reason, created_at " +
          "FROM analytics_kill_switch_history ORDER BY id");
      return {
        events: events.rows.map(toEvent),
        optOuts: optOuts.rows.map((r) => ({
          tenantId: r.tenant_id, identity: r.identity })),
        killSwitchHistory: killSwitch.rows.map((r) => ({
          flag: r.flag, value: r.value, by: r.actor,
          reason: r.reason ?? null, at: iso(r.created_at),
        })),
      };
    });
  }

  async hydrate({ serviceOptions = {}, storeOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const store = new AnalyticsStore(storeOptions);
    for (const event of snapshot.events) {
      let bucket = store.tenants.get(event.tenantId);
      if (!bucket) {
        bucket = { events: [], byIdem: new Map(), optOuts: new Set() };
        store.tenants.set(event.tenantId, bucket);
      }
      bucket.events.push(event);
      if (event.idempotencyKey) {
        const scope = JSON.stringify([event.tenantId,
          `identity:${event.identity}`, "analytics.ingest",
          event.idempotencyKey]);
        bucket.byIdem.set(scope,
          { fingerprint: fingerprintOf(event), event });
      }
      store.seq = Math.max(store.seq, event.seq);
    }
    for (const { tenantId, identity } of snapshot.optOuts) {
      store.setOptOut(tenantId, identity, true);
    }
    const killSwitch = serviceOptions.killSwitch ?? new KillSwitch();
    for (const record of snapshot.killSwitchHistory) {
      if (record.flag in killSwitch.flags) {
        killSwitch.flags[record.flag] = record.value;
      }
    }
    killSwitch.history = snapshot.killSwitchHistory;
    return new AnalyticsService({ ...serviceOptions, store, killSwitch });
  }
}

export function createPostgresAnalyticsStore(db) {
  return new PostgresAnalyticsStore(db);
}

import { NotificationError } from "./errors.js";
import { CHANNELS } from "./preferences.js";
import { MemoryStore } from "./store.js";

/**
 * PostgreSQL persistence for Notifications over the packages/db port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresNotificationsStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate(tenantId);   // MemoryStore
 *   const service = new NotificationService({ store, providers });
 *   service.killSwitch = await pg.loadKillSwitch();
 * Requires migrations 0001-0006 applied (0006: action target +
 * bounded priority/vars + unread index; 0003 is
 * the SEC-17 sender-scoped idempotency index; 0004 lets a requeued
 * delivery log attempt 1 again).
 *
 * Honest scope: NotificationService is synchronous over the
 * in-memory MemoryStore (dispatch aside), so this adapter is the
 * durable layer beside it, NOT a drop-in store: hydrate(tenantId)
 * loads one tenant's queue and the write methods persist each
 * record in the exact shapes the service produces. Wiring every
 * service mutation through to these writes is host/coordinator
 * work; nothing here claims the live service is already
 * database-backed, and no live PostgreSQL has been exercised by
 * the tests (recording fake pool).
 *
 * Honesty rules stay in SQL, not just code (0001): an external
 * delivery cannot be sent/delivered/bounced without a
 * provider_message_id, delivered requires delivered_at. The
 * race-prone transitions are conditional here too: enqueue is
 * idempotent per SEC-17 scope (tenant + principal + key) and
 * returns the original notification on replay; claimDelivery only
 * claims a queued row, so two dispatchers cannot both send;
 * recordReceipt only applies to a sent row whose
 * provider_message_id matches; markRead only on a delivered
 * in-app row. Nothing here ever marks anything delivered on its
 * own — receipts and the in-app inbox write remain the only paths.
 *
 * Isolation: notification_* tenant tables are FORCE RLS on
 * app.tenant_id (0002), so tenant operations run through
 * db.withTenant(tenantId, ...) when the adapter provides it AND
 * filter tenant_id in SQL. notification_kill_switches is read-only
 * for the app role (0002): setKillSwitch only works on the
 * BYPASSRLS service connection. Queue-wide sweeps across tenants
 * (processQueue over every tenant) likewise belong on the service
 * role; hydrate/claim here are per-tenant by construction.
 *
 * Shapes the tables cannot carry exactly: the payload hash lives
 * in the service's idempotency map, not on the notification
 * record, so insertNotification takes it explicitly; attempt rows
 * in memory have no tenantId, so appendAttempt takes it. Dedupe
 * state is rebuilt from notifications.dedupe_key + created_at
 * (the service stamps dedupe at enqueue time, which is createdAt).
 */

const NOTIFICATION_COLS =
  "id, tenant_id, user_id, sender_id, template_id, category, locale, " +
  "vars, rendered, priority, idempotency_key, payload_hash, dedupe_key, created_at, action";
const DELIVERY_COLS =
  "id, notification_id, tenant_id, user_id, channel, status, reason, " +
  "destination, attempts, next_attempt_at, provider, provider_message_id, " +
  "sent_at, delivered_at, read_at, last_error, created_at, updated_at";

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

function toNotification(r) {
  return {
    id: r.id, tenantId: r.tenant_id, userId: r.user_id,
    senderId: r.sender_id ?? null, templateId: r.template_id,
    category: r.category, locale: r.locale,
    vars: json(r.vars) ?? {}, rendered: json(r.rendered),
    ...(r.action === null || r.action === undefined
      ? {} : { action: json(r.action) }),
    idempotencyKey: r.idempotency_key ?? null,
    dedupeKey: r.dedupe_key ?? null, priority: r.priority,
    createdAt: iso(r.created_at),
  };
}
function notificationParams(n, payloadHash) {
  return [n.id, n.tenantId, n.userId, n.senderId ?? null, n.templateId,
    n.category, n.locale, JSON.stringify(n.vars ?? {}),
    JSON.stringify(n.rendered), n.priority, n.idempotencyKey ?? null,
    payloadHash ?? null, n.dedupeKey ?? null, n.createdAt,
    n.action ? JSON.stringify(n.action) : null];
}
function toDelivery(r) {
  return {
    id: r.id, notificationId: r.notification_id, tenantId: r.tenant_id,
    userId: r.user_id, channel: r.channel, status: r.status,
    reason: r.reason ?? null, destination: r.destination ?? null,
    attempts: r.attempts, nextAttemptAt: iso(r.next_attempt_at),
    provider: r.provider ?? null,
    providerMessageId: r.provider_message_id ?? null,
    sentAt: isoOpt(r.sent_at), deliveredAt: isoOpt(r.delivered_at),
    readAt: isoOpt(r.read_at), lastError: r.last_error ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function deliveryParams(d) {
  return [d.id, d.notificationId, d.tenantId, d.userId, d.channel, d.status,
    d.reason ?? null, d.destination ?? null, d.attempts, d.nextAttemptAt,
    d.provider ?? null, d.providerMessageId ?? null, d.sentAt ?? null,
    d.deliveredAt ?? null, d.readAt ?? null, d.lastError ?? null,
    d.createdAt, d.updatedAt];
}
function toPreferences(r) {
  return {
    locale: r.locale, channels: json(r.channels),
    categories: json(r.categories), quietHours: json(r.quiet_hours),
  };
}

function pgCause(err) { return err?.cause ?? err; }
function mapDbError(err) {
  if (err instanceof NotificationError) return err;
  const cause = pgCause(err);
  if (cause?.code !== "23505") return null;
  const constraint = String(cause.constraint ?? "");
  if (constraint.includes("provider_msg")) {
    return new NotificationError("RECEIPT_MISMATCH",
      "provider message id already recorded for another delivery");
  }
  return new NotificationError("CONFLICT",
    `duplicate record (${constraint || "unique constraint"})`);
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresNotificationsStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresNotificationsStore needs a packages/db adapter ({ query, transaction, withTenant })");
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

  // ---- preferences ----

  async upsertPreferences(tenantId, userId, prefs, at = null) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "INSERT INTO notification_preferences (tenant_id, user_id, locale, channels, " +
        "categories, quiet_hours, updated_at) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb," +
        "COALESCE($7::timestamptz, now())) " +
        "ON CONFLICT (tenant_id, user_id) DO UPDATE SET locale = EXCLUDED.locale, " +
        "channels = EXCLUDED.channels, categories = EXCLUDED.categories, " +
        "quiet_hours = EXCLUDED.quiet_hours, updated_at = EXCLUDED.updated_at " +
        "RETURNING tenant_id, user_id, locale, channels, categories, quiet_hours",
      [tenantId, userId, prefs.locale, JSON.stringify(prefs.channels),
        JSON.stringify(prefs.categories), JSON.stringify(prefs.quietHours), at]));
    return toPreferences(rows[0]);
  }

  async getPreferences(tenantId, userId) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "SELECT locale, channels, categories, quiet_hours FROM notification_preferences " +
        "WHERE tenant_id = $1 AND user_id = $2",
      [tenantId, userId]));
    return rows.length ? toPreferences(rows[0]) : null;
  }

  // ---- enqueue ----

  /**
   * Insert a notification with its per-channel deliveries in one
   * transaction. SEC-17 idempotent replay (same tenant + principal
   * + key) inserts nothing and returns the original notification
   * and its deliveries with created=false; the caller compares
   * payloadHash (returned alongside) to distinguish replay from
   * IDEMPOTENCY_CONFLICT, exactly as the service does in memory.
   */
  async insertNotification(notification, deliveries = [], { payloadHash = null } = {}) {
    return this.#scoped(notification.tenantId, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO notifications (${NOTIFICATION_COLS}) VALUES (${placeholders(15)}) ` +
          "ON CONFLICT (tenant_id, COALESCE(sender_id, user_id), idempotency_key) " +
          "WHERE idempotency_key IS NOT NULL DO NOTHING " +
          `RETURNING ${NOTIFICATION_COLS}`,
        notificationParams(notification, payloadHash));
      if (!inserted.rows.length) {
        const principal = notification.senderId ?? notification.userId;
        const existing = await tx.query(
          `SELECT ${NOTIFICATION_COLS} FROM notifications WHERE tenant_id = $1 ` +
            "AND COALESCE(sender_id, user_id) = $2 AND idempotency_key = $3",
          [notification.tenantId, principal, notification.idempotencyKey]);
        const original = existing.rows[0];
        const existingDeliveries = await tx.query(
          `SELECT ${DELIVERY_COLS} FROM notification_deliveries ` +
            "WHERE tenant_id = $1 AND notification_id = $2 ORDER BY created_at, id",
          [notification.tenantId, original.id]);
        return {
          notification: toNotification(original),
          deliveries: existingDeliveries.rows.map(toDelivery),
          payloadHash: original.payload_hash ?? null,
          created: false,
        };
      }
      const savedDeliveries = [];
      for (const d of deliveries) {
        const { rows } = await tx.query(
          `INSERT INTO notification_deliveries (${DELIVERY_COLS}) ` +
            `VALUES (${placeholders(18)}) RETURNING ${DELIVERY_COLS}`,
          deliveryParams(d));
        savedDeliveries.push(toDelivery(rows[0]));
      }
      return {
        notification: toNotification(inserted.rows[0]),
        deliveries: savedDeliveries,
        payloadHash,
        created: true,
      };
    });
  }

  // ---- delivery lifecycle ----

  /**
   * Claim one queued delivery for dispatch (queued -> sending).
   * Only the caller that wins the conditional update may send;
   * losers get null. This is the durable form of the service's
   * synchronous claim.
   */
  async claimDelivery(tenantId, deliveryId, at) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "UPDATE notification_deliveries SET status = 'sending', updated_at = $3 " +
        "WHERE tenant_id = $1 AND id = $2 AND status = 'queued' " +
        `RETURNING ${DELIVERY_COLS}`,
      [tenantId, deliveryId, at]));
    return rows.length ? toDelivery(rows[0]) : null;
  }

  /** Persist a delivery mutation (outcome, retry, cancel, requeue...). */
  async saveDelivery(delivery) {
    const sets = DELIVERY_COLS.split(", ").slice(3)
      .map((col, i) => `${col} = $${i + 4}`).join(", ");
    const { rows } = await this.#scoped(delivery.tenantId, (q) => q.query(
      `UPDATE notification_deliveries SET ${sets} WHERE tenant_id = $3 ` +
        "AND id = $1 AND notification_id = $2 RETURNING id",
      deliveryParams(delivery)));
    if (!rows.length) {
      throw new NotificationError("NOT_FOUND",
        `unknown delivery: ${delivery.id}`);
    }
    return structuredClone(delivery);
  }

  async appendAttempt(tenantId, attempt) {
    await this.#scoped(tenantId, (q) => q.query(
      "INSERT INTO notification_attempts (delivery_id, tenant_id, attempt, outcome, " +
        "error_code, error, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [attempt.deliveryId, tenantId, attempt.attempt, attempt.outcome,
        attempt.errorCode ?? null, attempt.error ?? null, attempt.at]));
  }

  /**
   * Provider receipt: the only path to delivered/bounced for
   * external channels. Conditional on status='sent' AND the
   * provider_message_id matching, so a forged or replayed receipt
   * changes nothing. Returns { delivery, duplicate } like the
   * service; a receipt for an unknown/mismatched delivery throws
   * RECEIPT_MISMATCH / NOT_FOUND instead of guessing.
   */
  async recordReceipt(tenantId, { deliveryId, providerMessageId, status, at }) {
    if (!["delivered", "bounced", "failed"].includes(status)) {
      throw new NotificationError("INVALID_RECEIPT", `bad receipt status: ${status}`);
    }
    return this.#scoped(tenantId, async (q) => {
      const { rows } = await q.query(
        "UPDATE notification_deliveries SET status = $4, " +
          "delivered_at = CASE WHEN $4 = 'delivered' THEN $5::timestamptz " +
          "ELSE delivered_at END, updated_at = $5 " +
          "WHERE tenant_id = $1 AND id = $2 AND provider_message_id = $3 " +
          "AND status = 'sent' AND channel <> 'in_app' " +
          `RETURNING ${DELIVERY_COLS}`,
        [tenantId, deliveryId, providerMessageId, status, at]);
      if (rows.length) return { delivery: toDelivery(rows[0]), duplicate: false };
      const existing = await q.query(
        `SELECT ${DELIVERY_COLS} FROM notification_deliveries ` +
          "WHERE tenant_id = $1 AND id = $2",
        [tenantId, deliveryId]);
      if (!existing.rows.length) {
        throw new NotificationError("NOT_FOUND", `unknown delivery: ${deliveryId}`);
      }
      const current = toDelivery(existing.rows[0]);
      if (current.providerMessageId === providerMessageId &&
          current.status === status) {
        return { delivery: current, duplicate: true };
      }
      throw new NotificationError("RECEIPT_MISMATCH",
        "receipt does not match a sent delivery with that providerMessageId");
    });
  }

  /** In-app read marker; first read wins, undelivered is NOT_FOUND. */
  async markRead(tenantId, userId, notificationId, at) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "UPDATE notification_deliveries SET read_at = COALESCE(read_at, $4::timestamptz), " +
        "updated_at = $4 WHERE tenant_id = $1 AND user_id = $2 " +
        "AND notification_id = $3 AND channel = 'in_app' AND status = 'delivered' " +
        `RETURNING ${DELIVERY_COLS}`,
      [tenantId, userId, notificationId, at]));
    if (!rows.length) {
      throw new NotificationError("NOT_FOUND",
        "no delivered in-app notification for this user");
    }
    return toDelivery(rows[0]);
  }

  /** Mark all unread delivered in-app rows read; returns count.
   *  Idempotent (second call updates 0 rows). Tenant+user scoped. */
  async markAllRead(tenantId, userId, at) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "UPDATE notification_deliveries SET read_at = $3::timestamptz, " +
        "updated_at = $3 WHERE tenant_id = $1 AND user_id = $2 " +
        "AND channel = 'in_app' AND status = 'delivered' " +
        "AND read_at IS NULL RETURNING id",
      [tenantId, userId, at]));
    return rows.length;
  }

  /** Cancel still-queued deliveries of one notification; returns count. */
  async cancelDeliveries(tenantId, notificationId, at) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "UPDATE notification_deliveries SET status = 'cancelled', " +
        "reason = 'cancelled_by_caller', updated_at = $3 " +
        "WHERE tenant_id = $1 AND notification_id = $2 " +
        "AND status IN ('queued','no_provider') RETURNING id",
      [tenantId, notificationId, at]));
    return rows.length;
  }

  /**
   * Requeue no_provider deliveries (one tenant, optional channel).
   * The caller must only call this once a provider really exists
   * for the channel, as in the service; attempts reset to 0.
   */
  async requeueNoProvider(tenantId, { channel = null, at } = {}) {
    const params = [tenantId, at];
    let channelClause = "";
    if (channel) {
      params.push(channel);
      channelClause = ` AND channel = $${params.length}`;
    }
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "UPDATE notification_deliveries SET status = 'queued', reason = NULL, " +
        "attempts = 0, next_attempt_at = $2, updated_at = $2 " +
        `WHERE tenant_id = $1 AND status = 'no_provider'${channelClause} RETURNING id`,
      params));
    return rows.length;
  }

  // ---- kill switches (service connection for writes; see header) ----

  async loadKillSwitch() {
    const { rows } = await this.#guard(() => this.db.query(
      "SELECT scope, enabled FROM notification_kill_switches"));
    const killSwitch = {
      global: false,
      channels: Object.fromEntries(CHANNELS.map((c) => [c, false])),
    };
    for (const r of rows) {
      if (r.scope === "global") killSwitch.global = r.enabled;
      else if (CHANNELS.includes(r.scope)) killSwitch.channels[r.scope] = r.enabled;
    }
    return killSwitch;
  }

  async setKillSwitch({ channel = null, enabled, by = null, at = null } = {}) {
    if (typeof enabled !== "boolean") {
      throw new NotificationError("INVALID_REQUEST", "enabled must be boolean");
    }
    if (channel !== null && !CHANNELS.includes(channel)) {
      throw new NotificationError("INVALID_REQUEST", `unknown channel: ${channel}`);
    }
    await this.#guard(() => this.db.query(
      "INSERT INTO notification_kill_switches (scope, enabled, updated_by, updated_at) " +
        "VALUES ($1,$2,$3,COALESCE($4::timestamptz, now())) " +
        "ON CONFLICT (scope) DO UPDATE SET enabled = EXCLUDED.enabled, " +
        "updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at",
      [channel ?? "global", enabled, by, at]));
    return this.loadKillSwitch();
  }

  // ---- snapshot / hydrate (one tenant) ----

  async loadSnapshot(tenantId) {
    return this.#scoped(tenantId, async (q) => {
      const notifications = await q.query(
        `SELECT ${NOTIFICATION_COLS} FROM notifications WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const deliveries = await q.query(
        `SELECT ${DELIVERY_COLS} FROM notification_deliveries WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const attempts = await q.query(
        "SELECT delivery_id, attempt, outcome, error_code, error, created_at " +
          "FROM notification_attempts WHERE tenant_id = $1 ORDER BY id", [tenantId]);
      const preferences = await q.query(
        "SELECT user_id, locale, channels, categories, quiet_hours " +
          "FROM notification_preferences WHERE tenant_id = $1 ORDER BY user_id",
        [tenantId]);
      return {
        notifications: notifications.rows.map((r) => ({
          ...toNotification(r), payloadHash: r.payload_hash ?? null,
        })),
        deliveries: deliveries.rows.map(toDelivery),
        attempts: attempts.rows.map((r) => ({
          deliveryId: r.delivery_id, attempt: r.attempt, outcome: r.outcome,
          errorCode: r.error_code ?? null, error: r.error ?? null,
          at: iso(r.created_at),
        })),
        preferences: preferences.rows.map((r) => ({
          userId: r.user_id, prefs: toPreferences(r),
        })),
      };
    });
  }

  /**
   * Load one tenant into a MemoryStore ready for NotificationService,
   * rebuilding the SEC-17 idempotency/dedupe scope maps from the
   * stored keys (principal = sender, else recipient).
   */
  async hydrate(tenantId, store = new MemoryStore()) {
    const snapshot = await this.loadSnapshot(tenantId);
    for (const { payloadHash, ...notification } of snapshot.notifications) {
      store.notifications.set(notification.id, notification);
      const principal = `account:${notification.senderId ?? notification.userId}`;
      if (notification.idempotencyKey) {
        store.idempotency.set(
          JSON.stringify([tenantId, principal, "notification.enqueue",
            notification.idempotencyKey]),
          { notificationId: notification.id, payloadHash });
      }
      if (notification.dedupeKey) {
        store.dedupe.set(
          JSON.stringify([tenantId, principal, "notification.dedupe",
            notification.dedupeKey]),
          { notificationId: notification.id,
            at: Date.parse(notification.createdAt) });
      }
    }
    for (const d of snapshot.deliveries) store.deliveries.set(d.id, d);
    store.attempts.push(...snapshot.attempts);
    for (const { userId, prefs } of snapshot.preferences) {
      // Same JSON scope as service #prefsKey (no separator forging).
      store.preferences.set(JSON.stringify([tenantId, userId]), prefs);
    }
    return store;
  }
}

export function createPostgresNotificationsStore(db) {
  return new PostgresNotificationsStore(db);
}

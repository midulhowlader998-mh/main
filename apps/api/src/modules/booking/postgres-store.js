import { BookingError } from "./errors.js";
import { BookingService } from "./service.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Booking over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresBookingStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ paymentVerifier, refundProcessor });
 * Requires migrations 0001 + 0002 applied (0002 adds the kill-switch
 * table 0001 lacked).
 *
 * Honest scope: BookingService is synchronous over in-memory Maps,
 * so this adapter is the durable layer beside it, NOT a drop-in
 * store: hydrate() loads a snapshot at boot (rebuilding slug,
 * payment-use, refund-use and idempotency indexes) and the write
 * methods persist each record in the exact shapes the service
 * produces. Wiring every service mutation through to these writes
 * (or making the service async) is host/coordinator work; nothing
 * here claims the live service is already database-backed, and no
 * live PostgreSQL has been exercised by the tests (recording fake
 * pool). Persisting a booking confirms no payment and executes no
 * refund: 'confirmed' still needs the injected paymentVerifier's
 * exact echo and 'refunded' the refundProcessor's, exactly as the
 * service and the 0001 CHECKs require. Meeting refs are loaded for
 * server-side state only; the service view gate (client/host/admin,
 * confirmed/completed only) remains the only exposure path.
 *
 * Capacity/client-overlap: 0001 states these cannot be plain
 * constraints -- a host wiring concurrent booking inserts must hold
 * a row/advisory lock on the slot inside its transaction. This
 * adapter does not pretend an upsert alone makes concurrent
 * capacity checks safe. Slot rows denormalise host_id for the
 * exclusion constraint, so upsertSlot takes the host id explicitly
 * (the service slot record itself does not carry it).
 *
 * Isolation: booking_* tables have no tenant_id and no RLS in 0001,
 * so this adapter must only run on the service connection, never a
 * user-facing one. DB backstops map to service codes: taken slug
 * SLUG_TAKEN, reused payment/refund ref and double-booked live slot
 * CONFLICT. Money bigint columns come back from pg as strings;
 * converted with a safe-integer check, never rounded.
 */

const OFFERING_COLS =
  "id, slug, host_id, title, description, duration_minutes, price_minor, " +
  "currency, capacity, buffer_minutes, min_notice_minutes, max_advance_days, " +
  "full_refund_before_hours, partial_refund_before_hours, " +
  "partial_refund_percent, meeting_ref, status, published_at, created_at, " +
  "updated_at";
const AVAILABILITY_COLS =
  "id, offering_id, weekday, start_time, end_time, timezone, " +
  "effective_from, effective_to, created_at";
const BLACKOUT_COLS = "id, offering_id, date, reason, created_at";
const SLOT_COLS =
  "id, offering_id, host_id, start_at, end_at, status, meeting_ref, " +
  "cancel_reason, created_at, updated_at";
const BOOKING_COLS =
  "id, slot_id, offering_id, client_id, status, price_minor, currency, " +
  "full_refund_before_hours, partial_refund_before_hours, " +
  "partial_refund_percent, payment_id, paid_at, hold_expires_at, " +
  "refund_status, refund_amount_minor, refund_id, refunded_at, " +
  "refund_reason, cancelled_at, cancel_reason, idempotency_key, notes, " +
  "created_at, updated_at";
const AUDIT_COLS = "id, action, entity_id, detail, created_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
/** DATE column -> YYYY-MM-DD (pg parses DATE to local-midnight Date). */
function dateOnly(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.slice(0, 10);
  const pad = (n) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}
function num(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`booking ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function numOpt(value, field) {
  return value === null || value === undefined ? null : num(value, field);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

function toOffering(r) {
  return {
    id: r.id, slug: r.slug, hostId: r.host_id, title: r.title,
    description: r.description ?? null,
    durationMinutes: num(r.duration_minutes, "duration_minutes"),
    priceMinor: num(r.price_minor, "price_minor"),
    currency: r.currency ?? null, capacity: num(r.capacity, "capacity"),
    bufferMinutes: num(r.buffer_minutes, "buffer_minutes"),
    minNoticeMinutes: num(r.min_notice_minutes, "min_notice_minutes"),
    maxAdvanceDays: numOpt(r.max_advance_days, "max_advance_days"),
    fullRefundBeforeHours: num(r.full_refund_before_hours, "full_refund_before_hours"),
    partialRefundBeforeHours: numOpt(r.partial_refund_before_hours, "partial_refund_before_hours"),
    partialRefundPercent: numOpt(r.partial_refund_percent, "partial_refund_percent"),
    meetingRef: r.meeting_ref ?? null, status: r.status,
    publishedAt: isoOpt(r.published_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function offeringParams(o) {
  return [o.id, o.slug, o.hostId, o.title, o.description ?? null,
    o.durationMinutes, o.priceMinor, o.currency ?? null, o.capacity,
    o.bufferMinutes, o.minNoticeMinutes, o.maxAdvanceDays ?? null,
    o.fullRefundBeforeHours, o.partialRefundBeforeHours ?? null,
    o.partialRefundPercent ?? null, o.meetingRef ?? null, o.status,
    o.publishedAt ?? null, o.createdAt, o.updatedAt];
}
function toAvailability(r) {
  return {
    id: r.id, offeringId: r.offering_id, weekday: num(r.weekday, "weekday"),
    startTime: r.start_time, endTime: r.end_time, timezone: r.timezone,
    effectiveFrom: dateOnly(r.effective_from),
    effectiveTo: dateOnly(r.effective_to), createdAt: iso(r.created_at),
  };
}
function toBlackout(r) {
  return {
    id: r.id, offeringId: r.offering_id, date: dateOnly(r.date),
    reason: r.reason ?? null, createdAt: iso(r.created_at),
  };
}
function toSlot(r) {
  return {
    id: r.id, offeringId: r.offering_id, startAt: iso(r.start_at),
    endAt: iso(r.end_at), status: r.status,
    meetingRef: r.meeting_ref ?? null, cancelReason: r.cancel_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toBooking(r) {
  return {
    id: r.id, slotId: r.slot_id, offeringId: r.offering_id,
    clientId: r.client_id, status: r.status,
    priceMinor: num(r.price_minor, "price_minor"),
    currency: r.currency ?? null,
    policy: {
      fullRefundBeforeHours: num(r.full_refund_before_hours, "full_refund_before_hours"),
      partialRefundBeforeHours: numOpt(r.partial_refund_before_hours, "partial_refund_before_hours"),
      partialRefundPercent: numOpt(r.partial_refund_percent, "partial_refund_percent"),
    },
    paymentId: r.payment_id ?? null, paidAt: isoOpt(r.paid_at),
    holdExpiresAt: isoOpt(r.hold_expires_at), refundStatus: r.refund_status,
    refundAmountMinor: num(r.refund_amount_minor, "refund_amount_minor"),
    refundId: r.refund_id ?? null, refundedAt: isoOpt(r.refunded_at),
    refundReason: r.refund_reason ?? null,
    cancelledAt: isoOpt(r.cancelled_at), cancelReason: r.cancel_reason ?? null,
    notes: r.notes ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function bookingParams(b, idempotencyKey) {
  return [b.id, b.slotId, b.offeringId, b.clientId, b.status, b.priceMinor,
    b.currency ?? null, b.policy.fullRefundBeforeHours,
    b.policy.partialRefundBeforeHours ?? null,
    b.policy.partialRefundPercent ?? null, b.paymentId ?? null,
    b.paidAt ?? null, b.holdExpiresAt ?? null, b.refundStatus,
    b.refundAmountMinor, b.refundId ?? null, b.refundedAt ?? null,
    b.refundReason ?? null, b.cancelledAt ?? null, b.cancelReason ?? null,
    idempotencyKey ?? null, b.notes ?? null, b.createdAt, b.updatedAt];
}
function toAudit(r) {
  return {
    id: r.id, action: r.action, entityId: r.entity_id,
    detail: json(r.detail) ?? {}, at: iso(r.created_at),
  };
}

function mapDbError(err) {
  if (err instanceof BookingError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("slug")) {
      return new BookingError("SLUG_TAKEN", "slug already in use");
    }
    if (constraint.includes("payment_id")) {
      return new BookingError("CONFLICT",
        "paymentId already confirms another booking");
    }
    if (constraint.includes("refund_id")) {
      return new BookingError("CONFLICT",
        "refundId already settles another booking");
    }
    if (constraint.includes("client_slot_live")) {
      return new BookingError("ALREADY_BOOKED",
        "client already holds a live booking on this slot");
    }
    return new BookingError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  if (cause?.code === "23P01") { // exclusion_violation: host slot overlap
    return new BookingError("SLOT_OVERLAP",
      "host already has a live slot overlapping this time");
  }
  return null;
}

export class PostgresBookingStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresBookingStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #run(fn) {
    try { return await fn(this.db); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #upsert(q, table, cols, params) {
    const list = cols.split(", ");
    const sets = list.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ");
    await q.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(list.length)}) ` +
        `ON CONFLICT (id) DO UPDATE SET ${sets}`,
      params);
  }

  async upsertOffering(offering) {
    return this.#run(async (q) => {
      await this.#upsert(q, "booking_offerings", OFFERING_COLS, offeringParams(offering));
      return structuredClone(offering);
    });
  }

  async upsertAvailability(rule) {
    return this.#run(async (q) => {
      await this.#upsert(q, "booking_availability", AVAILABILITY_COLS,
        [rule.id, rule.offeringId, rule.weekday, rule.startTime, rule.endTime,
          rule.timezone, rule.effectiveFrom ?? null, rule.effectiveTo ?? null,
          rule.createdAt]);
      return structuredClone(rule);
    });
  }

  async deleteAvailability(ruleId) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        "DELETE FROM booking_availability WHERE id = $1 RETURNING id", [ruleId]);
      return rows.length > 0;
    });
  }

  /** Idempotent per (offering, date), as in the service. */
  async insertBlackout(blackout) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO booking_blackouts (${BLACKOUT_COLS}) VALUES (${placeholders(5)}) ` +
          `ON CONFLICT (offering_id, date) DO NOTHING RETURNING ${BLACKOUT_COLS}`,
        [blackout.id, blackout.offeringId, blackout.date,
          blackout.reason ?? null, blackout.createdAt]);
      if (rows.length) return { ...toBlackout(rows[0]), duplicate: false };
      const existing = await q.query(
        `SELECT ${BLACKOUT_COLS} FROM booking_blackouts ` +
          "WHERE offering_id = $1 AND date = $2",
        [blackout.offeringId, blackout.date]);
      return { ...toBlackout(existing.rows[0]), duplicate: true };
    });
  }

  async deleteBlackout(blackoutId) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        "DELETE FROM booking_blackouts WHERE id = $1 RETURNING id", [blackoutId]);
      return rows.length > 0;
    });
  }

  /** hostId is denormalised for the overlap exclusion constraint. */
  async upsertSlot(slot, hostId) {
    if (!hostId) {
      throw new TypeError("upsertSlot needs the offering hostId (denormalised column)");
    }
    return this.#run(async (q) => {
      await this.#upsert(q, "booking_slots", SLOT_COLS,
        [slot.id, slot.offeringId, hostId, slot.startAt, slot.endAt,
          slot.status, slot.meetingRef ?? null, slot.cancelReason ?? null,
          slot.createdAt, slot.updatedAt]);
      return structuredClone(slot);
    });
  }

  /**
   * The booking record does not carry its idempotency key (the
   * service keeps it in a side map), so pass it here on first
   * persist; hydrate() rebuilds the map from the column.
   */
  async upsertBooking(booking, { idempotencyKey = null } = {}) {
    return this.#run(async (q) => {
      const list = BOOKING_COLS.split(", ");
      const sets = list.slice(1)
        .filter((c) => c !== "idempotency_key" || idempotencyKey !== null)
        .map((c) => `${c} = EXCLUDED.${c}`).join(", ");
      await q.query(
        `INSERT INTO booking_bookings (${BOOKING_COLS}) VALUES (${placeholders(list.length)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${sets}`,
        bookingParams(booking, idempotencyKey));
      return structuredClone(booking);
    });
  }

  async insertAudit(event) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO booking_audit_log (${AUDIT_COLS}) VALUES (${placeholders(5)}) ` +
          "ON CONFLICT (id) DO NOTHING RETURNING id",
        [event.id, event.action, event.entityId,
          JSON.stringify(event.detail ?? {}), event.at]);
      return rows.length > 0;
    });
  }

  async setKillSwitchFlag(flag, enabled, { by = null, reason = null, at } = {}) {
    return this.#run(async (q) => {
      await q.query(
        "INSERT INTO booking_kill_switch (flag, enabled, changed_by, reason, changed_at) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (flag) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, " +
          "reason = EXCLUDED.reason, changed_at = EXCLUDED.changed_at",
        [flag, Boolean(enabled), by, reason, at ?? new Date().toISOString()]);
    });
  }

  // ---------- snapshot / hydrate ----------

  async loadSnapshot() {
    return this.#run(async (q) => {
      const offerings = await q.query(
        `SELECT ${OFFERING_COLS} FROM booking_offerings ORDER BY created_at, id`);
      const availability = await q.query(
        `SELECT ${AVAILABILITY_COLS} FROM booking_availability ORDER BY created_at, id`);
      const blackouts = await q.query(
        `SELECT ${BLACKOUT_COLS} FROM booking_blackouts ORDER BY offering_id, date`);
      const slots = await q.query(
        `SELECT ${SLOT_COLS} FROM booking_slots ORDER BY start_at, id`);
      const bookings = await q.query(
        `SELECT ${BOOKING_COLS} FROM booking_bookings ORDER BY created_at, id`);
      const audit = await q.query(
        `SELECT ${AUDIT_COLS} FROM booking_audit_log ORDER BY created_at, id`);
      const killSwitch = await q.query(
        "SELECT flag, enabled FROM booking_kill_switch ORDER BY flag");
      return {
        offerings: offerings.rows.map(toOffering),
        availability: availability.rows.map(toAvailability),
        blackouts: blackouts.rows.map(toBlackout),
        slots: slots.rows.map(toSlot),
        bookings: bookings.rows.map(toBooking),
        idempotency: bookings.rows
          .filter((r) => r.idempotency_key)
          .map((r) => ({
            key: `${r.client_id}:${r.idempotency_key}`, bookingId: r.id,
          })),
        audit: audit.rows.map(toAudit),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.flag, Boolean(r.enabled)])),
      };
    });
  }

  /** Load a ready-to-use BookingService (pass one to fill it instead). */
  async hydrate(service = null, serviceOptions = {}) {
    const snapshot = await this.loadSnapshot();
    const svc = service ?? new BookingService({
      ...serviceOptions,
      killSwitch: serviceOptions.killSwitch ??
        new KillSwitch({ flags: snapshot.killSwitchFlags }),
    });
    for (const o of snapshot.offerings) {
      svc.offerings.set(o.id, o);
      svc.slugIndex.set(o.slug, o.id);
    }
    for (const r of snapshot.availability) svc.availability.set(r.id, r);
    for (const b of snapshot.blackouts) svc.blackouts.set(b.id, b);
    for (const s of snapshot.slots) svc.slots.set(s.id, s);
    for (const b of snapshot.bookings) {
      svc.bookings.set(b.id, b);
      if (b.paymentId) svc.paymentUse.set(b.paymentId, b.id);
      if (b.refundId) svc.refundUse.set(b.refundId, b.id);
    }
    for (const rec of snapshot.idempotency) {
      svc.idempotency.set(rec.key, rec.bookingId);
    }
    svc.audit.push(...snapshot.audit);
    return svc;
  }
}

export function createPostgresBookingStore(db) {
  return new PostgresBookingStore(db);
}

import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  assertCurrency, assertId, assertIntRange, assertIso, assertLocalDate, assertPriceMinor,
  assertSlug, assertText, assertTimezone, assertWallTime, optIntRange, optLocalDate, optText,
} from "./validation.js";

/**
 * Booking: online-session offering + weekly availability / blackouts ->
 * calendar slots -> booking (pending_payment hold -> confirmed) -> cancel /
 * reschedule / complete / no-show, with an explicit refund state machine.
 *
 * Honest by construction:
 * - A paid session is NEVER confirmed on a claim. Booking starts as
 *   `pending_payment` (a time-boxed hold) and confirms only when the injected
 *   paymentVerifier reports `succeeded` with the EXACT price/currency snapshot
 *   and matching client/offering. No verifier -> PAYMENT_VERIFIER_NOT_CONFIGURED.
 *   One paymentId confirms exactly one booking, ever.
 * - Cancellation never claims money moved. It computes the refund owed from
 *   the policy snapshot taken at booking time and sets refundStatus=pending;
 *   only `processRefund`, via the injected refundProcessor echoing the exact
 *   amount/currency/booking + a refundId, may set refundStatus=refunded.
 *   No processor -> stays pending, plainly. Host/admin cancel = 100% refund;
 *   client cancel follows the snapshot policy (full / partial / none).
 * - Capacity is counted from live state (confirmed + unexpired holds);
 *   expired holds release the slot lazily. A host cannot have two overlapping
 *   live slots, and a client cannot hold overlapping live bookings.
 * - The meeting link (meetingRef, supplied by the host — this module invents
 *   none) is revealed only to the client/host/admin of a confirmed/completed
 *   booking, never in public offering/slot listings.
 *
 * actorId / isAdmin are inputs from the parent's auth layer, not proof of
 * identity; the parent must authenticate and only then pass them.
 */
export const OFFERING_STATUSES = Object.freeze(["draft", "published", "archived"]);
export const SLOT_STATUSES = Object.freeze(["open", "closed", "cancelled"]);
export const BOOKING_STATUSES = Object.freeze([
  "pending_payment", "confirmed", "cancelled_by_client", "cancelled_by_host",
  "completed", "no_show_client", "no_show_host", "expired",
]);
export const REFUND_STATUSES = Object.freeze(["none", "not_eligible", "pending", "failed", "refunded"]);
const LIVE_BOOKING = new Set(["pending_payment", "confirmed"]);

/* ---- timezone: local wall time + IANA zone -> UTC instant (DST-aware) ---- */
function tzOffsetMs(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - utcMs;
}
export function zonedTimeToUtc(localDate, minutesOfDay, timeZone) {
  const [y, m, d] = localDate.split("-").map(Number);
  const wallAsUtc = Date.UTC(y, m - 1, d) + minutesOfDay * 60000;
  let utc = wallAsUtc - tzOffsetMs(wallAsUtc, timeZone);
  utc = wallAsUtc - tzOffsetMs(utc, timeZone); // re-check across a DST edge
  return new Date(utc).toISOString();
}
const addDays = (localDate, n) => {
  const [y, m, d] = localDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const weekdayOf = (localDate) => {
  const [y, m, d] = localDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sunday
};

export class BookingService {
  constructor({ now = () => new Date().toISOString(), idGen = (p) => `${p}_${randomUUID()}`,
                killSwitch = {}, paymentVerifier = null, refundProcessor = null,
                holdMinutes = 15 } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch instanceof KillSwitch ? killSwitch : new KillSwitch({ now, ...killSwitch });
    if (paymentVerifier !== null && typeof paymentVerifier !== "function")
      fail("VALIDATION_FAILED", "paymentVerifier must be a function or null");
    if (refundProcessor !== null && typeof refundProcessor !== "function")
      fail("VALIDATION_FAILED", "refundProcessor must be a function or null");
    this.paymentVerifier = paymentVerifier;
    this.refundProcessor = refundProcessor;
    this.holdMinutes = assertIntRange(holdMinutes, "holdMinutes", 1, 1440);
    this.offerings = new Map();     // id -> offering
    this.slugIndex = new Map();     // slug -> offeringId
    this.availability = new Map();  // id -> weekly window
    this.blackouts = new Map();     // id -> { offeringId, date, reason }
    this.slots = new Map();         // id -> slot
    this.bookings = new Map();      // id -> booking
    this.paymentUse = new Map();    // paymentId -> bookingId (exactly one use)
    this.refundUse = new Map();     // refundId -> bookingId (exactly one use)
    this.idempotency = new Map();   // `${clientId}:${key}` -> bookingId
    this.audit = [];
  }

  _audit(action, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("aud"), action, entityId, detail, at: this.now() });
  }
  listAudit() { return structuredClone(this.audit); }
  _nowMs() { return Date.parse(this.now()); }

  /* ---------------- helpers ---------------- */
  _offering(id) { const o = this.offerings.get(id); if (!o) fail("OFFERING_NOT_FOUND", `offering not found: ${id}`); return o; }
  _slot(id) { const s = this.slots.get(id); if (!s) fail("SLOT_NOT_FOUND", `slot not found: ${id}`); return s; }
  _booking(id) { const b = this.bookings.get(id); if (!b) fail("BOOKING_NOT_FOUND", `booking not found: ${id}`); return b; }
  _assertHost(offering, actorId, isAdmin) {
    assertId(actorId, "actorId");
    if (!isAdmin && actorId !== offering.hostId)
      fail("FORBIDDEN", "only the session host (or an admin) may do this");
  }
  /** Lazy hold expiry: an unpaid hold past its deadline is expired, slot freed. */
  _refreshHold(b) {
    if (b.status === "pending_payment" && this._nowMs() > Date.parse(b.holdExpiresAt)) {
      b.status = "expired"; b.updatedAt = this.now();
      this._audit("booking.hold_expired", b.id, { slotId: b.slotId, clientId: b.clientId });
    }
    return b;
  }
  _liveBookingsOfSlot(slotId) {
    return [...this.bookings.values()].filter((b) => b.slotId === slotId && LIVE_BOOKING.has(this._refreshHold(b).status));
  }
  _remaining(slot, offering) {
    return Math.max(0, offering.capacity - this._liveBookingsOfSlot(slot.id).length);
  }
  _hostSlotOverlap(hostId, startMs, endMs, exceptSlotId = null) {
    return [...this.slots.values()].find((s) => {
      if (s.id === exceptSlotId || s.status === "cancelled") return false;
      const o = this.offerings.get(s.offeringId);
      return o && o.hostId === hostId && startMs < Date.parse(s.endAt) && Date.parse(s.startAt) < endMs;
    }) ?? null;
  }
  _policyOf(o) {
    return { fullRefundBeforeHours: o.fullRefundBeforeHours,
             partialRefundBeforeHours: o.partialRefundBeforeHours,
             partialRefundPercent: o.partialRefundPercent };
  }
  _validatePolicy({ fullRefundBeforeHours, partialRefundBeforeHours, partialRefundPercent }) {
    assertIntRange(fullRefundBeforeHours, "fullRefundBeforeHours", 0, 24 * 365);
    const hasPartial = partialRefundBeforeHours !== null || partialRefundPercent !== null;
    if (hasPartial && (partialRefundBeforeHours === null || partialRefundPercent === null))
      fail("VALIDATION_FAILED", "partialRefundBeforeHours and partialRefundPercent must be set together");
    if (hasPartial) {
      assertIntRange(partialRefundBeforeHours, "partialRefundBeforeHours", 0, 24 * 365);
      assertIntRange(partialRefundPercent, "partialRefundPercent", 1, 99);
      if (partialRefundBeforeHours >= fullRefundBeforeHours)
        fail("VALIDATION_FAILED", "partialRefundBeforeHours must be < fullRefundBeforeHours");
    }
    return { fullRefundBeforeHours, partialRefundBeforeHours, partialRefundPercent };
  }

  /* ---------------- offerings ---------------- */
  createOffering({ actorId, slug, title, description = null, durationMinutes,
                   priceMinor = 0, currency = null, capacity = 1, bufferMinutes = 0,
                   minNoticeMinutes = 0, maxAdvanceDays = null,
                   fullRefundBeforeHours = 24, partialRefundBeforeHours = null,
                   partialRefundPercent = null, meetingRef = null } = {}) {
    this.killSwitch.assertEnabled("publishing");
    assertId(actorId, "actorId");
    assertSlug(slug);
    if (this.slugIndex.has(slug)) fail("SLUG_TAKEN", `slug already in use: ${slug}`);
    assertPriceMinor(priceMinor);
    const policy = this._validatePolicy({ fullRefundBeforeHours, partialRefundBeforeHours, partialRefundPercent });
    const o = {
      id: this.idGen("off"), slug, hostId: actorId,
      title: assertText(title, "title", 200), description: optText(description, "description"),
      durationMinutes: assertIntRange(durationMinutes, "durationMinutes", 5, 24 * 60),
      priceMinor, currency: assertCurrency(currency, priceMinor > 0),
      capacity: assertIntRange(capacity, "capacity", 1, 10000),
      bufferMinutes: assertIntRange(bufferMinutes, "bufferMinutes", 0, 24 * 60),
      minNoticeMinutes: assertIntRange(minNoticeMinutes, "minNoticeMinutes", 0, 60 * 24 * 365),
      maxAdvanceDays: optIntRange(maxAdvanceDays, "maxAdvanceDays", 1, 3650),
      ...policy, meetingRef: optText(meetingRef, "meetingRef", 2000),
      status: "draft", publishedAt: null, createdAt: this.now(), updatedAt: this.now(),
    };
    this.offerings.set(o.id, o);
    this.slugIndex.set(slug, o.id);
    this._audit("offering.created", o.id, { hostId: actorId, slug });
    return this._offeringView(o, actorId, false);
  }
  _offeringView(o, actorId = null, isAdmin = false) {
    const v = structuredClone(o);
    if (!isAdmin && actorId !== o.hostId) v.meetingRef = null; // never public
    return v;
  }
  getOffering(id, { actorId = null, isAdmin = false } = {}) {
    return this._offeringView(this._offering(id), actorId, isAdmin);
  }
  listOfferings({ hostId = null, status = null, actorId = null, isAdmin = false } = {}) {
    return [...this.offerings.values()]
      .filter((o) => (!hostId || o.hostId === hostId) && (!status || o.status === status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((o) => this._offeringView(o, actorId, isAdmin));
  }
  /** Price/policy edits apply to FUTURE bookings only; existing bookings keep
   *  their snapshot. Duration/capacity are frozen once slots exist. */
  updateOffering(id, { actorId, isAdmin = false, ...patch } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const o = this._offering(id);
    this._assertHost(o, actorId, isAdmin);
    const allowed = ["title", "description", "priceMinor", "currency", "meetingRef",
      "minNoticeMinutes", "maxAdvanceDays", "fullRefundBeforeHours",
      "partialRefundBeforeHours", "partialRefundPercent", "durationMinutes", "capacity", "bufferMinutes"];
    for (const k of Object.keys(patch))
      if (!allowed.includes(k)) fail("VALIDATION_FAILED", `field not updatable: ${k}`, { field: k });
    const hasSlots = [...this.slots.values()].some((s) => s.offeringId === id && s.status !== "cancelled");
    for (const k of ["durationMinutes", "capacity", "bufferMinutes"])
      if (patch[k] !== undefined && patch[k] !== o[k] && hasSlots)
        fail("OFFERING_HAS_SLOTS", `${k} is frozen once slots exist; create a new offering`, { field: k });
    const next = { ...o, ...patch };
    assertPriceMinor(next.priceMinor);
    next.currency = assertCurrency(next.currency, next.priceMinor > 0);
    Object.assign(next, this._validatePolicy(next));
    if (patch.title !== undefined) next.title = assertText(patch.title, "title", 200);
    if (patch.description !== undefined) next.description = optText(patch.description, "description");
    if (patch.meetingRef !== undefined) next.meetingRef = optText(patch.meetingRef, "meetingRef", 2000);
    if (patch.durationMinutes !== undefined) assertIntRange(patch.durationMinutes, "durationMinutes", 5, 24 * 60);
    if (patch.capacity !== undefined) assertIntRange(patch.capacity, "capacity", 1, 10000);
    if (patch.bufferMinutes !== undefined) assertIntRange(patch.bufferMinutes, "bufferMinutes", 0, 24 * 60);
    if (patch.minNoticeMinutes !== undefined) assertIntRange(patch.minNoticeMinutes, "minNoticeMinutes", 0, 60 * 24 * 365);
    if (patch.maxAdvanceDays !== undefined) optIntRange(patch.maxAdvanceDays, "maxAdvanceDays", 1, 3650);
    next.updatedAt = this.now();
    this.offerings.set(id, next);
    this._audit("offering.updated", id, { fields: Object.keys(patch) });
    return this._offeringView(next, actorId, isAdmin);
  }
  publishOffering(id, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const o = this._offering(id);
    this._assertHost(o, actorId, isAdmin);
    if (o.status === "archived") fail("INVALID_STATE", "an archived offering cannot be re-published");
    if (o.status !== "published") {
      o.status = "published"; o.publishedAt = this.now(); o.updatedAt = this.now();
      this._audit("offering.published", id, {});
    }
    return this._offeringView(o, actorId, isAdmin);
  }
  /** Archiving stops new bookings; existing bookings/slots are untouched. */
  archiveOffering(id, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const o = this._offering(id);
    this._assertHost(o, actorId, isAdmin);
    o.status = "archived"; o.updatedAt = this.now();
    this._audit("offering.archived", id, {});
    return this._offeringView(o, actorId, isAdmin);
  }

  /* ---------------- availability + blackouts ---------------- */
  addAvailability(offeringId, { actorId, isAdmin = false, weekday, startTime, endTime,
                                timezone, effectiveFrom = null, effectiveTo = null } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const o = this._offering(offeringId);
    this._assertHost(o, actorId, isAdmin);
    assertIntRange(weekday, "weekday", 0, 6);
    const startMin = assertWallTime(startTime, "startTime");
    const endMin = assertWallTime(endTime, "endTime", { allow24: true });
    if (endMin <= startMin) fail("VALIDATION_FAILED", "endTime must be after startTime (same local day)");
    if (endMin - startMin < o.durationMinutes)
      fail("VALIDATION_FAILED", "availability window is shorter than one session");
    const from = optLocalDate(effectiveFrom, "effectiveFrom");
    const to = optLocalDate(effectiveTo, "effectiveTo");
    if (from && to && to < from) fail("VALIDATION_FAILED", "effectiveTo must be >= effectiveFrom");
    const rule = { id: this.idGen("avl"), offeringId, weekday, startTime, endTime,
                   timezone: assertTimezone(timezone), effectiveFrom: from, effectiveTo: to,
                   createdAt: this.now() };
    this.availability.set(rule.id, rule);
    this._audit("availability.added", rule.id, { offeringId, weekday });
    return structuredClone(rule);
  }
  listAvailability(offeringId) {
    this._offering(offeringId);
    return [...this.availability.values()].filter((r) => r.offeringId === offeringId)
      .map((r) => structuredClone(r));
  }
  removeAvailability(ruleId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const rule = this.availability.get(ruleId);
    if (!rule) fail("AVAILABILITY_NOT_FOUND", `availability not found: ${ruleId}`);
    this._assertHost(this._offering(rule.offeringId), actorId, isAdmin);
    this.availability.delete(ruleId); // already-generated slots are unaffected
    this._audit("availability.removed", ruleId, { offeringId: rule.offeringId });
    return { removed: true, id: ruleId };
  }
  addBlackout(offeringId, { actorId, isAdmin = false, date, reason = null } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const o = this._offering(offeringId);
    this._assertHost(o, actorId, isAdmin);
    assertLocalDate(date, "date");
    const existing = [...this.blackouts.values()].find((b) => b.offeringId === offeringId && b.date === date);
    if (existing) return structuredClone(existing);
    const b = { id: this.idGen("blk"), offeringId, date,
                reason: optText(reason, "reason", 500), createdAt: this.now() };
    this.blackouts.set(b.id, b);
    this._audit("blackout.added", b.id, { offeringId, date });
    return structuredClone(b);
  }
  listBlackouts(offeringId) {
    this._offering(offeringId);
    return [...this.blackouts.values()].filter((b) => b.offeringId === offeringId)
      .sort((a, b) => a.date.localeCompare(b.date)).map((b) => structuredClone(b));
  }
  removeBlackout(blackoutId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const b = this.blackouts.get(blackoutId);
    if (!b) fail("BLACKOUT_NOT_FOUND", `blackout not found: ${blackoutId}`);
    this._assertHost(this._offering(b.offeringId), actorId, isAdmin);
    this.blackouts.delete(blackoutId);
    this._audit("blackout.removed", blackoutId, { offeringId: b.offeringId });
    return { removed: true, id: blackoutId };
  }

  /* ---------------- slots (the calendar) ---------------- */
  _newSlot(offering, startAt, meetingRef = null) {
    const slot = {
      id: this.idGen("slot"), offeringId: offering.id, startAt,
      endAt: new Date(Date.parse(startAt) + offering.durationMinutes * 60000).toISOString(),
      status: "open", meetingRef: optText(meetingRef, "meetingRef", 2000),
      cancelReason: null, createdAt: this.now(), updatedAt: this.now(),
    };
    this.slots.set(slot.id, slot);
    return slot;
  }
  _slotView(slot) {
    const o = this._offering(slot.offeringId);
    const booked = this._liveBookingsOfSlot(slot.id).length;
    const { meetingRef, ...rest } = structuredClone(slot); // never in slot views
    return { ...rest, hostId: o.hostId, capacity: o.capacity, bookedCount: booked,
             remainingCapacity: Math.max(0, o.capacity - booked),
             isFull: booked >= o.capacity, isPast: Date.parse(slot.startAt) <= this._nowMs() };
  }
  createSlot(offeringId, { actorId, isAdmin = false, startAt, meetingRef = null } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const o = this._offering(offeringId);
    this._assertHost(o, actorId, isAdmin);
    if (o.status === "archived") fail("OFFERING_ARCHIVED", "archived offering cannot take new slots");
    const start = assertIso(startAt, "startAt");
    const startMs = Date.parse(start), endMs = startMs + o.durationMinutes * 60000;
    if (startMs <= this._nowMs()) fail("SLOT_IN_PAST", "slot start must be in the future");
    const dup = [...this.slots.values()].find((s) => s.offeringId === offeringId
      && s.status !== "cancelled" && s.startAt === start);
    if (dup) fail("SLOT_ALREADY_EXISTS", "a live slot already exists at this start", { slotId: dup.id });
    const clash = this._hostSlotOverlap(o.hostId, startMs, endMs);
    if (clash) fail("HOST_SLOT_OVERLAP", "host already has a live slot overlapping this time", { slotId: clash.id });
    const slot = this._newSlot(o, start, meetingRef);
    this._audit("slot.created", slot.id, { offeringId, startAt: start });
    return this._slotView(slot);
  }
  /**
   * Materialise slots from weekly availability over a local-date range
   * (inclusive, <=92 days). Idempotent: existing live slots at the same start
   * are skipped, as are blackout dates, past starts, and starts that would
   * overlap another live slot of the same host. Counts say exactly what
   * happened — nothing is silently invented or dropped.
   * Note: a blackout added AFTER slots exist does not cancel them; the host
   * cancels those slots explicitly (cancelSlot refunds booked clients).
   */
  generateSlots(offeringId, { actorId, isAdmin = false, fromDate, toDate } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const o = this._offering(offeringId);
    this._assertHost(o, actorId, isAdmin);
    if (o.status === "archived") fail("OFFERING_ARCHIVED", "archived offering cannot take new slots");
    assertLocalDate(fromDate, "fromDate");
    assertLocalDate(toDate, "toDate");
    if (toDate < fromDate) fail("VALIDATION_FAILED", "toDate must be >= fromDate");
    const rules = [...this.availability.values()].filter((r) => r.offeringId === offeringId);
    if (!rules.length) fail("NO_AVAILABILITY", "add weekly availability before generating slots");
    const blackoutDates = new Set([...this.blackouts.values()]
      .filter((b) => b.offeringId === offeringId).map((b) => b.date));
    const out = { created: 0, skippedExisting: 0, skippedBlackout: 0,
                  skippedPast: 0, skippedHostOverlap: 0, slots: [] };
    let date = fromDate, days = 0;
    while (date <= toDate) {
      if (++days > 92) fail("VALIDATION_FAILED", "date range must be <= 92 days");
      for (const rule of rules) {
        if (rule.weekday !== weekdayOf(date)) continue;
        if (rule.effectiveFrom && date < rule.effectiveFrom) continue;
        if (rule.effectiveTo && date > rule.effectiveTo) continue;
        const startMin = assertWallTime(rule.startTime, "startTime");
        const endMin = assertWallTime(rule.endTime, "endTime", { allow24: true });
        const step = o.durationMinutes + o.bufferMinutes;
        for (let t = startMin; t + o.durationMinutes <= endMin; t += step) {
          if (blackoutDates.has(date)) { out.skippedBlackout++; continue; }
          const startAt = zonedTimeToUtc(date, t, rule.timezone);
          const startMs = Date.parse(startAt), endMs = startMs + o.durationMinutes * 60000;
          if (startMs <= this._nowMs()) { out.skippedPast++; continue; }
          const exists = [...this.slots.values()].some((s) => s.offeringId === offeringId
            && s.status !== "cancelled" && s.startAt === startAt);
          if (exists) { out.skippedExisting++; continue; }
          if (this._hostSlotOverlap(o.hostId, startMs, endMs)) { out.skippedHostOverlap++; continue; }
          const slot = this._newSlot(o, startAt);
          out.created++; out.slots.push(this._slotView(slot));
        }
      }
      date = addDays(date, 1);
    }
    out.slots.sort((a, b) => a.startAt.localeCompare(b.startAt));
    this._audit("slots.generated", offeringId, { fromDate, toDate, created: out.created });
    return out;
  }
  listSlots({ offeringId = null, hostId = null, from = null, to = null, onlyAvailable = false } = {}) {
    const fromMs = from ? Date.parse(assertIso(from, "from")) : null;
    const toMs = to ? Date.parse(assertIso(to, "to")) : null;
    return [...this.slots.values()]
      .filter((s) => s.status !== "cancelled")
      .filter((s) => !offeringId || s.offeringId === offeringId)
      .filter((s) => !hostId || this._offering(s.offeringId).hostId === hostId)
      .filter((s) => fromMs === null || Date.parse(s.startAt) >= fromMs)
      .filter((s) => toMs === null || Date.parse(s.startAt) < toMs)
      .sort((a, b) => a.startAt.localeCompare(b.startAt))
      .map((s) => this._slotView(s))
      .filter((v) => !onlyAvailable
        || (v.status === "open" && !v.isPast && v.remainingCapacity > 0
            && this._offering(v.offeringId).status === "published"));
  }
  getSlot(id) { return this._slotView(this._slot(id)); }
  closeSlot(id, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const slot = this._slot(id);
    this._assertHost(this._offering(slot.offeringId), actorId, isAdmin);
    if (slot.status === "cancelled") fail("INVALID_STATE", "a cancelled slot cannot be closed");
    slot.status = "closed"; slot.updatedAt = this.now(); // existing bookings stand
    this._audit("slot.closed", id, {});
    return this._slotView(slot);
  }
  reopenSlot(id, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const slot = this._slot(id);
    this._assertHost(this._offering(slot.offeringId), actorId, isAdmin);
    if (slot.status === "cancelled") fail("INVALID_STATE", "a cancelled slot cannot be reopened");
    if (Date.parse(slot.startAt) <= this._nowMs()) fail("SLOT_IN_PAST", "cannot reopen a past slot");
    slot.status = "open"; slot.updatedAt = this.now();
    this._audit("slot.reopened", id, {});
    return this._slotView(slot);
  }
  /** Cancelling a slot cancels every live booking on it as host-cancelled
   *  (100% refund owed where paid). Idempotent. */
  cancelSlot(id, { actorId, isAdmin = false, reason = null } = {}) {
    const slot = this._slot(id);
    const offering = this._offering(slot.offeringId);
    this._assertHost(offering, actorId, isAdmin);
    if (slot.status === "cancelled") return { slot: this._slotView(slot), cancelledBookings: [] };
    slot.status = "cancelled"; slot.cancelReason = optText(reason, "reason", 500);
    slot.updatedAt = this.now();
    const cancelled = this._liveBookingsOfSlot(id)
      .map((b) => this._applyCancel(b, "host", reason));
    this._audit("slot.cancelled", id, { bookings: cancelled.length });
    return { slot: this._slotView(slot), cancelledBookings: cancelled.map((b) => this._bookingView(b, actorId, isAdmin)) };
  }

  /* ---------------- bookings ---------------- */
  _bookingView(b, actorId = null, isAdmin = false) {
    this._refreshHold(b);
    const slot = this._slot(b.slotId);
    const offering = this._offering(b.offeringId);
    const v = structuredClone(b);
    v.startAt = slot.startAt; v.endAt = slot.endAt; v.hostId = offering.hostId;
    const entitled = isAdmin || actorId === b.clientId || actorId === offering.hostId;
    v.meetingRef = entitled && (b.status === "confirmed" || b.status === "completed")
      ? (slot.meetingRef ?? offering.meetingRef) : null;
    return v;
  }
  getBooking(id, { actorId = null, isAdmin = false } = {}) {
    const b = this._booking(id);
    const offering = this._offering(b.offeringId);
    if (!isAdmin && actorId !== b.clientId && actorId !== offering.hostId)
      fail("FORBIDDEN", "only the client, host, or an admin may view this booking");
    return this._bookingView(b, actorId, isAdmin);
  }
  listBookings({ actorId = null, isAdmin = false, clientId = null, hostId = null, status = null } = {}) {
    if (!isAdmin) {
      assertId(actorId, "actorId");
      if (clientId && clientId !== actorId) fail("FORBIDDEN", "cannot list another client's bookings");
      if (hostId && hostId !== actorId) fail("FORBIDDEN", "cannot list another host's bookings");
      if (!clientId && !hostId) clientId = actorId;
    }
    return [...this.bookings.values()]
      .map((b) => this._refreshHold(b))
      .filter((b) => !clientId || b.clientId === clientId)
      .filter((b) => !hostId || this._offering(b.offeringId).hostId === hostId)
      .filter((b) => !status || b.status === status)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((b) => this._bookingView(b, actorId, isAdmin));
  }
  _assertBookable(slot, offering, clientId, exceptBookingId = null) {
    if (offering.status !== "published") fail("OFFERING_NOT_PUBLISHED", "offering is not published");
    if (slot.status !== "open") fail("SLOT_NOT_OPEN", `slot is ${slot.status}`);
    const startMs = Date.parse(slot.startAt), nowMs = this._nowMs();
    if (startMs <= nowMs) fail("SLOT_IN_PAST", "slot has already started");
    if (startMs - nowMs < offering.minNoticeMinutes * 60000)
      fail("TOO_SOON", `bookings need at least ${offering.minNoticeMinutes} minutes notice`);
    if (offering.maxAdvanceDays !== null && startMs - nowMs > offering.maxAdvanceDays * 86400000)
      fail("TOO_FAR_AHEAD", `bookings open at most ${offering.maxAdvanceDays} days ahead`);
    const live = this._liveBookingsOfSlot(slot.id).filter((b) => b.id !== exceptBookingId);
    if (live.some((b) => b.clientId === clientId))
      fail("ALREADY_BOOKED", "client already holds a live booking on this slot");
    if (live.length >= offering.capacity) fail("SLOT_FULL", "slot is fully booked");
    const endMs = Date.parse(slot.endAt);
    const overlap = [...this.bookings.values()].find((b) => {
      if (b.id === exceptBookingId || b.clientId !== clientId) return false;
      if (!LIVE_BOOKING.has(this._refreshHold(b).status)) return false;
      const s = this._slot(b.slotId);
      return startMs < Date.parse(s.endAt) && Date.parse(s.startAt) < endMs;
    });
    if (overlap) fail("CLIENT_OVERLAP", "client already has a live booking overlapping this time",
      { bookingId: overlap.id });
  }
  book(slotId, { clientId, idempotencyKey = null, notes = null } = {}) {
    this.killSwitch.assertEnabled("booking");
    assertId(clientId, "clientId");
    const slot = this._slot(slotId);
    const offering = this._offering(slot.offeringId);
    if (clientId === offering.hostId) fail("FORBIDDEN", "the host cannot book their own session");
    if (idempotencyKey !== null) {
      assertId(idempotencyKey, "idempotencyKey");
      const priorId = this.idempotency.get(`${clientId}:${idempotencyKey}`);
      if (priorId) {
        const prior = this._refreshHold(this._booking(priorId));
        if (prior.slotId !== slotId)
          fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used for a different slot");
        return this._bookingView(prior, clientId);
      }
    }
    this._assertBookable(slot, offering, clientId);
    const paid = offering.priceMinor > 0;
    const b = {
      id: this.idGen("bkg"), slotId, offeringId: offering.id, clientId,
      status: paid ? "pending_payment" : "confirmed",
      priceMinor: offering.priceMinor, currency: offering.currency, // snapshot
      policy: this._policyOf(offering),                              // snapshot
      paymentId: null, paidAt: null,
      holdExpiresAt: paid ? new Date(this._nowMs() + this.holdMinutes * 60000).toISOString() : null,
      refundStatus: "none", refundAmountMinor: 0, refundId: null, refundedAt: null,
      refundReason: null, cancelledAt: null, cancelReason: null,
      notes: optText(notes, "notes", 2000),
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.bookings.set(b.id, b);
    if (idempotencyKey !== null) this.idempotency.set(`${clientId}:${idempotencyKey}`, b.id);
    this._audit("booking.created", b.id, { slotId, clientId, status: b.status });
    return this._bookingView(b, clientId);
  }
  async confirmPayment(bookingId, { paymentId, clientId } = {}) {
    this.killSwitch.assertEnabled("booking");
    const b = this._refreshHold(this._booking(bookingId));
    assertId(paymentId, "paymentId");
    assertId(clientId, "clientId");
    if (clientId !== b.clientId) fail("FORBIDDEN", "only the booking client may confirm its payment");
    if (b.status === "confirmed" && b.paymentId === paymentId) return this._bookingView(b, clientId);
    if (b.status === "expired")
      fail("HOLD_EXPIRED", "payment hold expired and the slot was released; book again (any captured payment must be refunded by the parent)");
    if (b.status !== "pending_payment") fail("INVALID_STATE", `cannot confirm payment for a ${b.status} booking`);
    if (this.paymentUse.has(paymentId)) fail("PAYMENT_ALREADY_USED", "this payment already confirmed another booking");
    if (!this.paymentVerifier)
      fail("PAYMENT_VERIFIER_NOT_CONFIGURED", "no paymentVerifier wired; booking stays pending_payment");
    const res = await this.paymentVerifier({
      paymentId, bookingId: b.id, slotId: b.slotId, offeringId: b.offeringId,
      clientId: b.clientId, amountMinor: b.priceMinor, currency: b.currency,
    });
    // Re-check after the await: hold may have expired / state may have moved.
    this._refreshHold(b);
    if (b.status !== "pending_payment") fail("INVALID_STATE", `booking became ${b.status} during verification`);
    if (this.paymentUse.has(paymentId)) fail("PAYMENT_ALREADY_USED", "this payment already confirmed another booking");
    if (!res || res.status !== "succeeded" || res.amountMinor !== b.priceMinor
        || res.currency !== b.currency || res.clientId !== b.clientId
        || res.offeringId !== b.offeringId)
      fail("PAYMENT_NOT_VERIFIED", "verifier did not confirm the exact amount/currency/client/offering");
    this.paymentUse.set(paymentId, b.id);
    b.paymentId = paymentId; b.paidAt = this.now(); b.holdExpiresAt = null;
    b.status = "confirmed"; b.updatedAt = this.now();
    this._audit("booking.payment_confirmed", b.id, { paymentId });
    return this._bookingView(b, clientId);
  }

  /* ---------------- cancel / refund / reschedule / outcomes ---------------- */
  /** Refund owed for a cancellation, from the booking's policy snapshot.
   *  Host/admin cancel: 100%. Client: full / partial (floored) / none by
   *  hours remaining before start. Unpaid or free: nothing owed. */
  _refundOwed(b, by) {
    if (!b.paymentId || b.priceMinor === 0) return { amountMinor: 0, refundStatus: "none" };
    if (by === "host") return { amountMinor: b.priceMinor, refundStatus: "pending" };
    const hoursLeft = (Date.parse(this._slot(b.slotId).startAt) - this._nowMs()) / 3600000;
    const p = b.policy;
    if (hoursLeft >= p.fullRefundBeforeHours)
      return { amountMinor: b.priceMinor, refundStatus: "pending" };
    if (p.partialRefundBeforeHours !== null && hoursLeft >= p.partialRefundBeforeHours) {
      const amountMinor = Math.floor(b.priceMinor * p.partialRefundPercent / 100);
      return amountMinor > 0 ? { amountMinor, refundStatus: "pending" }
                             : { amountMinor: 0, refundStatus: "not_eligible" };
    }
    return { amountMinor: 0, refundStatus: "not_eligible" };
  }
  _applyCancel(b, by, reason) {
    const owed = this._refundOwed(b, by);
    b.status = by === "host" ? "cancelled_by_host" : "cancelled_by_client";
    b.cancelledAt = this.now(); b.cancelReason = optText(reason, "reason", 500);
    b.refundStatus = owed.refundStatus;
    b.refundAmountMinor = owed.amountMinor;
    b.refundReason = owed.refundStatus === "pending" ? `cancelled_by_${by}` : null;
    b.holdExpiresAt = null; b.updatedAt = this.now();
    this._audit("booking.cancelled", b.id, { by, refundStatus: b.refundStatus, refundAmountMinor: b.refundAmountMinor });
    return b;
  }
  /** Cancellation is never kill-switch gated (see kill-switch.js). */
  cancelBooking(bookingId, { actorId, isAdmin = false, reason = null } = {}) {
    const b = this._refreshHold(this._booking(bookingId));
    assertId(actorId, "actorId");
    const offering = this._offering(b.offeringId);
    const by = (isAdmin || actorId === offering.hostId) ? "host"
             : actorId === b.clientId ? "client" : null;
    if (!by) fail("FORBIDDEN", "only the client, host, or an admin may cancel this booking");
    if (b.status === "cancelled_by_client" || b.status === "cancelled_by_host")
      return this._bookingView(b, actorId, isAdmin); // idempotent, no double refund
    if (!LIVE_BOOKING.has(b.status)) fail("INVALID_STATE", `a ${b.status} booking cannot be cancelled`);
    if (Date.parse(this._slot(b.slotId).startAt) <= this._nowMs())
      fail("SESSION_ALREADY_STARTED", "session already started; mark completed/no-show instead");
    this._applyCancel(b, by, reason);
    return this._bookingView(b, actorId, isAdmin);
  }
  /**
   * Execute an owed refund through the injected refundProcessor. Only an
   * exact echo (succeeded + amount + currency + bookingId + refundId) marks
   * the booking refunded. A processor failure/decline leaves refundStatus
   * `failed` and retryable; no processor leaves it `pending`, plainly.
   */
  async processRefund(bookingId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("refunds");
    const b = this._booking(bookingId);
    const offering = this._offering(b.offeringId);
    this._assertHost(offering, actorId, isAdmin);
    if (b.refundStatus === "refunded") return this._bookingView(b, actorId, isAdmin);
    if (b.refundStatus !== "pending" && b.refundStatus !== "failed")
      fail("NO_REFUND_OWED", `no refund owed (refundStatus=${b.refundStatus})`);
    if (!this.refundProcessor)
      fail("REFUND_PROCESSOR_NOT_CONFIGURED", "no refundProcessor wired; refund stays pending");
    let res = null, processorError = null;
    try {
      res = await this.refundProcessor({
        bookingId: b.id, paymentId: b.paymentId, clientId: b.clientId,
        amountMinor: b.refundAmountMinor, currency: b.currency, reason: b.refundReason,
      });
    } catch (e) { processorError = e?.code ?? e?.message ?? "processor_error"; }
    if (b.refundStatus === "refunded") return this._bookingView(b, actorId, isAdmin); // raced
    if (!res || res.status !== "succeeded" || res.amountMinor !== b.refundAmountMinor
        || res.currency !== b.currency || res.bookingId !== b.id || !res.refundId
        || (this.refundUse.has(res.refundId) && this.refundUse.get(res.refundId) !== b.id)) {
      b.refundStatus = "failed"; b.updatedAt = this.now();
      this._audit("booking.refund_failed", b.id, { processorError, amountMinor: b.refundAmountMinor });
      fail("REFUND_NOT_CONFIRMED", "processor did not confirm the exact refund; status=failed, retryable",
        { processorError });
    }
    this.refundUse.set(res.refundId, b.id);
    b.refundId = res.refundId; b.refundStatus = "refunded"; b.refundedAt = this.now();
    b.updatedAt = this.now();
    this._audit("booking.refunded", b.id, { refundId: res.refundId, amountMinor: b.refundAmountMinor });
    return this._bookingView(b, actorId, isAdmin);
  }
  /** Move a live booking to another slot of the same offering. Payment and
   *  policy snapshot carry over. Client reschedule must beat the full-refund
   *  cutoff of the original slot; host/admin may reschedule any time before
   *  the original start. */
  rescheduleBooking(bookingId, { actorId, isAdmin = false, newSlotId } = {}) {
    this.killSwitch.assertEnabled("booking");
    const b = this._refreshHold(this._booking(bookingId));
    assertId(actorId, "actorId");
    const offering = this._offering(b.offeringId);
    const isHostSide = isAdmin || actorId === offering.hostId;
    if (!isHostSide && actorId !== b.clientId)
      fail("FORBIDDEN", "only the client, host, or an admin may reschedule this booking");
    if (!LIVE_BOOKING.has(b.status)) fail("INVALID_STATE", `a ${b.status} booking cannot be rescheduled`);
    const oldSlot = this._slot(b.slotId);
    if (Date.parse(oldSlot.startAt) <= this._nowMs())
      fail("SESSION_ALREADY_STARTED", "session already started");
    if (!isHostSide) {
      const hoursLeft = (Date.parse(oldSlot.startAt) - this._nowMs()) / 3600000;
      if (hoursLeft < b.policy.fullRefundBeforeHours)
        fail("RESCHEDULE_TOO_LATE", `client reschedule needs >= ${b.policy.fullRefundBeforeHours}h notice`);
    }
    const newSlot = this._slot(newSlotId);
    if (newSlot.id === oldSlot.id) return this._bookingView(b, actorId, isAdmin);
    if (newSlot.offeringId !== b.offeringId)
      fail("VALIDATION_FAILED", "new slot belongs to a different offering");
    this._assertBookable(newSlot, offering, b.clientId, b.id);
    const fromSlotId = b.slotId;
    b.slotId = newSlot.id; b.updatedAt = this.now();
    this._audit("booking.rescheduled", b.id, { fromSlotId, toSlotId: newSlot.id });
    return this._bookingView(b, actorId, isAdmin);
  }
  markCompleted(bookingId, { actorId, isAdmin = false } = {}) {
    this.killSwitch.assertEnabled("module");
    const b = this._refreshHold(this._booking(bookingId));
    this._assertHost(this._offering(b.offeringId), actorId, isAdmin);
    if (b.status === "completed") return this._bookingView(b, actorId, isAdmin);
    if (b.status !== "confirmed") fail("INVALID_STATE", `a ${b.status} booking cannot be completed`);
    if (this._nowMs() < Date.parse(this._slot(b.slotId).startAt))
      fail("SESSION_NOT_STARTED", "cannot complete a session before it starts");
    b.status = "completed"; b.updatedAt = this.now();
    this._audit("booking.completed", b.id, {});
    return this._bookingView(b, actorId, isAdmin);
  }
  /** who="client": no refund. who="host": 100% refund owed (pending). */
  markNoShow(bookingId, { actorId, isAdmin = false, who, graceMinutes = 15 } = {}) {
    this.killSwitch.assertEnabled("module");
    const b = this._refreshHold(this._booking(bookingId));
    this._assertHost(this._offering(b.offeringId), actorId, isAdmin);
    if (who !== "client" && who !== "host") fail("VALIDATION_FAILED", "who must be 'client' or 'host'");
    assertIntRange(graceMinutes, "graceMinutes", 0, 24 * 60);
    if (b.status !== "confirmed") fail("INVALID_STATE", `a ${b.status} booking cannot be marked no-show`);
    if (this._nowMs() < Date.parse(this._slot(b.slotId).startAt) + graceMinutes * 60000)
      fail("SESSION_NOT_STARTED", `no-show needs start + ${graceMinutes}m grace`);
    b.status = who === "host" ? "no_show_host" : "no_show_client";
    if (who === "host" && b.paymentId && b.priceMinor > 0) {
      b.refundStatus = "pending"; b.refundAmountMinor = b.priceMinor;
      b.refundReason = "host_no_show";
    } else if (b.paymentId) {
      b.refundStatus = "not_eligible"; b.refundAmountMinor = 0;
    }
    b.updatedAt = this.now();
    this._audit("booking.no_show", b.id, { who, refundStatus: b.refundStatus });
    return this._bookingView(b, actorId, isAdmin);
  }

  /* ---------------- reporting ---------------- */
  /** Recorded state only. Money is per-currency, never summed across
   *  currencies; pending/failed refunds are reported, not deducted. */
  summary() {
    const byStatus = Object.fromEntries(BOOKING_STATUSES.map((s) => [s, 0]));
    const money = {};
    for (const b of this.bookings.values()) {
      this._refreshHold(b);
      byStatus[b.status]++;
      if (!b.paymentId || !b.currency) continue;
      const m = money[b.currency] ??= { grossVerifiedMinor: 0, refundedMinor: 0,
        refundPendingMinor: 0, refundFailedMinor: 0, netMinor: 0 };
      m.grossVerifiedMinor += b.priceMinor;
      if (b.refundStatus === "refunded") m.refundedMinor += b.refundAmountMinor;
      if (b.refundStatus === "pending") m.refundPendingMinor += b.refundAmountMinor;
      if (b.refundStatus === "failed") m.refundFailedMinor += b.refundAmountMinor;
      m.netMinor = m.grossVerifiedMinor - m.refundedMinor;
    }
    return {
      source: "recorded_bookings_only",
      offerings: this.offerings.size,
      slots: [...this.slots.values()].filter((s) => s.status !== "cancelled").length,
      bookingsByStatus: byStatus, money,
    };
  }
}

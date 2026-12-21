// Steps 536-540 online booking. New disjoint submodule; the existing
// booking module is read-only and untouched. Digital services only
// (online session, live-class seat, digital consultation): physical
// kinds are rejected, never silently accepted.
//
// Slot integrity: every mutation is a synchronous check-and-set in this
// reference store, so two confirms cannot interleave inside one process;
// seats are numbered 1..capacity and a seat number is held by at most one
// live booking (the migration carries the same rule as a partial unique
// index for the database store). Holds expire and free their seat, and
// the waitlist is promoted strictly first-in-first-out into a fresh hold
// only the promoted booker can confirm.
//
// Payment port is UNBOUND by default (pending): a paid booking stays
// held/pending_payment and confirm fails honestly with
// PAYMENT_PORT_UNBOUND -- never a fake confirmation. When the host binds
// a port it must echo the exact amount/currency/booking, and one
// paymentId confirms exactly one booking ever. Cancellation records the
// refund owed; with no refund port bound it stays "pending", never
// "refunded".
//
// Child safety: age band and guardian consent come from the host session
// context, never from the request body. A minor may book only a slot that
// explicitly allows minors, only with guardian consent on the session,
// and such a slot must declare guardian-welcome plus a recorded-or-
// guardian-present session policy. Free-text notes and contact details
// are not accepted anywhere, so no off-platform contact channel opens.
//
// Tenant isolation: every entity carries tenantId; cross-tenant access
// answers NOT_FOUND (no existence leak). Actor, tenant, role, age band
// and consent are host-session inputs -- body copies are forbidden.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const SERVICE_KINDS = Object.freeze(["online_session", "live_class_seat", "digital_consultation"]);
export const SLOT_STATES = Object.freeze(["open", "closed", "cancelled"]);
export const BOOKING_STATES = Object.freeze([
  "held", "pending_payment", "confirmed", "cancelled", "expired", "completed", "no_show",
]);
const LIVE = new Set(["held", "pending_payment", "confirmed"]);
const PROVIDER_ROLES = new Set(["provider", "teacher", "consultant", "institution_admin"]);
const FORBIDDEN = new Set([
  "tenantId", "actorId", "role", "ageBand", "guardianConsent", "isAdmin",
  "paymentStatus", "paid", "confirmed", "seatNo", "capacityOverride",
  "joinRef", "meetingLink", "notes", "note", "email", "phone", "contact",
  "refundStatus", "refundOwedMinor", "providerId", "bookerId",
]);
const CONTACT = /[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|www\.|(?:\+?\d[\s-]?){7,}\d/;
const isStr = (v) => typeof v === "string" && v.trim().length > 0;

function rejectForbidden(input) {
  for (const k of Object.keys(input ?? {}))
    if (FORBIDDEN.has(k)) fail("FORBIDDEN_FIELD", `field not accepted: ${k}`);
}
function actorOf(actor) {
  if (!actor || !isStr(actor.tenantId) || !isStr(actor.actorId))
    fail("FORBIDDEN", "host session tenant and actor are required", 403);
  return {
    tenantId: actor.tenantId, actorId: actor.actorId,
    role: actor.role ?? "learner",
    ageBand: actor.ageBand ?? "unknown",
    guardianConsent: actor.guardianConsent === true,
  };
}

export function createOnlineBookingService({
  now = () => Date.now(),
  idGen = (p) => `${p}_${randomUUID()}`,
  paymentPort = null,          // UNBOUND by default: pending, honest failure
  refundPort = null,           // UNBOUND by default: refunds stay owed/pending
  holdTtlMs = 15 * 60 * 1000,
  maxActiveHoldsPerActor = 3,
  writesEnabled = true,
} = {}) {
  if (paymentPort !== null && typeof paymentPort?.verify !== "function")
    fail("VALIDATION", "paymentPort must expose verify() or be null");
  if (refundPort !== null && typeof refundPort?.send !== "function")
    fail("VALIDATION", "refundPort must expose send() or be null");
  const slots = new Map();       // id -> slot (tenantId inside; lookup checks tenant)
  const bookings = new Map();    // id -> booking
  const waitlist = [];           // FIFO entries {id, tenantId, slotId, bookerId, state}
  const auditLog = [];           // {seq, tenantId, type, actorId, slotId, bookingId}
  const idempotency = new Map(); // tenant\0actor\0op\0key -> bookingId
  const usedPaymentIds = new Set();
  const usedRefundIds = new Set();
  let seq = 0;
  const audit = (tenantId, type, actorId, slotId, bookingId = null) =>
    auditLog.push({ seq: ++seq, tenantId, type, actorId, slotId, bookingId });
  const assertWrites = () => { if (!writesEnabled) fail("MODULE_DISABLED", "writes disabled", 503); };

  const slotIn = (a, slotId) => {
    const s = slots.get(slotId);
    if (!s || s.tenantId !== a.tenantId) fail("NOT_FOUND", "slot not found", 404);
    return s;
  };
  const bookingIn = (a, bookingId) => {
    const b = bookings.get(bookingId);
    if (!b || b.tenantId !== a.tenantId) fail("NOT_FOUND", "booking not found", 404);
    return b;
  };
  const liveBookings = (slotId) => [...bookings.values()].filter((b) => b.slotId === slotId && LIVE.has(b.state));
  const takenSeats = (slotId) => new Set(liveBookings(slotId).map((b) => b.seatNo));

  // Expire stale holds, then promote the waitlist FIFO into freed seats.
  function sweep(slot) {
    const t = now();
    for (const b of liveBookings(slot.id)) {
      if ((b.state === "held" || b.state === "pending_payment") && b.holdExpiresAtMs <= t) {
        b.state = "expired"; b.seatNo = null;
        audit(slot.tenantId, "hold_expired", "system", slot.id, b.id);
      }
    }
    promote(slot);
  }
  function promote(slot) {
    if (slot.state !== "open" || slot.startsAtMs <= now()) return;
    for (const w of waitlist) {
      if (w.slotId !== slot.id || w.state !== "waiting") continue;
      const taken = takenSeats(slot.id);
      if (taken.size >= slot.capacity) return;
      const seatNo = firstFreeSeat(slot, taken);
      const b = newBooking(slot, w.bookerId, seatNo, w.ageBand);
      w.state = "promoted"; w.bookingId = b.id;
      audit(slot.tenantId, "waitlist_promoted", "system", slot.id, b.id);
    }
  }
  const firstFreeSeat = (slot, taken) => {
    for (let n = 1; n <= slot.capacity; n++) if (!taken.has(n)) return n;
    return null;
  };
  function newBooking(slot, bookerId, seatNo, ageBand) {
    const b = {
      id: idGen("obk"), tenantId: slot.tenantId, slotId: slot.id, bookerId,
      seatNo, state: slot.priceMinor > 0 ? "pending_payment" : "held",
      priceMinor: slot.priceMinor, currency: slot.currency,
      holdExpiresAtMs: now() + holdTtlMs, paymentId: null,
      refundOwedMinor: 0, refundStatus: "none", ageBand,
      rescheduledFromSlotId: null,
    };
    bookings.set(b.id, b);
    return b;
  }
  const publicSlot = (s) => {
    const taken = takenSeats(s.id).size;
    return {
      id: s.id, tenantId: s.tenantId, providerId: s.providerId, kind: s.kind,
      titleBn: s.titleBn, titleEn: s.titleEn, startsAt: s.startsAt, endsAt: s.endsAt,
      capacity: s.capacity, seatsTaken: taken, seatsFree: Math.max(0, s.capacity - taken),
      priceMinor: s.priceMinor, currency: s.currency, state: s.state,
      allowsMinor: s.allowsMinor, providerWithdrawn: s.providerWithdrawn,
      // joinRef is never in a listing; see getJoinRef.
    };
  };
  const publicBooking = (b) => ({
    id: b.id, tenantId: b.tenantId, slotId: b.slotId, bookerId: b.bookerId,
    seatNo: b.seatNo, state: b.state, priceMinor: b.priceMinor, currency: b.currency,
    holdExpiresAt: LIVE.has(b.state) && b.state !== "confirmed"
      ? new Date(b.holdExpiresAtMs).toISOString() : null,
    refundOwedMinor: b.refundOwedMinor, refundStatus: b.refundStatus,
    rescheduledFromSlotId: b.rescheduledFromSlotId,
  });
  function assertChildSafety(a, slot) {
    if (a.ageBand === "minor") {
      if (!slot.allowsMinor || !a.guardianConsent)
        fail("CHILD_SAFETY", "minor booking needs an allows-minor slot and guardian consent", 403);
    } else if (a.ageBand !== "adult") {
      // Unknown age band cannot book a minor-allowed (safeguarded) slot
      // either; the host must establish age band first.
      fail("CHILD_SAFETY", "age band must be established by the host session", 403);
    }
  }
  function assertBookable(a, slot) {
    sweep(slot);
    if (slot.state !== "open") fail("SLOT_CLOSED", "slot is not open", 409);
    if (slot.startsAtMs <= now()) fail("SLOT_PAST", "slot already started", 409);
    assertChildSafety(a, slot);
  }

  return {
    paymentBound: paymentPort !== null,
    refundBound: refundPort !== null,

    createSlot(actor, input = {}) {
      const a = actorOf(actor); assertWrites(); rejectForbidden(input);
      if (!PROVIDER_ROLES.has(a.role)) fail("FORBIDDEN", "only a provider can open a slot", 403);
      if (!SERVICE_KINDS.includes(input.kind))
        fail("DIGITAL_ONLY", `kind must be one of ${SERVICE_KINDS.join(",")}`);
      if (!isStr(input.titleBn) && !isStr(input.titleEn)) fail("VALIDATION", "a Bangla or English title is required");
      for (const f of ["titleBn", "titleEn"]) {
        if (input[f] !== undefined && (!isStr(input[f]) || input[f].length > 200)) fail("VALIDATION", `${f} invalid`);
        if (input[f] && CONTACT.test(input[f])) fail("VALIDATION", `${f} must not carry contact details`);
      }
      const startsAtMs = Date.parse(input.startsAt), endsAtMs = Date.parse(input.endsAt);
      if (!Number.isFinite(startsAtMs) || !Number.isFinite(endsAtMs) || endsAtMs <= startsAtMs)
        fail("VALIDATION", "startsAt/endsAt invalid");
      if (startsAtMs <= now()) fail("VALIDATION", "slot must start in the future");
      if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 500)
        fail("VALIDATION", "capacity must be an integer 1..500");
      const priceMinor = input.priceMinor ?? 0;
      if (!Number.isInteger(priceMinor) || priceMinor < 0) fail("VALIDATION", "priceMinor must be a non-negative integer");
      const currency = input.currency ?? "BDT";
      if (!/^[A-Z]{3}$/.test(currency)) fail("VALIDATION", "currency invalid");
      // Join reference is host/provider supplied, never invented here.
      if (!isStr(input.joinReference) || input.joinReference.length > 500)
        fail("VALIDATION", "joinReference (provider supplied) is required");
      const allowsMinor = input.allowsMinor === true;
      if (allowsMinor && !(input.guardianWelcome === true &&
          ["recorded", "guardian_present", "recorded_and_guardian_present"].includes(input.safeguardingPolicy)))
        fail("CHILD_SAFETY", "minor-allowed slots need guardianWelcome and a safeguardingPolicy", 403);
      // A provider cannot run two overlapping live slots (double-booked host).
      for (const s of slots.values()) {
        if (s.tenantId === a.tenantId && s.providerId === a.actorId && s.state === "open" &&
            startsAtMs < s.endsAtMs && s.startsAtMs < endsAtMs)
          fail("VALIDATION", "provider already has an overlapping open slot", 409);
      }
      const slot = {
        id: idGen("osl"), tenantId: a.tenantId, providerId: a.actorId, kind: input.kind,
        titleBn: input.titleBn?.trim() ?? null, titleEn: input.titleEn?.trim() ?? null,
        startsAt: new Date(startsAtMs).toISOString(), endsAt: new Date(endsAtMs).toISOString(),
        startsAtMs, endsAtMs, capacity: input.capacity, priceMinor, currency,
        state: "open", allowsMinor, guardianWelcome: input.guardianWelcome === true,
        safeguardingPolicy: allowsMinor ? input.safeguardingPolicy : null,
        joinReference: input.joinReference, providerWithdrawn: false,
        fullRefundBeforeMs: Number.isInteger(input.fullRefundBeforeMs) && input.fullRefundBeforeMs >= 0
          ? input.fullRefundBeforeMs : 24 * 3600 * 1000,
        partialRefundPercent: Number.isInteger(input.partialRefundPercent) &&
          input.partialRefundPercent >= 0 && input.partialRefundPercent <= 100
          ? input.partialRefundPercent : 50,
      };
      slots.set(slot.id, slot);
      audit(a.tenantId, "slot_created", a.actorId, slot.id);
      return publicSlot(slot);
    },

    listAvailability(actor, { kind } = {}) {
      const a = actorOf(actor);
      const out = [];
      for (const s of slots.values()) {
        if (s.tenantId !== a.tenantId) continue;
        sweep(s);
        if (s.state !== "open" || s.startsAtMs <= now()) continue;
        if (kind && s.kind !== kind) continue;
        out.push(publicSlot(s));
      }
      out.sort((x, y) => x.startsAt.localeCompare(y.startsAt));
      return { slots: out, total: out.length };
    },

    hold(actor, slotId, input = {}) {
      const a = actorOf(actor); assertWrites(); rejectForbidden(input);
      if (PROVIDER_ROLES.has(a.role) && a.role !== "institution_admin")
        fail("FORBIDDEN", "providers do not book their own catalogue", 403);
      const slot = slotIn(a, slotId);
      if (slot.providerId === a.actorId) fail("FORBIDDEN", "cannot book your own slot", 403);
      const idemKey = isStr(input.idempotencyKey)
        ? `${a.tenantId}\0${a.actorId}\0hold\0${input.idempotencyKey}` : null;
      if (idemKey && idempotency.has(idemKey)) {
        const prev = bookings.get(idempotency.get(idemKey));
        if (prev) { sweep(slot); return publicBooking(prev); }
      }
      assertBookable(a, slot);
      const mine = [...bookings.values()].filter((b) =>
        b.tenantId === a.tenantId && b.bookerId === a.actorId && LIVE.has(b.state));
      if (mine.some((b) => b.slotId === slot.id))
        fail("ALREADY_BOOKED", "already booked in this slot", 409);
      // No overlapping live bookings for one booker across slots.
      for (const b of mine) {
        const other = slots.get(b.slotId);
        if (other && slot.startsAtMs < other.endsAtMs && other.startsAtMs < slot.endsAtMs)
          fail("ALREADY_BOOKED", "overlapping live booking exists", 409);
      }
      if (mine.filter((b) => b.state !== "confirmed").length >= maxActiveHoldsPerActor)
        fail("HOLD_LIMIT", "too many active holds", 429);
      const taken = takenSeats(slot.id);
      if (taken.size >= slot.capacity) fail("SLOT_FULL", "slot is full", 409);
      const b = newBooking(slot, a.actorId, firstFreeSeat(slot, taken), a.ageBand);
      if (idemKey) idempotency.set(idemKey, b.id);
      audit(a.tenantId, "hold_created", a.actorId, slot.id, b.id);
      return publicBooking(b);
    },

    async confirm(actor, bookingId, input = {}) {
      const a = actorOf(actor); assertWrites(); rejectForbidden(input);
      const b = bookingIn(a, bookingId);
      const slot = slotIn(a, b.slotId);
      sweep(slot);
      if (b.bookerId !== a.actorId) fail("FORBIDDEN", "only the booker can confirm", 403);
      if (b.state === "confirmed") return publicBooking(b); // idempotent re-confirm
      if (b.state === "expired") fail("HOLD_EXPIRED", "hold expired", 409);
      if (!LIVE.has(b.state)) fail("INVALID_STATE", `cannot confirm a ${b.state} booking`, 409);
      if (b.priceMinor === 0) {
        b.state = "confirmed";
        audit(a.tenantId, "booking_confirmed_free", a.actorId, slot.id, b.id);
        return publicBooking(b);
      }
      // Paid: payment port unbound by default -> honest pending, seat held.
      if (paymentPort === null)
        fail("PAYMENT_PORT_UNBOUND", "payment port is not bound yet", 503);
      if (!isStr(input.paymentId)) fail("VALIDATION", "paymentId is required");
      if (usedPaymentIds.has(input.paymentId))
        fail("PAYMENT_NOT_VERIFIED", "paymentId already used", 409);
      let verdict;
      try {
        verdict = await paymentPort.verify({
          paymentId: input.paymentId, bookingId: b.id,
          amountMinor: b.priceMinor, currency: b.currency,
        });
      } catch { verdict = null; }
      // The hold may have expired while verification was in flight; a
      // late success must not resurrect a freed seat (double-book guard).
      sweep(slot);
      if (b.state === "expired") fail("HOLD_EXPIRED", "hold expired during payment verification", 409);
      if (!verdict || verdict.status !== "succeeded" ||
          verdict.amountMinor !== b.priceMinor || verdict.currency !== b.currency ||
          verdict.bookingId !== b.id)
        fail("PAYMENT_NOT_VERIFIED", "payment echo mismatch", 402);
      usedPaymentIds.add(input.paymentId);
      b.paymentId = input.paymentId;
      b.state = "confirmed";
      audit(a.tenantId, "booking_confirmed_paid", a.actorId, slot.id, b.id);
      return publicBooking(b);
    },

    cancel(actor, bookingId, input = {}) {
      const a = actorOf(actor); rejectForbidden(input); // cancel works even if writes disabled
      const b = bookingIn(a, bookingId);
      const slot = slotIn(a, b.slotId);
      sweep(slot);
      const isBooker = b.bookerId === a.actorId;
      const isProvider = slot.providerId === a.actorId && PROVIDER_ROLES.has(a.role);
      const isAdmin = a.role === "institution_admin" || a.role === "platform_admin";
      if (!isBooker && !isProvider && !isAdmin) fail("FORBIDDEN", "cannot cancel this booking", 403);
      if (b.state === "cancelled") return publicBooking(b); // idempotent, no second refund
      if (!LIVE.has(b.state)) fail("INVALID_STATE", `cannot cancel a ${b.state} booking`, 409);
      const wasConfirmed = b.state === "confirmed";
      b.state = "cancelled"; b.seatNo = null;
      if (wasConfirmed && b.priceMinor > 0 && b.paymentId) {
        const msBefore = slot.startsAtMs - now();
        const percent = (!isBooker || msBefore >= slot.fullRefundBeforeMs)
          ? 100 : slot.partialRefundPercent;
        b.refundOwedMinor = Math.floor((b.priceMinor * percent) / 100);
        b.refundStatus = b.refundOwedMinor > 0 ? "pending" : "not_eligible";
      } else {
        b.refundOwedMinor = 0; b.refundStatus = "none";
      }
      audit(a.tenantId, "booking_cancelled", a.actorId, slot.id, b.id);
      promote(slot);
      return publicBooking(b);
    },

    async processRefund(actor, bookingId, input = {}) {
      const a = actorOf(actor); rejectForbidden(input);
      const b = bookingIn(a, bookingId);
      const slot = slotIn(a, b.slotId);
      if (!(slot.providerId === a.actorId || a.role === "institution_admin" || a.role === "platform_admin"))
        fail("FORBIDDEN", "only provider/admin can process a refund", 403);
      if (b.refundStatus === "refunded") return publicBooking(b);
      if (b.refundStatus !== "pending") fail("INVALID_STATE", "no refund is pending", 409);
      if (refundPort === null) fail("REFUND_PORT_UNBOUND", "refund port is not bound yet", 503);
      let verdict;
      try {
        verdict = await refundPort.send({
          bookingId: b.id, amountMinor: b.refundOwedMinor, currency: b.currency,
        });
      } catch { verdict = null; }
      if (!verdict || verdict.status !== "succeeded" || !isStr(verdict.refundId) ||
          verdict.amountMinor !== b.refundOwedMinor || verdict.currency !== b.currency ||
          verdict.bookingId !== b.id || usedRefundIds.has(verdict.refundId)) {
        b.refundStatus = "pending"; // stays owed, retryable; never fake-refunded
        fail("PAYMENT_NOT_VERIFIED", "refund echo mismatch; refund stays pending", 402);
      }
      usedRefundIds.add(verdict.refundId);
      b.refundStatus = "refunded";
      audit(a.tenantId, "refund_sent", a.actorId, slot.id, b.id);
      return publicBooking(b);
    },

    reschedule(actor, bookingId, input = {}) {
      const a = actorOf(actor); assertWrites(); rejectForbidden(input);
      const b = bookingIn(a, bookingId);
      if (b.bookerId !== a.actorId) fail("FORBIDDEN", "only the booker can reschedule", 403);
      const from = slotIn(a, b.slotId);
      const to = slotIn(a, input.toSlotId);
      sweep(from); sweep(to);
      if (!LIVE.has(b.state)) fail("INVALID_STATE", `cannot reschedule a ${b.state} booking`, 409);
      if (to.id === from.id) return publicBooking(b);
      if (to.providerId === a.actorId) fail("FORBIDDEN", "cannot book your own slot", 403);
      assertBookable(a, to);
      if (liveBookings(to.id).some((x) => x.bookerId === a.actorId))
        fail("ALREADY_BOOKED", "already booked in target slot", 409);
      // Price must match the snapshot, else cancel+rebook (no silent repricing).
      if (to.priceMinor !== b.priceMinor || to.currency !== b.currency)
        fail("VALIDATION", "target slot price differs; cancel and rebook instead", 409);
      const taken = takenSeats(to.id);
      if (taken.size >= to.capacity) fail("SLOT_FULL", "target slot is full; original booking kept", 409);
      // Atomic move: all checks passed before any state changes.
      const seatNo = firstFreeSeat(to, taken);
      b.rescheduledFromSlotId = from.id;
      b.slotId = to.id; b.seatNo = seatNo;
      if (b.state !== "confirmed") b.holdExpiresAtMs = now() + holdTtlMs;
      audit(a.tenantId, "booking_rescheduled", a.actorId, to.id, b.id);
      promote(from);
      return publicBooking(b);
    },

    joinWaitlist(actor, slotId, input = {}) {
      const a = actorOf(actor); assertWrites(); rejectForbidden(input);
      const slot = slotIn(a, slotId);
      if (slot.providerId === a.actorId) fail("FORBIDDEN", "cannot waitlist your own slot", 403);
      assertBookable(a, slot);
      if (liveBookings(slot.id).some((b) => b.bookerId === a.actorId))
        fail("ALREADY_BOOKED", "already booked in this slot", 409);
      const existing = waitlist.find((w) => w.slotId === slot.id && w.bookerId === a.actorId && w.state === "waiting");
      if (existing) return { id: existing.id, slotId: slot.id, state: existing.state, position: positionOf(existing) };
      if (takenSeats(slot.id).size < slot.capacity)
        fail("VALIDATION", "seats are free; hold a seat instead of waitlisting", 409);
      const w = { id: idGen("owl"), tenantId: a.tenantId, slotId: slot.id, bookerId: a.actorId, ageBand: a.ageBand, state: "waiting", bookingId: null };
      waitlist.push(w);
      audit(a.tenantId, "waitlist_joined", a.actorId, slot.id);
      return { id: w.id, slotId: slot.id, state: w.state, position: positionOf(w) };
      function positionOf(entry) {
        return waitlist.filter((x) => x.slotId === slot.id && x.state === "waiting" &&
          waitlist.indexOf(x) <= waitlist.indexOf(entry)).length;
      }
    },

    myBookings(actor) {
      const a = actorOf(actor);
      const out = [];
      for (const b of bookings.values()) {
        if (b.tenantId !== a.tenantId || b.bookerId !== a.actorId) continue;
        const slot = slots.get(b.slotId);
        if (slot) sweep(slot);
        out.push({ ...publicBooking(b), slot: slot ? publicSlot(slot) : null });
      }
      return { bookings: out, total: out.length };
    },

    getJoinRef(actor, bookingId) {
      const a = actorOf(actor);
      const b = bookingIn(a, bookingId);
      const slot = slotIn(a, b.slotId);
      const allowed = b.bookerId === a.actorId || slot.providerId === a.actorId ||
        a.role === "institution_admin";
      if (!allowed) fail("FORBIDDEN", "join reference is private to this booking", 403);
      if (b.state !== "confirmed")
        fail("INVALID_STATE", "join reference is revealed only for a confirmed booking", 409);
      audit(a.tenantId, "join_ref_revealed", a.actorId, slot.id, b.id);
      return { bookingId: b.id, joinReference: slot.joinReference };
    },

    rotateJoinRef(actor, slotId, input = {}) {
      const a = actorOf(actor); assertWrites();
      const slot = slotIn(a, slotId);
      if (slot.providerId !== a.actorId && a.role !== "institution_admin")
        fail("FORBIDDEN", "only the provider can rotate the join reference", 403);
      if (!isStr(input.joinReference) || input.joinReference.length > 500)
        fail("VALIDATION", "new joinReference is required");
      slot.joinReference = input.joinReference; // leaked old reference stops being served
      audit(a.tenantId, "join_ref_rotated", a.actorId, slot.id);
      return { slotId: slot.id, rotated: true };
    },

    closeSlot(actor, slotId) {
      const a = actorOf(actor); assertWrites();
      const slot = slotIn(a, slotId);
      if (slot.providerId !== a.actorId && a.role !== "institution_admin")
        fail("FORBIDDEN", "only the provider can close this slot", 403);
      sweep(slot);
      slot.state = "closed"; slot.providerWithdrawn = true;
      // Existing confirmed bookings are honoured; holds are released.
      for (const b of liveBookings(slot.id)) {
        if (b.state !== "confirmed") { b.state = "expired"; b.seatNo = null; }
      }
      for (const w of waitlist) if (w.slotId === slot.id && w.state === "waiting") w.state = "dropped";
      audit(a.tenantId, "slot_closed", a.actorId, slot.id);
      return publicSlot(slot);
    },

    cancelSlotByProvider(actor, slotId) {
      const a = actorOf(actor); assertWrites();
      const slot = slotIn(a, slotId);
      if (slot.providerId !== a.actorId && a.role !== "institution_admin")
        fail("FORBIDDEN", "only the provider can cancel this slot", 403);
      sweep(slot);
      slot.state = "cancelled"; slot.providerWithdrawn = true;
      let cancelled = 0, refundOwedMinor = 0;
      for (const b of liveBookings(slot.id)) {
        const wasConfirmed = b.state === "confirmed";
        b.state = "cancelled"; b.seatNo = null; cancelled++;
        if (wasConfirmed && b.priceMinor > 0 && b.paymentId) {
          b.refundOwedMinor = b.priceMinor; b.refundStatus = "pending";
          refundOwedMinor += b.refundOwedMinor;
        } else { b.refundOwedMinor = 0; b.refundStatus = "none"; }
      }
      for (const w of waitlist) if (w.slotId === slot.id && w.state === "waiting") w.state = "dropped";
      audit(a.tenantId, "slot_cancelled_by_provider", a.actorId, slot.id);
      return { ...publicSlot(slot), cancelledBookings: cancelled, refundOwedMinor };
    },

    setCapacity(actor, slotId, input = {}) {
      const a = actorOf(actor); assertWrites(); rejectForbidden(input);
      const slot = slotIn(a, slotId);
      if (slot.providerId !== a.actorId && a.role !== "institution_admin")
        fail("FORBIDDEN", "only the provider can change capacity", 403);
      if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 500)
        fail("VALIDATION", "capacity must be an integer 1..500");
      sweep(slot);
      const confirmed = liveBookings(slot.id).filter((b) => b.state === "confirmed").length;
      if (input.capacity < confirmed)
        fail("CAPACITY_BELOW_BOOKED", "capacity below confirmed bookings", 409);
      slot.capacity = input.capacity;
      audit(a.tenantId, "slot_capacity_changed", a.actorId, slot.id);
      promote(slot);
      return publicSlot(slot);
    },

    auditTrail(actor) {
      const a = actorOf(actor);
      if (!["institution_admin", "platform_admin"].includes(a.role))
        fail("FORBIDDEN", "audit trail is admin-only", 403);
      const entries = auditLog.filter((e) => e.tenantId === a.tenantId);
      return { entries: entries.map((e) => ({ ...e })), total: entries.length };
    },

    stats(actor) {
      const a = actorOf(actor);
      if (!["institution_admin", "platform_admin"].includes(a.role))
        fail("FORBIDDEN", "stats are admin-only", 403);
      const mine = [...bookings.values()].filter((b) => b.tenantId === a.tenantId);
      return {
        tenantId: a.tenantId,
        slots: [...slots.values()].filter((s) => s.tenantId === a.tenantId).length,
        bookings: mine.length,
        confirmed: mine.filter((b) => b.state === "confirmed").length,
        refundPendingMinor: mine.filter((b) => b.refundStatus === "pending")
          .reduce((sum, b) => sum + b.refundOwedMinor, 0),
        paymentBound: paymentPort !== null, refundBound: refundPort !== null,
        customers: 0, revenueMinor: 0, pilot: 0,
      };
    },
  };
}

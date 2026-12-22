// Steps 546-550 online event. New disjoint submodule under booking/;
// existing modules are read-only and untouched. Digital only (webinar,
// online workshop, live class, online conference): physical-venue kinds
// are rejected, never silently accepted, and no venue/address field is
// accepted anywhere.
//
// Seat integrity: every mutation is a synchronous check-and-set in this
// reference store, so two registrations cannot interleave inside one
// process; seats are numbered 1..capacity, a seat number is held by at
// most one live registration, and one person holds at most one live
// registration per event (the migration carries both rules as partial
// unique indexes). Holds expire and free their seat; the waitlist is
// promoted strictly first-in-first-out into a fresh hold only the
// promoted person can confirm. Capacity can never drop below the live
// registration count, so confirmed seats are never stranded.
//
// Join access: each confirmed registration gets its own join token,
// revealed only to its owner, rotatable and revocable; check-in needs
// BOTH the owner's session and the matching token, so a shared link
// alone admits nobody. Organizer listings never carry tokens or contact
// details. Attendance is a recorded check-in per session, counted
// distinctly; no attendance is inferred from registration alone.
//
// Payment port is UNBOUND by default (pending): a paid registration
// stays pending_payment and confirm fails honestly with
// PAYMENT_PORT_UNBOUND -- never a fake confirmation. A bound port must
// echo the exact amount/currency/registration, and one paymentId
// confirms exactly one registration ever. Cancellation records the
// refund owed; with no refund port bound it stays "pending", never
// "refunded". Organizer cancellation owes every paid confirmed
// registrant a full refund.
//
// Child safety: age band, guardian consent and account suspension come
// from the host session, never the request body. A minor may register
// only for an event that explicitly allows minors, only with guardian
// consent on the session, and such an event must declare
// guardian-welcome, a recorded-or-guardian-present policy and a
// moderated-public or disabled chat policy (never private chat).
// Organizers must be adults. No notes/contact fields are accepted.
//
// Tenant isolation: every entity carries tenantId; cross-tenant access
// answers NOT_FOUND (no existence leak), including slug lookup.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const EVENT_KINDS = Object.freeze(["webinar", "online_workshop", "live_class", "online_conference"]);
export const EVENT_STATES = Object.freeze(["draft", "open", "closed", "cancelled"]);
export const REGISTRATION_STATES = Object.freeze([
  "held", "pending_payment", "confirmed", "cancelled", "expired",
]);
const LIVE = new Set(["held", "pending_payment", "confirmed"]);
const ORGANIZER_ROLES = new Set(["organizer", "teacher", "creator", "institution_admin"]);
const ADMIN_ROLES = new Set(["institution_admin", "platform_admin"]);
const FORBIDDEN = new Set([
  "tenantId", "actorId", "role", "ageBand", "guardianConsent", "isAdmin",
  "accountSuspended", "paymentStatus", "paid", "confirmed", "seatNo",
  "capacityOverride", "joinToken", "joinLink", "meetingLink", "notes",
  "note", "email", "phone", "contact", "venue", "address", "location",
  "refundStatus", "refundOwedMinor", "organizerId", "registrantId",
  "attendance", "attended", "state",
]);
const CONTACT = /[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|www\.|(?:\+?\d[\s-]?){7,}\d/;
const isStr = (v) => typeof v === "string" && v.trim().length > 0;

function rejectForbidden(input, allow = []) {
  for (const k of Object.keys(input ?? {}))
    if (FORBIDDEN.has(k) && !allow.includes(k)) fail("FORBIDDEN_FIELD", `field not accepted: ${k}`);
}
function actorOf(actor) {
  if (!actor || !isStr(actor.tenantId) || !isStr(actor.actorId))
    fail("FORBIDDEN", "host session tenant and actor are required", 403);
  return {
    tenantId: actor.tenantId, actorId: actor.actorId,
    role: actor.role ?? "learner",
    ageBand: actor.ageBand ?? "unknown",
    guardianConsent: actor.guardianConsent === true,
    accountSuspended: actor.accountSuspended === true,
  };
}
function cleanText(input, field, max) {
  if (input[field] === undefined || input[field] === null) return null;
  if (!isStr(input[field]) || input[field].length > max) fail("VALIDATION", `${field} invalid`);
  if (CONTACT.test(input[field])) fail("VALIDATION", `${field} must not carry contact details`);
  return input[field].trim();
}

export function createOnlineEventService({
  now = () => Date.now(),
  idGen = (p) => `${p}_${randomUUID()}`,
  paymentPort = null,          // UNBOUND by default: pending, honest failure
  refundPort = null,           // UNBOUND by default: refunds stay owed/pending
  holdTtlMs = 15 * 60 * 1000,
  maxActiveHoldsPerActor = 3,
  checkInEarlyMs = 15 * 60 * 1000,
  writesEnabled = true,
} = {}) {
  if (paymentPort !== null && typeof paymentPort?.verify !== "function")
    fail("VALIDATION", "paymentPort must expose verify() or be null");
  if (refundPort !== null && typeof refundPort?.send !== "function")
    fail("VALIDATION", "refundPort must expose send() or be null");
  const events = new Map();
  const registrations = new Map();
  const waitlist = [];           // FIFO {id, tenantId, eventId, registrantId, ageBand, state, registrationId}
  const attendance = [];         // {id, tenantId, eventId, sessionId, registrationId, registrantId}
  const auditLog = [];
  const idempotency = new Map();
  const usedPaymentIds = new Set();
  const usedRefundIds = new Set();
  let seq = 0;
  const audit = (tenantId, type, actorId, eventId, registrationId = null) =>
    auditLog.push({ seq: ++seq, tenantId, type, actorId, eventId, registrationId });
  const assertWrites = () => { if (!writesEnabled) fail("MODULE_DISABLED", "writes disabled", 503); };
  const assertNotSuspended = (a) => {
    if (a.accountSuspended) fail("ACCOUNT_SUSPENDED", "account is suspended", 403);
  };

  const eventIn = (a, eventId) => {
    const e = events.get(eventId);
    if (!e || e.tenantId !== a.tenantId) fail("NOT_FOUND", "event not found", 404);
    return e;
  };
  const registrationIn = (a, registrationId) => {
    const r = registrations.get(registrationId);
    if (!r || r.tenantId !== a.tenantId) fail("NOT_FOUND", "registration not found", 404);
    return r;
  };
  const liveRegs = (eventId) => [...registrations.values()]
    .filter((r) => r.eventId === eventId && LIVE.has(r.state));
  const takenSeats = (eventId) => new Set(liveRegs(eventId).map((r) => r.seatNo));
  const firstFreeSeat = (event, taken) => {
    for (let n = 1; n <= event.capacity; n++) if (!taken.has(n)) return n;
    return null;
  };
  const isOrganizer = (a, event) =>
    (event.organizerId === a.actorId && ORGANIZER_ROLES.has(a.role)) || ADMIN_ROLES.has(a.role);

  function parseSessions(raw) {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20)
      fail("VALIDATION", "sessions must be an array of 1..20");
    const sessions = raw.map((s, i) => {
      if (!s || typeof s !== "object") fail("VALIDATION", "session invalid");
      rejectForbidden(s);
      const startsAtMs = Date.parse(s.startsAt), endsAtMs = Date.parse(s.endsAt);
      if (!Number.isFinite(startsAtMs) || !Number.isFinite(endsAtMs) || endsAtMs <= startsAtMs)
        fail("VALIDATION", "session startsAt/endsAt invalid");
      return {
        id: isStr(s.id) ? s.id : `session_${i + 1}`,
        titleBn: cleanText(s, "titleBn", 200), titleEn: cleanText(s, "titleEn", 200),
        startsAt: new Date(startsAtMs).toISOString(), endsAt: new Date(endsAtMs).toISOString(),
        startsAtMs, endsAtMs,
      };
    });
    if (new Set(sessions.map((s) => s.id)).size !== sessions.length)
      fail("VALIDATION", "session ids must be unique");
    const sorted = [...sessions].sort((x, y) => x.startsAtMs - y.startsAtMs);
    for (let i = 1; i < sorted.length; i++)
      if (sorted[i].startsAtMs < sorted[i - 1].endsAtMs)
        fail("VALIDATION", "sessions must not overlap");
    return sorted;
  }

  function newRegistration(event, registrantId, seatNo, ageBand) {
    const r = {
      id: idGen("oer"), tenantId: event.tenantId, eventId: event.id, registrantId,
      seatNo, state: event.priceMinor > 0 ? "pending_payment" : "held",
      priceMinor: event.priceMinor, currency: event.currency,
      holdExpiresAtMs: now() + holdTtlMs, paymentId: null,
      refundOwedMinor: 0, refundStatus: "none", ageBand,
      joinToken: null, joinRevoked: false, acknowledgementRequired: false,
    };
    registrations.set(r.id, r);
    return r;
  }
  function sweep(event) {
    const t = now();
    for (const r of liveRegs(event.id)) {
      if ((r.state === "held" || r.state === "pending_payment") && r.holdExpiresAtMs <= t) {
        r.state = "expired"; r.seatNo = null;
        audit(event.tenantId, "hold_expired", "system", event.id, r.id);
      }
    }
    promote(event);
  }
  function promote(event) {
    if (event.state !== "open" || event.sessions[0].startsAtMs <= now()) return;
    for (const w of waitlist) {
      if (w.eventId !== event.id || w.state !== "waiting") continue;
      const taken = takenSeats(event.id);
      if (taken.size >= event.capacity) return;
      const r = newRegistration(event, w.registrantId, firstFreeSeat(event, taken), w.ageBand);
      w.state = "promoted"; w.registrationId = r.id;
      audit(event.tenantId, "waitlist_promoted", "system", event.id, r.id);
    }
  }
  const publicEvent = (e) => {
    const taken = takenSeats(e.id).size;
    return {
      id: e.id, tenantId: e.tenantId, organizerId: e.organizerId, kind: e.kind,
      slug: e.slug, titleBn: e.titleBn, titleEn: e.titleEn,
      descriptionBn: e.descriptionBn, descriptionEn: e.descriptionEn,
      sessions: e.sessions.map(({ startsAtMs, endsAtMs, ...s }) => s),
      startsAt: e.sessions[0].startsAt, endsAt: e.sessions[e.sessions.length - 1].endsAt,
      capacity: e.capacity, seatsTaken: taken, seatsFree: Math.max(0, e.capacity - taken),
      priceMinor: e.priceMinor, currency: e.currency, state: e.state,
      allowsMinor: e.allowsMinor, organizerSuspended: e.organizerSuspended,
      detailsVersion: e.detailsVersion,
    };
  };
  const publicRegistration = (r) => ({
    id: r.id, tenantId: r.tenantId, eventId: r.eventId, registrantId: r.registrantId,
    seatNo: r.seatNo, state: r.state, priceMinor: r.priceMinor, currency: r.currency,
    holdExpiresAt: LIVE.has(r.state) && r.state !== "confirmed"
      ? new Date(r.holdExpiresAtMs).toISOString() : null,
    refundOwedMinor: r.refundOwedMinor, refundStatus: r.refundStatus,
    isMinor: r.ageBand === "minor", joinRevoked: r.joinRevoked,
    acknowledgementRequired: r.acknowledgementRequired,
    // joinToken is never in a listing; see getJoinLink.
  });
  function assertChildSafety(a, event) {
    if (a.ageBand === "minor") {
      if (!event.allowsMinor || !a.guardianConsent)
        fail("CHILD_SAFETY", "minor registration needs an allows-minor event and guardian consent", 403);
    } else if (a.ageBand !== "adult") {
      fail("CHILD_SAFETY", "age band must be established by the host session", 403);
    }
  }
  function assertRegistrable(a, event) {
    sweep(event);
    if (event.state !== "open") fail("EVENT_CLOSED", "event is not open for registration", 409);
    if (event.sessions[0].startsAtMs <= now()) fail("EVENT_PAST", "event already started", 409);
    assertChildSafety(a, event);
  }
  function refundFor(event, r, full) {
    if (r.state === "confirmed" && r.priceMinor > 0 && r.paymentId) {
      const msBefore = event.sessions[0].startsAtMs - now();
      const percent = (full || msBefore >= event.fullRefundBeforeMs)
        ? 100 : event.partialRefundPercent;
      r.refundOwedMinor = Math.floor((r.priceMinor * percent) / 100);
      r.refundStatus = r.refundOwedMinor > 0 ? "pending" : "not_eligible";
    } else { r.refundOwedMinor = 0; r.refundStatus = "none"; }
  }

  return {
    paymentBound: paymentPort !== null,
    refundBound: refundPort !== null,

    createEvent(actor, input = {}) {
      const a = actorOf(actor); assertWrites(); assertNotSuspended(a); rejectForbidden(input);
      if (!ORGANIZER_ROLES.has(a.role)) fail("FORBIDDEN", "only an organizer can create an event", 403);
      if (a.ageBand !== "adult")
        fail("CHILD_SAFETY", "organizers must be adults with an established age band", 403);
      if (!EVENT_KINDS.includes(input.kind))
        fail("DIGITAL_ONLY", `kind must be one of ${EVENT_KINDS.join(",")}`);
      const titleBn = cleanText(input, "titleBn", 200);
      const titleEn = cleanText(input, "titleEn", 200);
      if (!titleBn && !titleEn) fail("VALIDATION", "a Bangla or English title is required");
      const slug = isStr(input.slug) ? input.slug.trim().toLowerCase()
        : (titleEn ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 120)
        fail("VALIDATION", "slug must be lowercase letters, digits and hyphens");
      for (const e of events.values())
        if (e.tenantId === a.tenantId && e.slug === slug)
          fail("VALIDATION", "slug already used in this tenant", 409);
      const sessions = parseSessions(input.sessions);
      if (sessions[0].startsAtMs <= now()) fail("VALIDATION", "event must start in the future");
      if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 10000)
        fail("VALIDATION", "capacity must be an integer 1..10000");
      const priceMinor = input.priceMinor ?? 0;
      if (!Number.isInteger(priceMinor) || priceMinor < 0)
        fail("VALIDATION", "priceMinor must be a non-negative integer");
      const currency = input.currency ?? "BDT";
      if (!/^[A-Z]{3}$/.test(currency)) fail("VALIDATION", "currency invalid");
      const allowsMinor = input.allowsMinor === true;
      if (allowsMinor && !(input.guardianWelcome === true &&
          ["recorded", "guardian_present", "recorded_and_guardian_present"].includes(input.safeguardingPolicy) &&
          ["moderated_public", "disabled"].includes(input.chatPolicy)))
        fail("CHILD_SAFETY", "minor-allowed events need guardianWelcome, a safeguardingPolicy and a moderated/disabled chatPolicy", 403);
      const event = {
        id: idGen("oev"), tenantId: a.tenantId, organizerId: a.actorId, kind: input.kind,
        slug, titleBn, titleEn,
        descriptionBn: cleanText(input, "descriptionBn", 2000),
        descriptionEn: cleanText(input, "descriptionEn", 2000),
        sessions, capacity: input.capacity, priceMinor, currency,
        state: input.publish === true ? "open" : "draft",
        allowsMinor, guardianWelcome: input.guardianWelcome === true,
        safeguardingPolicy: allowsMinor ? input.safeguardingPolicy : null,
        chatPolicy: allowsMinor ? input.chatPolicy : (input.chatPolicy ?? "moderated_public"),
        organizerSuspended: false, detailsVersion: 1,
        fullRefundBeforeMs: Number.isInteger(input.fullRefundBeforeMs) && input.fullRefundBeforeMs >= 0
          ? input.fullRefundBeforeMs : 24 * 3600 * 1000,
        partialRefundPercent: Number.isInteger(input.partialRefundPercent) &&
          input.partialRefundPercent >= 0 && input.partialRefundPercent <= 100
          ? input.partialRefundPercent : 50,
      };
      events.set(event.id, event);
      audit(a.tenantId, "event_created", a.actorId, event.id);
      return publicEvent(event);
    },

    publishEvent(actor, eventId) {
      const a = actorOf(actor); assertWrites(); assertNotSuspended(a);
      const event = eventIn(a, eventId);
      if (!isOrganizer(a, event)) fail("FORBIDDEN", "only the organizer can publish", 403);
      if (event.state !== "draft") fail("INVALID_STATE", `cannot publish a ${event.state} event`, 409);
      if (event.sessions[0].startsAtMs <= now()) fail("EVENT_PAST", "event already started", 409);
      event.state = "open";
      audit(a.tenantId, "event_published", a.actorId, event.id);
      return publicEvent(event);
    },

    listEvents(actor, { kind } = {}) {
      const a = actorOf(actor);
      const out = [];
      for (const e of events.values()) {
        if (e.tenantId !== a.tenantId) continue;
        sweep(e);
        if (e.state !== "open" || e.sessions[0].startsAtMs <= now()) continue;
        if (kind && e.kind !== kind) continue;
        out.push(publicEvent(e));
      }
      out.sort((x, y) => x.startsAt.localeCompare(y.startsAt));
      return { events: out, total: out.length };
    },

    getEventBySlug(actor, slug) {
      const a = actorOf(actor);
      const event = [...events.values()].find((e) => e.tenantId === a.tenantId && e.slug === slug);
      if (!event) fail("NOT_FOUND", "event not found", 404);
      if (event.state === "draft" && !isOrganizer(a, event))
        fail("NOT_FOUND", "event not found", 404);
      sweep(event);
      return publicEvent(event);
    },

    register(actor, eventId, input = {}) {
      const a = actorOf(actor); assertWrites(); assertNotSuspended(a); rejectForbidden(input);
      const event = eventIn(a, eventId);
      if (event.organizerId === a.actorId) fail("FORBIDDEN", "cannot register for your own event", 403);
      const idemKey = isStr(input.idempotencyKey)
        ? `${a.tenantId}\0${a.actorId}\0register\0${input.idempotencyKey}` : null;
      if (idemKey && idempotency.has(idemKey)) {
        const prev = registrations.get(idempotency.get(idemKey));
        if (prev) { sweep(event); return publicRegistration(prev); }
      }
      assertRegistrable(a, event);
      const mine = [...registrations.values()].filter((r) =>
        r.tenantId === a.tenantId && r.registrantId === a.actorId && LIVE.has(r.state));
      if (mine.some((r) => r.eventId === event.id))
        fail("ALREADY_REGISTERED", "already registered for this event", 409);
      if (mine.filter((r) => r.state !== "confirmed").length >= maxActiveHoldsPerActor)
        fail("HOLD_LIMIT", "too many active holds", 429);
      const taken = takenSeats(event.id);
      if (taken.size >= event.capacity) fail("EVENT_FULL", "event is full", 409);
      const r = newRegistration(event, a.actorId, firstFreeSeat(event, taken), a.ageBand);
      if (idemKey) idempotency.set(idemKey, r.id);
      audit(a.tenantId, "registration_held", a.actorId, event.id, r.id);
      return publicRegistration(r);
    },

    async confirm(actor, registrationId, input = {}) {
      const a = actorOf(actor); assertWrites(); assertNotSuspended(a); rejectForbidden(input);
      const r = registrationIn(a, registrationId);
      const event = eventIn(a, r.eventId);
      sweep(event);
      if (r.registrantId !== a.actorId) fail("FORBIDDEN", "only the registrant can confirm", 403);
      if (r.state === "confirmed") return publicRegistration(r);
      if (r.state === "expired") fail("HOLD_EXPIRED", "hold expired", 409);
      if (!LIVE.has(r.state)) fail("INVALID_STATE", `cannot confirm a ${r.state} registration`, 409);
      if (event.state === "cancelled") fail("INVALID_STATE", "event is cancelled", 409);
      if (r.priceMinor === 0) {
        r.state = "confirmed"; r.joinToken = idGen("join"); r.joinRevoked = false;
        audit(a.tenantId, "registration_confirmed_free", a.actorId, event.id, r.id);
        return publicRegistration(r);
      }
      if (paymentPort === null)
        fail("PAYMENT_PORT_UNBOUND", "payment port is not bound yet", 503);
      if (!isStr(input.paymentId)) fail("VALIDATION", "paymentId is required");
      if (usedPaymentIds.has(input.paymentId))
        fail("PAYMENT_NOT_VERIFIED", "paymentId already used", 409);
      let verdict;
      try {
        verdict = await paymentPort.verify({
          paymentId: input.paymentId, registrationId: r.id,
          amountMinor: r.priceMinor, currency: r.currency,
        });
      } catch { verdict = null; }
      // The hold may have expired, or the event been cancelled, while
      // verification was in flight; a late success must not resurrect a
      // freed seat or a cancelled event.
      sweep(event);
      if (r.state === "expired") fail("HOLD_EXPIRED", "hold expired during payment verification", 409);
      if (r.state === "cancelled" || event.state === "cancelled")
        fail("INVALID_STATE", "registration was cancelled during payment verification", 409);
      if (!verdict || verdict.status !== "succeeded" ||
          verdict.amountMinor !== r.priceMinor || verdict.currency !== r.currency ||
          verdict.registrationId !== r.id)
        fail("PAYMENT_NOT_VERIFIED", "payment echo mismatch", 402);
      usedPaymentIds.add(input.paymentId);
      r.paymentId = input.paymentId;
      r.state = "confirmed"; r.joinToken = idGen("join"); r.joinRevoked = false;
      audit(a.tenantId, "registration_confirmed_paid", a.actorId, event.id, r.id);
      return publicRegistration(r);
    },

    cancelRegistration(actor, registrationId, input = {}) {
      const a = actorOf(actor); rejectForbidden(input); // cancel works even if writes disabled
      const r = registrationIn(a, registrationId);
      const event = eventIn(a, r.eventId);
      sweep(event);
      const isOwner = r.registrantId === a.actorId;
      if (!isOwner && !isOrganizer(a, event)) fail("FORBIDDEN", "cannot cancel this registration", 403);
      if (r.state === "cancelled") return publicRegistration(r);
      if (!LIVE.has(r.state)) fail("INVALID_STATE", `cannot cancel a ${r.state} registration`, 409);
      refundFor(event, r, !isOwner); // organizer/admin cancellation: full refund owed
      r.state = "cancelled"; r.seatNo = null; r.joinToken = null; r.joinRevoked = true;
      audit(a.tenantId, "registration_cancelled", a.actorId, event.id, r.id);
      promote(event);
      return publicRegistration(r);
    },

    async processRefund(actor, registrationId, input = {}) {
      const a = actorOf(actor); rejectForbidden(input);
      const r = registrationIn(a, registrationId);
      const event = eventIn(a, r.eventId);
      if (!isOrganizer(a, event)) fail("FORBIDDEN", "only organizer/admin can process a refund", 403);
      if (r.refundStatus === "refunded") return publicRegistration(r);
      if (r.refundStatus !== "pending") fail("INVALID_STATE", "no refund is pending", 409);
      if (refundPort === null) fail("REFUND_PORT_UNBOUND", "refund port is not bound yet", 503);
      let verdict;
      try {
        verdict = await refundPort.send({
          registrationId: r.id, amountMinor: r.refundOwedMinor, currency: r.currency,
        });
      } catch { verdict = null; }
      if (!verdict || verdict.status !== "succeeded" || !isStr(verdict.refundId) ||
          verdict.amountMinor !== r.refundOwedMinor || verdict.currency !== r.currency ||
          verdict.registrationId !== r.id || usedRefundIds.has(verdict.refundId)) {
        r.refundStatus = "pending";
        fail("PAYMENT_NOT_VERIFIED", "refund echo mismatch; refund stays pending", 402);
      }
      usedRefundIds.add(verdict.refundId);
      r.refundStatus = "refunded";
      audit(a.tenantId, "refund_sent", a.actorId, event.id, r.id);
      return publicRegistration(r);
    },

    joinWaitlist(actor, eventId, input = {}) {
      const a = actorOf(actor); assertWrites(); assertNotSuspended(a); rejectForbidden(input);
      const event = eventIn(a, eventId);
      if (event.organizerId === a.actorId) fail("FORBIDDEN", "cannot waitlist your own event", 403);
      assertRegistrable(a, event);
      if (liveRegs(event.id).some((r) => r.registrantId === a.actorId))
        fail("ALREADY_REGISTERED", "already registered for this event", 409);
      const positionOf = (entry) => waitlist.filter((x) =>
        x.eventId === event.id && x.state === "waiting" &&
        waitlist.indexOf(x) <= waitlist.indexOf(entry)).length;
      const existing = waitlist.find((w) =>
        w.eventId === event.id && w.registrantId === a.actorId && w.state === "waiting");
      if (existing) return { id: existing.id, eventId: event.id, state: existing.state, position: positionOf(existing) };
      if (takenSeats(event.id).size < event.capacity)
        fail("VALIDATION", "seats are free; register instead of waitlisting", 409);
      const w = { id: idGen("oew"), tenantId: a.tenantId, eventId: event.id,
        registrantId: a.actorId, ageBand: a.ageBand, state: "waiting", registrationId: null };
      waitlist.push(w);
      audit(a.tenantId, "waitlist_joined", a.actorId, event.id);
      return { id: w.id, eventId: event.id, state: w.state, position: positionOf(w) };
    },

    leaveWaitlist(actor, eventId) {
      const a = actorOf(actor);
      const event = eventIn(a, eventId);
      const w = waitlist.find((x) =>
        x.eventId === event.id && x.registrantId === a.actorId && x.state === "waiting");
      if (!w) fail("NOT_FOUND", "waitlist entry not found", 404);
      w.state = "dropped";
      audit(a.tenantId, "waitlist_left", a.actorId, event.id);
      return { id: w.id, eventId: event.id, state: w.state };
    },

    myRegistrations(actor) {
      const a = actorOf(actor);
      const out = [];
      for (const r of registrations.values()) {
        if (r.tenantId !== a.tenantId || r.registrantId !== a.actorId) continue;
        const event = events.get(r.eventId);
        if (event) sweep(event);
        out.push({ ...publicRegistration(r), event: event ? publicEvent(event) : null });
      }
      return { registrations: out, total: out.length };
    },

    listRegistrations(actor, eventId) {
      const a = actorOf(actor);
      const event = eventIn(a, eventId);
      if (!isOrganizer(a, event)) fail("FORBIDDEN", "registration list is organizer/admin only", 403);
      sweep(event);
      const out = [...registrations.values()]
        .filter((r) => r.eventId === event.id)
        .map(publicRegistration);
      const waiting = waitlist.filter((w) => w.eventId === event.id && w.state === "waiting").length;
      return { registrations: out, total: out.length, waitlistWaiting: waiting };
    },

    getJoinLink(actor, registrationId) {
      const a = actorOf(actor);
      const r = registrationIn(a, registrationId);
      const event = eventIn(a, r.eventId);
      if (r.registrantId !== a.actorId)
        fail("FORBIDDEN", "join link is private to its registrant", 403);
      if (r.state !== "confirmed")
        fail("INVALID_STATE", "join link is revealed only for a confirmed registration", 409);
      if (r.joinRevoked || !r.joinToken) fail("JOIN_REVOKED", "join access revoked", 403);
      audit(a.tenantId, "join_link_revealed", a.actorId, event.id, r.id);
      return { registrationId: r.id, eventId: event.id, joinToken: r.joinToken };
    },

    rotateJoinLink(actor, registrationId) {
      const a = actorOf(actor); assertWrites();
      const r = registrationIn(a, registrationId);
      const event = eventIn(a, r.eventId);
      if (r.registrantId !== a.actorId && !isOrganizer(a, event))
        fail("FORBIDDEN", "cannot rotate this join link", 403);
      if (r.state !== "confirmed") fail("INVALID_STATE", "only confirmed registrations have a join link", 409);
      r.joinToken = idGen("join"); r.joinRevoked = false; // old token stops matching
      audit(a.tenantId, "join_link_rotated", a.actorId, event.id, r.id);
      return { registrationId: r.id, rotated: true };
    },

    revokeJoinLink(actor, registrationId) {
      const a = actorOf(actor); assertWrites();
      const r = registrationIn(a, registrationId);
      const event = eventIn(a, r.eventId);
      if (!isOrganizer(a, event)) fail("FORBIDDEN", "only organizer/admin can revoke join access", 403);
      r.joinToken = null; r.joinRevoked = true;
      audit(a.tenantId, "join_link_revoked", a.actorId, event.id, r.id);
      return publicRegistration(r);
    },

    checkIn(actor, registrationId, input = {}) {
      const a = actorOf(actor); assertWrites(); rejectForbidden(input, ["joinToken"]);
      const r = registrationIn(a, registrationId);
      const event = eventIn(a, r.eventId);
      // A shared link alone admits nobody: owner session AND token.
      if (r.registrantId !== a.actorId) fail("FORBIDDEN", "check-in is for the registrant only", 403);
      if (r.state !== "confirmed") fail("INVALID_STATE", "only confirmed registrations can check in", 409);
      if (r.joinRevoked || !r.joinToken) fail("JOIN_REVOKED", "join access revoked", 403);
      if (!isStr(input.joinToken) || input.joinToken !== r.joinToken)
        fail("JOIN_TOKEN_INVALID", "join token mismatch", 403);
      const session = event.sessions.find((s) => s.id === input.sessionId);
      if (!session) fail("NOT_FOUND", "session not found", 404);
      const t = now();
      if (t < session.startsAtMs - checkInEarlyMs || t > session.endsAtMs)
        fail("INVALID_STATE", "check-in is not open for this session", 409);
      const existing = attendance.find((x) =>
        x.registrationId === r.id && x.sessionId === session.id);
      if (existing) return { ...existing, alreadyRecorded: true };
      const entry = { id: idGen("oea"), tenantId: a.tenantId, eventId: event.id,
        sessionId: session.id, registrationId: r.id, registrantId: r.registrantId };
      attendance.push(entry);
      audit(a.tenantId, "checked_in", a.actorId, event.id, r.id);
      return { ...entry, alreadyRecorded: false };
    },

    attendanceSummary(actor, eventId) {
      const a = actorOf(actor);
      const event = eventIn(a, eventId);
      if (!isOrganizer(a, event)) fail("FORBIDDEN", "attendance is organizer/admin only", 403);
      sweep(event);
      const confirmed = liveRegs(event.id).filter((r) => r.state === "confirmed");
      const entries = attendance.filter((x) => x.eventId === event.id);
      const distinct = new Set(entries.map((x) => x.registrationId));
      return {
        eventId: event.id,
        confirmed: confirmed.length,
        attendedDistinct: distinct.size,
        notCheckedIn: confirmed.filter((r) => !distinct.has(r.id)).length,
        perSession: event.sessions.map((s) => ({
          sessionId: s.id,
          checkedIn: entries.filter((x) => x.sessionId === s.id).length,
        })),
        entries: entries.map((x) => ({ ...x })),
      };
    },

    updateEvent(actor, eventId, input = {}) {
      const a = actorOf(actor); assertWrites(); assertNotSuspended(a); rejectForbidden(input);
      const event = eventIn(a, eventId);
      if (!isOrganizer(a, event)) fail("FORBIDDEN", "only the organizer can update", 403);
      if (event.state === "cancelled") fail("INVALID_STATE", "event is cancelled", 409);
      sweep(event);
      // Validate everything before mutating anything: a rejected update
      // must leave the event exactly as it was.
      let sessions = event.sessions, scheduleChanged = false;
      if (input.sessions !== undefined) {
        sessions = parseSessions(input.sessions);
        if (sessions[0].startsAtMs <= now() && event.sessions[0].startsAtMs > now())
          fail("VALIDATION", "event cannot be moved into the past");
        scheduleChanged = JSON.stringify(sessions.map((s) => [s.id, s.startsAt, s.endsAt])) !==
          JSON.stringify(event.sessions.map((s) => [s.id, s.startsAt, s.endsAt]));
      }
      const titleBn = input.titleBn !== undefined ? cleanText(input, "titleBn", 200) : event.titleBn;
      const titleEn = input.titleEn !== undefined ? cleanText(input, "titleEn", 200) : event.titleEn;
      if (!titleBn && !titleEn) fail("VALIDATION", "a title is required");
      const descriptionBn = input.descriptionBn !== undefined
        ? cleanText(input, "descriptionBn", 2000) : event.descriptionBn;
      const descriptionEn = input.descriptionEn !== undefined
        ? cleanText(input, "descriptionEn", 2000) : event.descriptionEn;
      let capacity = event.capacity;
      if (input.capacity !== undefined) {
        if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 10000)
          fail("VALIDATION", "capacity must be an integer 1..10000");
        if (input.capacity < liveRegs(event.id).length)
          fail("CAPACITY_BELOW_BOOKED", "capacity below live registrations", 409);
        capacity = input.capacity;
      }
      let priceMinor = event.priceMinor;
      if (input.priceMinor !== undefined) {
        if (!Number.isInteger(input.priceMinor) || input.priceMinor < 0)
          fail("VALIDATION", "priceMinor must be a non-negative integer");
        // Existing registrations keep their snapshot price; the new
        // price applies only to registrations made after this change.
        priceMinor = input.priceMinor;
      }
      Object.assign(event, { sessions, titleBn, titleEn, descriptionBn, descriptionEn, capacity, priceMinor });
      event.detailsVersion += 1;
      if (scheduleChanged) {
        // Registrants must see and acknowledge a schedule change; it is
        // never applied silently to confirmed registrations.
        for (const r of liveRegs(event.id))
          if (r.state === "confirmed") r.acknowledgementRequired = true;
      }
      audit(a.tenantId, "event_updated", a.actorId, event.id);
      promote(event);
      return publicEvent(event);
    },

    acknowledgeChange(actor, registrationId) {
      const a = actorOf(actor); assertWrites();
      const r = registrationIn(a, registrationId);
      if (r.registrantId !== a.actorId) fail("FORBIDDEN", "only the registrant can acknowledge", 403);
      r.acknowledgementRequired = false;
      audit(a.tenantId, "change_acknowledged", a.actorId, r.eventId, r.id);
      return publicRegistration(r);
    },

    closeEvent(actor, eventId) {
      const a = actorOf(actor); assertWrites();
      const event = eventIn(a, eventId);
      if (!isOrganizer(a, event)) fail("FORBIDDEN", "only the organizer can close", 403);
      sweep(event);
      if (event.state === "cancelled") fail("INVALID_STATE", "event is cancelled", 409);
      event.state = "closed";
      // Confirmed registrations are honoured; holds are released.
      for (const r of liveRegs(event.id))
        if (r.state !== "confirmed") { r.state = "expired"; r.seatNo = null; }
      for (const w of waitlist) if (w.eventId === event.id && w.state === "waiting") w.state = "dropped";
      audit(a.tenantId, "event_closed", a.actorId, event.id);
      return publicEvent(event);
    },

    cancelEvent(actor, eventId) {
      const a = actorOf(actor); // cancellation works even if writes disabled
      const event = eventIn(a, eventId);
      if (!isOrganizer(a, event)) fail("FORBIDDEN", "only organizer/admin can cancel the event", 403);
      sweep(event);
      if (event.state === "cancelled")
        return { ...publicEvent(event), cancelledRegistrations: 0, refundOwedMinor: 0 };
      event.state = "cancelled";
      let cancelled = 0, refundOwedMinor = 0;
      for (const r of liveRegs(event.id)) {
        refundFor(event, r, true); // organizer cancellation: full refund owed
        r.state = "cancelled"; r.seatNo = null; r.joinToken = null; r.joinRevoked = true;
        cancelled++; refundOwedMinor += r.refundOwedMinor;
      }
      for (const w of waitlist) if (w.eventId === event.id && w.state === "waiting") w.state = "dropped";
      audit(a.tenantId, "event_cancelled", a.actorId, event.id);
      return { ...publicEvent(event), cancelledRegistrations: cancelled, refundOwedMinor };
    },

    suspendOrganizer(actor, eventId) {
      const a = actorOf(actor); assertWrites();
      const event = eventIn(a, eventId);
      if (!ADMIN_ROLES.has(a.role)) fail("FORBIDDEN", "admin only", 403);
      // Registration closes at once; confirmed registrations keep their
      // rights (join/check-in/refund) unless separately cancelled.
      event.organizerSuspended = true;
      if (event.state === "open" || event.state === "draft") event.state = "closed";
      for (const r of liveRegs(event.id))
        if (r.state !== "confirmed") { r.state = "expired"; r.seatNo = null; }
      for (const w of waitlist) if (w.eventId === event.id && w.state === "waiting") w.state = "dropped";
      audit(a.tenantId, "organizer_suspended", a.actorId, event.id);
      return publicEvent(event);
    },

    auditTrail(actor) {
      const a = actorOf(actor);
      if (!ADMIN_ROLES.has(a.role)) fail("FORBIDDEN", "audit trail is admin-only", 403);
      const entries = auditLog.filter((e) => e.tenantId === a.tenantId);
      return { entries: entries.map((e) => ({ ...e })), total: entries.length };
    },

    stats(actor) {
      const a = actorOf(actor);
      if (!ADMIN_ROLES.has(a.role)) fail("FORBIDDEN", "stats are admin-only", 403);
      const mine = [...registrations.values()].filter((r) => r.tenantId === a.tenantId);
      return {
        tenantId: a.tenantId,
        events: [...events.values()].filter((e) => e.tenantId === a.tenantId).length,
        registrations: mine.length,
        confirmed: mine.filter((r) => r.state === "confirmed").length,
        checkedInDistinct: new Set(attendance
          .filter((x) => x.tenantId === a.tenantId).map((x) => x.registrationId)).size,
        refundPendingMinor: mine.filter((r) => r.refundStatus === "pending")
          .reduce((sum, r) => sum + r.refundOwedMinor, 0),
        paymentBound: paymentPort !== null, refundBound: refundPort !== null,
        customers: 0, revenueMinor: 0, pilot: 0,
      };
    },
  };
}

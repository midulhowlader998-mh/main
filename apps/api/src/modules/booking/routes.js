/**
 * HTTP route table for the booking module (Wave 12 Dev3).
 *
 * Actor identity comes only from the verified session
 * (ctx.accountId); body fields naming a user (actorId, clientId,
 * hostId, isAdmin, …) are never read — handlers allowlist what they
 * forward. isAdmin is re-derived per request via the injected
 * can(accountId, code) (platform.content.moderate or
 * platform.payment.operate), default deny.
 *
 * Permissions: public offering/slot reads are published-only and
 * meetingRef is never in them (service slot/offering views already
 * redact it; the route additionally hides draft/archived offerings
 * and their slots with NOT_FOUND). Host/client flows are
 * "authenticated"; the service re-checks host/client ownership.
 * Ops reads: summary platform.billing.read, audit
 * platform.audit.read, all-bookings platform.support.read.
 *
 * Money honesty stays in the service: confirm-payment forwards a
 * paymentId to the injected paymentVerifier (none configured ->
 * 503 PAYMENT_VERIFIER_NOT_CONFIGURED, booking stays
 * pending_payment); process-refund runs the injected
 * refundProcessor (none -> refund stays pending, plainly). The
 * meeting link is revealed by the service only to the client/host/
 * admin of a confirmed/completed booking. NOT exposed: kill-switch
 * toggles, other clients' bookings.
 */
import { BookingError } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION_FAILED: 400, INVALID_CURRENCY: 400, INVALID_PRICE: 400,
  INVALID_TIMEZONE: 400, REASON_REQUIRED: 400, UNKNOWN_FLAG: 400,
  ACTOR_REQUIRED: 401,
  FORBIDDEN: 403,
  OFFERING_NOT_FOUND: 404, SLOT_NOT_FOUND: 404, BOOKING_NOT_FOUND: 404,
  AVAILABILITY_NOT_FOUND: 404, BLACKOUT_NOT_FOUND: 404, NOT_FOUND: 404,
  SLUG_TAKEN: 409, SLOT_ALREADY_EXISTS: 409, HOST_SLOT_OVERLAP: 409,
  ALREADY_BOOKED: 409, CLIENT_OVERLAP: 409, SLOT_FULL: 409,
  IDEMPOTENCY_CONFLICT: 409, PAYMENT_ALREADY_USED: 409,
  INVALID_STATE: 409, OFFERING_ARCHIVED: 409, OFFERING_HAS_SLOTS: 409,
  OFFERING_NOT_PUBLISHED: 422, SLOT_NOT_OPEN: 422, SLOT_IN_PAST: 422,
  TOO_SOON: 422, TOO_FAR_AHEAD: 422, HOLD_EXPIRED: 422,
  PAYMENT_NOT_VERIFIED: 422, REFUND_NOT_CONFIRMED: 422,
  NO_REFUND_OWED: 422, NO_AVAILABILITY: 422,
  RESCHEDULE_TOO_LATE: 422, SESSION_ALREADY_STARTED: 422,
  SESSION_NOT_STARTED: 422,
  MODULE_DISABLED: 503, PAYMENT_VERIFIER_NOT_CONFIGURED: 503,
  REFUND_PROCESSOR_NOT_CONFIGURED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

export function bookingHttpError(err) {
  if (err instanceof BookingError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

const OFFERING_FIELDS = [
  "slug", "title", "description", "durationMinutes", "priceMinor",
  "currency", "capacity", "bufferMinutes", "minNoticeMinutes",
  "maxAdvanceDays", "fullRefundBeforeHours", "partialRefundBeforeHours",
  "partialRefundPercent", "meetingRef",
];
const OFFERING_PATCH_FIELDS = [
  "title", "description", "priceMinor", "currency", "meetingRef",
  "minNoticeMinutes", "maxAdvanceDays", "fullRefundBeforeHours",
  "partialRefundBeforeHours", "partialRefundPercent",
  "durationMinutes", "capacity", "bufferMinutes",
];

const MODERATE = "platform.content.moderate";
const PAYMENT_OPS = "platform.payment.operate";
const BILLING_READ = "platform.billing.read";
const AUDIT_READ = "platform.audit.read";
const SUPPORT_READ = "platform.support.read";

function routeError(status, code, message) {
  const err = new BookingError(code, message);
  err.status = status;
  return err;
}

export function createBookingRoutes(svc, { can = () => false } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw bookingHttpError(err);
    }
  };
  const actor = (ctx) => ctx.accountId;
  const admin = (ctx) => Boolean(ctx.accountId)
    && (can(ctx.accountId, MODERATE) === true
      || can(ctx.accountId, PAYMENT_OPS) === true);
  const ops = (ctx, code) => Boolean(ctx.accountId) && can(ctx.accountId, code) === true;
  const publishedOfferingOr404 = (id) => {
    const offering = svc.getOffering(id);
    if (offering.status !== "published") {
      throw routeError(404, "OFFERING_NOT_FOUND", `offering not found: ${id}`);
    }
    return offering;
  };

  return [
    // ---- public catalog (published only, no meeting link) ----
    { method: "GET", path: "/api/v1/booking/offerings", permission: "public",
      handler: wrap(200, (ctx) => ({
        offerings: svc.listOfferings({
          hostId: typeof ctx.query?.hostId === "string" ? ctx.query.hostId : null,
          status: "published",
        }),
      })) },
    { method: "GET", path: "/api/v1/booking/offerings/:id", permission: "public",
      handler: wrap(200, (ctx) => publishedOfferingOr404(ctx.params.id)) },
    { method: "GET", path: "/api/v1/booking/offerings/:id/slots", permission: "public",
      handler: wrap(200, (ctx) => {
        publishedOfferingOr404(ctx.params.id);
        return {
          slots: svc.listSlots({
            offeringId: ctx.params.id,
            from: ctx.query?.from ?? null,
            to: ctx.query?.to ?? null,
            onlyAvailable: ctx.query?.onlyAvailable === "true",
          }),
        };
      }) },
    { method: "GET", path: "/api/v1/booking/slots/:id", permission: "public",
      handler: wrap(200, (ctx) => {
        const slot = svc.getSlot(ctx.params.id);
        publishedOfferingOr404(slot.offeringId);
        return slot;
      }) },

    // ---- host: offerings, availability, slots ----
    { method: "POST", path: "/api/v1/booking/offerings", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createOffering({
        ...pick(ctx.body, OFFERING_FIELDS), actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/booking/my-offerings", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        offerings: svc.listOfferings({
          hostId: actor(ctx), status: ctx.query?.status ?? null,
          actorId: actor(ctx),
        }),
      })) },
    { method: "GET", path: "/api/v1/booking/my-offerings/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const offering = svc.getOffering(ctx.params.id, {
          actorId: actor(ctx), isAdmin: admin(ctx),
        });
        if (offering.hostId !== actor(ctx) && !admin(ctx)) {
          throw routeError(403, "FORBIDDEN", "only the host or an admin can view this offering");
        }
        return offering;
      }) },
    { method: "PATCH", path: "/api/v1/booking/offerings/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateOffering(ctx.params.id, {
        ...pick(ctx.body, OFFERING_PATCH_FIELDS),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/offerings/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishOffering(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/offerings/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveOffering(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/offerings/:id/availability",
      permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addAvailability(ctx.params.id, {
        ...pick(ctx.body, ["weekday", "startTime", "endTime", "timezone",
          "effectiveFrom", "effectiveTo"]),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "GET", path: "/api/v1/booking/offerings/:id/availability",
      permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const offering = svc.getOffering(ctx.params.id, { actorId: actor(ctx) });
        if (offering.hostId !== actor(ctx) && !admin(ctx)) {
          throw routeError(403, "FORBIDDEN", "only the host or an admin can view availability");
        }
        return { availability: svc.listAvailability(ctx.params.id) };
      }) },
    { method: "DELETE", path: "/api/v1/booking/availability/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.removeAvailability(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/offerings/:id/blackouts",
      permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addBlackout(ctx.params.id, {
        ...pick(ctx.body, ["date", "reason"]),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "GET", path: "/api/v1/booking/offerings/:id/blackouts",
      permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const offering = svc.getOffering(ctx.params.id, { actorId: actor(ctx) });
        if (offering.hostId !== actor(ctx) && !admin(ctx)) {
          throw routeError(403, "FORBIDDEN", "only the host or an admin can view blackouts");
        }
        return { blackouts: svc.listBlackouts(ctx.params.id) };
      }) },
    { method: "DELETE", path: "/api/v1/booking/blackouts/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.removeBlackout(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/offerings/:id/slots", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createSlot(ctx.params.id, {
        ...pick(ctx.body, ["startAt", "meetingRef"]),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/offerings/:id/slots/generate",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.generateSlots(ctx.params.id, {
        ...pick(ctx.body, ["fromDate", "toDate"]),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "GET", path: "/api/v1/booking/my-slots", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        slots: svc.listSlots({
          hostId: actor(ctx),
          offeringId: typeof ctx.query?.offeringId === "string"
            ? ctx.query.offeringId : null,
          from: ctx.query?.from ?? null,
          to: ctx.query?.to ?? null,
        }),
      })) },
    { method: "POST", path: "/api/v1/booking/slots/:id/close", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.closeSlot(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/slots/:id/reopen", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.reopenSlot(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/slots/:id/cancel", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.cancelSlot(ctx.params.id, {
        ...pick(ctx.body, ["reason"]),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },

    // ---- client + host: bookings ----
    { method: "POST", path: "/api/v1/booking/slots/:id/book", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.book(ctx.params.id, {
        clientId: actor(ctx),
        idempotencyKey: typeof ctx.body?.idempotencyKey === "string"
          ? ctx.body.idempotencyKey
          : (ctx.headers?.["idempotency-key"] ?? null),
        ...pick(ctx.body, ["notes"]),
      })) },
    { method: "GET", path: "/api/v1/booking/my-bookings", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        bookings: svc.listBookings({
          actorId: actor(ctx),
          ...(ctx.query?.as === "host"
            ? { hostId: actor(ctx) } : { clientId: actor(ctx) }),
          status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/booking/bookings/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getBooking(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/bookings/:id/confirm-payment",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.confirmPayment(ctx.params.id, {
        ...pick(ctx.body, ["paymentId"]), clientId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/bookings/:id/cancel", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.cancelBooking(ctx.params.id, {
        ...pick(ctx.body, ["reason"]),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/bookings/:id/reschedule",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.rescheduleBooking(ctx.params.id, {
        ...pick(ctx.body, ["newSlotId"]),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/bookings/:id/complete", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.markCompleted(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/bookings/:id/no-show", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.markNoShow(ctx.params.id, {
        ...pick(ctx.body, ["who", "graceMinutes"]),
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },
    { method: "POST", path: "/api/v1/booking/bookings/:id/process-refund",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.processRefund(ctx.params.id, {
        actorId: actor(ctx), isAdmin: admin(ctx),
      })) },

    // ---- ops reads ----
    { method: "GET", path: "/api/v1/booking/admin/bookings", permission: SUPPORT_READ,
      handler: wrap(200, (ctx) => ({
        bookings: svc.listBookings({
          actorId: actor(ctx), isAdmin: ops(ctx, SUPPORT_READ),
          status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/booking/admin/summary", permission: BILLING_READ,
      handler: wrap(200, () => svc.summary()) },
    { method: "GET", path: "/api/v1/booking/admin/audit", permission: AUDIT_READ,
      handler: wrap(200, () => ({ entries: svc.listAudit() })),
    },
  ];
}

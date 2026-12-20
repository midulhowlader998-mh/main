/**
 * booking core-route OpenAPI schema overrides (13 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  MAX_SAFE,
  bool,
  dateTime,
  err,
  int,
  jsonBody,
  noBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


// ---- booking --------------------------------------------------------------

const offeringView = obj(
  ["id", "slug", "hostId", "title", "description", "durationMinutes",
   "priceMinor", "currency", "capacity", "bufferMinutes",
   "minNoticeMinutes", "maxAdvanceDays", "fullRefundBeforeHours",
   "partialRefundBeforeHours", "partialRefundPercent", "meetingRef",
   "status", "publishedAt", "createdAt", "updatedAt"],
  {
    id: str(), slug: str(), hostId: str(), title: str(),
    description: nullableStr(),
    durationMinutes: int({ minimum: 5, maximum: 1440 }),
    priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
    currency: nullableStr({ pattern: "^[A-Z]{3}$" }),
    capacity: int({ minimum: 1, maximum: 10000 }),
    bufferMinutes: int({ minimum: 0, maximum: 1440 }),
    minNoticeMinutes: int({ minimum: 0, maximum: 525600 }),
    maxAdvanceDays: { type: ["integer", "null"], minimum: 1, maximum: 3650 },
    fullRefundBeforeHours: int({ minimum: 0, maximum: 8760 }),
    partialRefundBeforeHours: { type: ["integer", "null"], minimum: 0, maximum: 8760 },
    partialRefundPercent: { type: ["integer", "null"], minimum: 1, maximum: 99 },
    meetingRef: nullableStr({
      description: "Null in every public view; only the host/admin view carries the host-supplied meeting reference.",
    }),
    status: { type: "string", enum: ["draft", "published", "archived"] },
    publishedAt: nullableDateTime(),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const offeringFields = {
  slug: str({
    maxLength: 120, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
    description: "Exact lowercase kebab-case, <= 120 chars — NOT lowercased server-side, uppercase is 400 VALIDATION_FAILED. A taken slug is 409 SLUG_TAKEN.",
  }),
  title: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  description: {
    type: ["string", "null"], maxLength: 5000,
    description: "Absent or null means none; a string is stored as sent (not trimmed, empty allowed), <= 5000 chars.",
  },
  durationMinutes: int({
    minimum: 5, maximum: 1440,
    description: "Required integer 5-1440; null is refused (defaults do not apply to null).",
  }),
  priceMinor: int({
    minimum: 0, maximum: MAX_SAFE,
    description: "Absent defaults to 0 (free); null is 400 INVALID_PRICE. Safe integer minor units, floats refused.",
  }),
  currency: {
    type: ["string", "null"], pattern: "^[A-Z]{3}$",
    description: "Uppercase ISO code exactly as sent (lowercase is 400 INVALID_CURRENCY, never uppercased); required when priceMinor > 0, may be null/absent when free.",
  },
  capacity: int({
    minimum: 1, maximum: 10000,
    description: "Absent defaults to 1; null is refused.",
  }),
  bufferMinutes: int({
    minimum: 0, maximum: 1440,
    description: "Absent defaults to 0; null is refused.",
  }),
  minNoticeMinutes: int({
    minimum: 0, maximum: 525600,
    description: "Absent defaults to 0; null is refused.",
  }),
  maxAdvanceDays: {
    type: ["integer", "null"], minimum: 1, maximum: 3650,
    description: "Absent or null means bookings may be made any time ahead.",
  },
  fullRefundBeforeHours: int({
    minimum: 0, maximum: 8760,
    description: "Absent defaults to 24; null is refused.",
  }),
  partialRefundBeforeHours: {
    type: ["integer", "null"], minimum: 0, maximum: 8760,
    description: "Absent or null means no partial tier; must be set together with partialRefundPercent and be < fullRefundBeforeHours.",
  },
  partialRefundPercent: {
    type: ["integer", "null"], minimum: 1, maximum: 99,
    description: "Absent or null means no partial tier; must be set together with partialRefundBeforeHours.",
  },
  meetingRef: {
    type: ["string", "null"], maxLength: 2000,
    description: "Host-supplied meeting reference, stored as sent (empty allowed); never shown publicly or before a confirmed booking.",
  },
};
const availabilityView = obj(
  ["id", "offeringId", "weekday", "startTime", "endTime", "timezone",
   "effectiveFrom", "effectiveTo", "createdAt"],
  {
    id: str(), offeringId: str(),
    weekday: int({ minimum: 0, maximum: 6 }),
    startTime: str({ pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" }),
    endTime: str({ pattern: "^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$" }),
    timezone: str(), effectiveFrom: { type: ["string", "null"], format: "date" },
    effectiveTo: { type: ["string", "null"], format: "date" },
    createdAt: dateTime(),
  },
);
const blackoutView = obj(["id", "offeringId", "date", "reason", "createdAt"], {
  id: str(), offeringId: str(),
  date: { type: "string", format: "date" },
  reason: nullableStr(), createdAt: dateTime(),
});
const slotView = obj(
  ["id", "offeringId", "startAt", "endAt", "status", "cancelReason",
   "createdAt", "updatedAt", "hostId", "capacity", "bookedCount",
   "remainingCapacity", "isFull", "isPast"],
  {
    id: str(), offeringId: str(),
    startAt: dateTime(), endAt: dateTime(),
    status: { type: "string", enum: ["open", "closed", "cancelled"] },
    cancelReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    hostId: str(), capacity: int({ minimum: 1 }),
    bookedCount: int({
      minimum: 0,
      description: "Live bookings only (confirmed + unexpired payment holds), counted at read time.",
    }),
    remainingCapacity: int({ minimum: 0 }),
    isFull: bool(), isPast: bool(),
  },
);
const bookingView = obj(
  ["id", "slotId", "offeringId", "clientId", "status", "priceMinor",
   "currency", "policy", "paymentId", "paidAt", "holdExpiresAt",
   "refundStatus", "refundAmountMinor", "refundId", "refundedAt",
   "refundReason", "cancelledAt", "cancelReason", "notes",
   "createdAt", "updatedAt", "startAt", "endAt", "hostId", "meetingRef"],
  {
    id: str(), slotId: str(), offeringId: str(), clientId: str(),
    status: {
      type: "string",
      enum: ["pending_payment", "confirmed", "cancelled_by_client",
             "cancelled_by_host", "completed", "no_show_client",
             "no_show_host", "expired"],
      description:
        "A paid booking starts pending_payment (a time-boxed hold, " +
        "default 15 minutes) and is confirmed only by host-verified " +
        "payment; a free booking is confirmed at once. An unpaid hold " +
        "past holdExpiresAt reads as expired.",
    },
    priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
    currency: nullableStr({ pattern: "^[A-Z]{3}$" }),
    policy: obj(
      ["fullRefundBeforeHours", "partialRefundBeforeHours", "partialRefundPercent"],
      {
        fullRefundBeforeHours: int({ minimum: 0, maximum: 8760 }),
        partialRefundBeforeHours: { type: ["integer", "null"], minimum: 0, maximum: 8760 },
        partialRefundPercent: { type: ["integer", "null"], minimum: 1, maximum: 99 },
      },
    ),
    paymentId: nullableStr(), paidAt: nullableDateTime(),
    holdExpiresAt: nullableDateTime(),
    refundStatus: {
      type: "string",
      enum: ["none", "not_eligible", "pending", "failed", "refunded"],
      description:
        "pending means a refund is owed but NOT yet paid — only an " +
        "exact-echo refund processor confirmation may set refunded; " +
        "the wired app injects none, so refunds stay pending today.",
    },
    refundAmountMinor: int({ minimum: 0, maximum: MAX_SAFE }),
    refundId: nullableStr(), refundedAt: nullableDateTime(),
    refundReason: nullableStr(),
    cancelledAt: nullableDateTime(), cancelReason: nullableStr(),
    notes: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    startAt: dateTime(), endAt: dateTime(), hostId: str(),
    meetingRef: nullableStr({
      description: "Revealed only to the client/host/admin of a confirmed or completed booking; null otherwise.",
    }),
  },
);

export const BOOKING_OVERRIDES = Object.freeze({
  // ---- booking (Wave 26) ---------------------------------------------------
  "GET /api/v1/booking/offerings": {
    summary: "Public offering catalog (published only)",
    parameters: [
      queryParam("hostId", { type: "string" },
        "Exact host filter; there is no limit/offset on this list."),
    ],
    responses: {
      "200": ok("Published offerings oldest first; meetingRef is always null here.", obj(["offerings"], {
        offerings: { type: "array", items: offeringView },
      })),
    },
  },

  "POST /api/v1/booking/offerings": {
    summary: "Create a session offering (draft; host forced from session)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "title", "durationMinutes"],
      properties: offeringFields,
    }, "Only the named fields are read; host-naming fields are " +
       "ignored. Defaults apply to absent fields only — an explicit " +
       "null for priceMinor/capacity/bufferMinutes/minNoticeMinutes/" +
       "fullRefundBeforeHours is refused, not defaulted."),
    responses: {
      "201": ok("The draft offering in the host view.", offeringView),
      "400": err("400 VALIDATION_FAILED (slug/title/duration/policy bounds), INVALID_PRICE, or INVALID_CURRENCY (paid without an uppercase code)."),
      "409": err("409 SLUG_TAKEN — offering slug already in use."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "GET /api/v1/booking/offerings/:id": {
    summary: "Get one published offering (public view)",
    responses: {
      "200": ok("The published offering; meetingRef is null for non-hosts.", offeringView),
      "404": err("404 OFFERING_NOT_FOUND — unknown id, or the offering is draft/archived."),
    },
  },

  "PATCH /api/v1/booking/offerings/:id": {
    summary: "Edit own offering (price/policy apply to future bookings)",
    requestBody: jsonBody({
      type: "object",
      properties: Object.fromEntries(
        Object.entries(offeringFields).filter(([k]) => k !== "slug")),
    }, "Partial update; slug is not read. Absent fields keep their " +
       "values; null clears description/meetingRef/maxAdvanceDays/" +
       "partial-refund pair, but null priceMinor/durationMinutes/" +
       "capacity/bufferMinutes/minNoticeMinutes/fullRefundBeforeHours " +
       "is refused. Duration/capacity/buffer are frozen once live " +
       "slots exist; existing bookings keep their price/policy snapshot."),
    responses: {
      "200": ok("The updated offering in the host/admin view.", offeringView),
      "400": err("400 VALIDATION_FAILED, INVALID_PRICE or INVALID_CURRENCY."),
      "403": err("403 FORBIDDEN — only the host (or an admin) can edit."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "409": err("409 OFFERING_HAS_SLOTS — duration/capacity/buffer change after slots exist."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/booking/offerings/:id/publish": {
    summary: "Publish an offering (idempotent)",
    requestBody: noBody(),
    responses: {
      "200": ok("The published offering; publishing an already-published offering returns it unchanged.", offeringView),
      "403": err("403 FORBIDDEN — only the host (or an admin) can publish."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "409": err("409 INVALID_STATE — an archived offering cannot be re-published."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/booking/offerings/:id/availability": {
    summary: "Add a weekly availability window",
    requestBody: jsonBody({
      type: "object",
      required: ["weekday", "startTime", "endTime", "timezone"],
      properties: {
        weekday: int({ minimum: 0, maximum: 6, description: "0 = Sunday .. 6 = Saturday; null is refused." }),
        startTime: str({
          pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$",
          description: "Exact HH:MM 24h wall time in the given timezone.",
        }),
        endTime: str({
          pattern: "^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$",
          description: "Exact HH:MM wall time (\"24:00\" allowed only as the end); must be after startTime the same local day, and the window must fit at least one session.",
        }),
        timezone: str({
          description: "IANA timezone name (e.g. Asia/Dhaka); unknown names are 400 INVALID_TIMEZONE.",
        }),
        effectiveFrom: {
          type: ["string", "null"], format: "date",
          description: "Absent or null means effective immediately; otherwise a real YYYY-MM-DD local date.",
        },
        effectiveTo: {
          type: ["string", "null"], format: "date",
          description: "Absent or null means open-ended; otherwise a real YYYY-MM-DD date >= effectiveFrom.",
        },
      },
    }),
    responses: {
      "201": ok("The availability rule; no slots exist until they are generated.", availabilityView),
      "400": err("400 VALIDATION_FAILED (weekday/time/window/dates) or INVALID_TIMEZONE."),
      "403": err("403 FORBIDDEN — only the host (or an admin) can add availability."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/booking/offerings/:id/blackouts": {
    summary: "Black out a local date (duplicate returns the existing row)",
    requestBody: jsonBody({
      type: "object",
      required: ["date"],
      properties: {
        date: {
          type: "string", format: "date",
          description: "Real YYYY-MM-DD local date; generation skips it, but slots already generated for that date are NOT cancelled.",
        },
        reason: {
          type: ["string", "null"], maxLength: 500,
          description: "Absent or null means none; a string is stored as sent (empty allowed). On a duplicate date the original reason is kept, not updated.",
        },
      },
    }),
    responses: {
      "201": ok("The blackout (the pre-existing one, unchanged, when the date was already blacked out — still 201).", blackoutView),
      "400": err("400 VALIDATION_FAILED — date is not a real YYYY-MM-DD date, or reason too long."),
      "403": err("403 FORBIDDEN — only the host (or an admin) can add blackouts."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "GET /api/v1/booking/offerings/:id/slots": {
    summary: "Public slot calendar for a published offering",
    parameters: [
      queryParam("from", { type: "string", format: "date-time" },
        "Inclusive start bound; must be a parseable date-time string or 400 VALIDATION_FAILED. Empty is ignored."),
      queryParam("to", { type: "string", format: "date-time" },
        "Exclusive end bound; must be a parseable date-time string or 400 VALIDATION_FAILED. Empty is ignored."),
      queryParam("onlyAvailable", { type: "string", enum: ["true"] },
        "Only the exact value \"true\" filters to open, future slots with remaining capacity; anything else lists all non-cancelled slots (closed and past included)."),
    ],
    responses: {
      "200": ok("Slots by start time with live booked/remaining counts; meetingRef is never in a slot view.", obj(["slots"], {
        slots: { type: "array", items: slotView },
      })),
      "400": err("400 VALIDATION_FAILED — from/to is not a parseable date-time."),
      "404": err("404 OFFERING_NOT_FOUND — unknown id, or the offering is not published."),
    },
  },

  "POST /api/v1/booking/offerings/:id/slots/generate": {
    summary: "Generate slots from weekly availability (idempotent)",
    requestBody: jsonBody({
      type: "object",
      required: ["fromDate", "toDate"],
      properties: {
        fromDate: {
          type: "string", format: "date",
          description: "Real YYYY-MM-DD local date, inclusive.",
        },
        toDate: {
          type: "string", format: "date",
          description: "Real YYYY-MM-DD local date, inclusive, >= fromDate; the range may span at most 92 days.",
        },
      },
    }, "Existing live slots, blackout dates, past starts and " +
       "host-overlapping starts are skipped and counted, never " +
       "silently dropped or duplicated. Honest quirk: a range over " +
       "92 days fails only after the first 92 days were processed, " +
       "so those slots may already have been created."),
    responses: {
      "200": ok("Generation counts and the newly created slots (skipped ones are counted, not returned).", obj(
        ["created", "skippedExisting", "skippedBlackout", "skippedPast",
         "skippedHostOverlap", "slots"],
        {
          created: int({ minimum: 0 }),
          skippedExisting: int({ minimum: 0 }),
          skippedBlackout: int({ minimum: 0 }),
          skippedPast: int({ minimum: 0 }),
          skippedHostOverlap: int({ minimum: 0 }),
          slots: { type: "array", items: slotView },
        },
      )),
      "400": err("400 VALIDATION_FAILED — bad dates, toDate before fromDate, or a range over 92 days."),
      "403": err("403 FORBIDDEN — only the host (or an admin) can generate slots."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "409": err("409 OFFERING_ARCHIVED — archived offerings take no new slots."),
      "422": err("422 NO_AVAILABILITY — add weekly availability before generating."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/booking/slots/:id/book": {
    summary: "Book a slot (paid = pending_payment hold, free = confirmed)",
    parameters: [
      {
        name: "Idempotency-Key", in: "header", required: false,
        description: "Alternative to the body's idempotencyKey; a body string wins, otherwise the header is used.",
        schema: { type: "string", maxLength: 200 },
      },
    ],
    requestBody: jsonBody({
      type: "object",
      properties: {
        idempotencyKey: str({
          maxLength: 200,
          description: "Optional; when present (body string or header) it must be non-blank <= 200 chars. Same key + same slot replays the original booking (still 201, even if it has since expired/cancelled; notes are not re-read); same key + different slot is 409 IDEMPOTENCY_CONFLICT.",
        }),
        notes: {
          type: ["string", "null"], maxLength: 2000,
          description: "Absent or null means none; a string is stored as sent (empty allowed), <= 2000 chars.",
        },
      },
    }, "A paid booking is only a time-boxed hold (default 15 " +
       "minutes) in pending_payment — it is not confirmed and no " +
       "money is taken until confirm-payment verifies a real " +
       "payment. A free booking confirms immediately."),
    responses: {
      "201": ok("The booking with price/policy snapshots; meetingRef is revealed only once confirmed.", bookingView),
      "400": err("400 VALIDATION_FAILED — malformed idempotencyKey or notes."),
      "403": err("403 FORBIDDEN — the host cannot book their own session."),
      "404": err("404 SLOT_NOT_FOUND — unknown slot id."),
      "409": err("409 ALREADY_BOOKED, SLOT_FULL, CLIENT_OVERLAP (overlapping live booking) or IDEMPOTENCY_CONFLICT."),
      "422": err("422 OFFERING_NOT_PUBLISHED, SLOT_NOT_OPEN, SLOT_IN_PAST, TOO_SOON (min notice) or TOO_FAR_AHEAD (max advance)."),
      "503": err("503 MODULE_DISABLED — booking kill switch is off."),
    },
  },

  "GET /api/v1/booking/bookings/:id": {
    summary: "Get a booking (client, host or admin)",
    responses: {
      "200": ok("The booking; an unpaid hold past its deadline reads as expired, and meetingRef is present only for a confirmed/completed booking.", bookingView),
      "403": err("403 FORBIDDEN — only the client, host or an admin can view it."),
      "404": err("404 BOOKING_NOT_FOUND — unknown booking id."),
    },
  },

  "POST /api/v1/booking/bookings/:id/cancel": {
    summary: "Cancel a booking (refund owed is pending, never claimed paid)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        reason: {
          type: ["string", "null"], maxLength: 500,
          description: "Absent or null means none; a string is stored as sent (empty allowed). On an already-cancelled booking the call is idempotent and the reason is not even validated.",
        },
      },
    }, "Host/admin cancel owes 100% of a paid price; client cancel " +
       "follows the booking's policy snapshot (full/partial/none). " +
       "The refund is recorded as refundStatus pending — no money " +
       "moves in this call, and with no refund processor wired it " +
       "stays pending. Cancellation is never kill-switch gated."),
    responses: {
      "200": ok("The cancelled booking (or the unchanged already-cancelled one) with its refund state.", bookingView),
      "400": err("400 VALIDATION_FAILED — reason over 500 chars."),
      "403": err("403 FORBIDDEN — only the client, host or an admin can cancel."),
      "404": err("404 BOOKING_NOT_FOUND — unknown booking id."),
      "409": err("409 INVALID_STATE — completed/no-show/expired bookings cannot be cancelled."),
      "422": err("422 SESSION_ALREADY_STARTED — mark completed/no-show instead."),
    },
  },

  "POST /api/v1/booking/bookings/:id/confirm-payment": {
    summary: "Confirm a paid booking by verified payment id",
    requestBody: jsonBody({
      type: "object",
      required: ["paymentId"],
      properties: {
        paymentId: str({
          maxLength: 200,
          description: "Non-blank payment reference <= 200 chars (stored as sent, not trimmed). One paymentId confirms exactly one booking, ever; replaying it on its own confirmed booking returns the booking unchanged.",
        }),
      },
    }, "Confirmation needs the injected paymentVerifier to report " +
       "succeeded with the exact price/currency/client/offering " +
       "snapshot. The wired app injects no verifier, so today a " +
       "pending_payment booking answers 503 and stays " +
       "pending_payment — it is never confirmed on a client claim."),
    responses: {
      "200": ok("The confirmed booking, meetingRef now revealed to the client.", bookingView),
      "400": err("400 VALIDATION_FAILED — paymentId missing, blank or over 200 chars."),
      "403": err("403 FORBIDDEN — only the booking's client can confirm its payment."),
      "404": err("404 BOOKING_NOT_FOUND — unknown booking id."),
      "409": err("409 PAYMENT_ALREADY_USED (payment confirmed another booking) or INVALID_STATE (booking not pending_payment, incl. a free confirmed booking)."),
      "422": err("422 HOLD_EXPIRED (hold lapsed, slot released) or PAYMENT_NOT_VERIFIED (verifier did not confirm the exact snapshot)."),
      "503": err("503 PAYMENT_VERIFIER_NOT_CONFIGURED (no verifier wired — the current wired default; booking stays pending_payment) or MODULE_DISABLED."),
    },
  },

});

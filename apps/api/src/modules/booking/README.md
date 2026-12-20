# Booking module (online session · calendar slots · cancel · refund states)

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { BookingService } from "./index.js";
const svc = new BookingService({ paymentVerifier, refundProcessor, holdMinutes: 15 });
const o = svc.createOffering({ actorId: hostId, slug: "ielts-1to1", title: "IELTS 1:1",
  durationMinutes: 60, priceMinor: 100000, currency: "BDT", capacity: 1, bufferMinutes: 15,
  fullRefundBeforeHours: 24, partialRefundBeforeHours: 4, partialRefundPercent: 50,
  meetingRef: "https://meet.example/…" });          // host-supplied, never invented
svc.publishOffering(o.id, { actorId: hostId });
svc.addAvailability(o.id, { actorId: hostId, weekday: 1, startTime: "09:00",
  endTime: "12:00", timezone: "Asia/Dhaka" });       // weekday 0=Sunday, local wall time
svc.addBlackout(o.id, { actorId: hostId, date: "2026-01-12", reason: "holiday" });
const { slots } = svc.generateSlots(o.id, { actorId: hostId,
  fromDate: "2026-01-05", toDate: "2026-01-31" });  // idempotent, counted skips
const b = svc.book(slots[0].id, { clientId, idempotencyKey });   // pending_payment hold
await svc.confirmPayment(b.id, { paymentId, clientId });         // verified -> confirmed
svc.cancelBooking(b.id, { actorId: clientId });                  // refundStatus: pending
await svc.processRefund(b.id, { actorId: hostId });              // -> refunded (exact echo)
```

## States

- Offering: `draft → published → archived` (archive stops new bookings only).
- Slot: `open / closed / cancelled`; `isFull` / `isPast` / `remainingCapacity`
  are derived from live bookings, never stored.
- Booking: `pending_payment → confirmed → completed | no_show_client |
  no_show_host`; `cancelled_by_client | cancelled_by_host`; `expired`
  (unpaid hold lapsed). Cancel/reschedule/complete/no-show transitions are
  guarded; re-cancelling is idempotent and never creates a second refund.
- Refund (separate from booking status): `none → pending → refunded`, with
  `failed` (retryable) and `not_eligible` (policy says 0) as honest outcomes.

## Honest by construction — no fake confirmation, no fake refund

- **Paid gate.** A paid session (`priceMinor > 0`, integer minor units, floats
  rejected) books as a time-boxed `pending_payment` hold (`holdMinutes`,
  default 15) that counts against capacity and then expires, freeing the
  slot. Confirmation happens only in `confirmPayment`, only when the injected
  `paymentVerifier` reports `succeeded` with the **exact** price/currency
  snapshot and matching client/offering. No verifier →
  `PAYMENT_VERIFIER_NOT_CONFIGURED`; a bare "succeeded" with no exact echo →
  `PAYMENT_NOT_VERIFIED`, booking stays pending. One `paymentId` confirms
  exactly one booking ever. Free sessions confirm immediately.
- **Cancel ≠ refunded.** Cancellation computes the amount owed from the
  **policy snapshot taken at booking time** (later offering edits don't change
  it) and sets `refundStatus: "pending"`. Client cancel: ≥
  `fullRefundBeforeHours` before start → 100%; ≥ `partialRefundBeforeHours`
  → `partialRefundPercent`% (floored to minor units); later → `not_eligible`,
  0. Host/admin cancel, slot cancellation, and host no-show → always 100%.
  Client no-show → `not_eligible`. Unpaid/free → `none`.
- **Refund execution.** Only `processRefund` may mark `refunded`, and only
  when the injected `refundProcessor` echoes `succeeded` with the exact
  amount/currency/bookingId plus a `refundId` (one refundId settles one
  booking ever). Decline/throw/mismatch → `failed`, retryable. No processor
  wired → `REFUND_PROCESSOR_NOT_CONFIGURED` and the refund stays `pending`,
  plainly — the module ships no payment/refund system and invents none.
- **Calendar integrity.** Weekly availability is local wall time + IANA
  timezone, converted DST-correctly (`zonedTimeToUtc`, tested for
  Asia/Dhaka and America/New_York EST/EDT). `generateSlots` (≤92 days) steps
  by duration+buffer, and reports counted skips: existing / blackout / past /
  host-overlap. A host cannot hold two overlapping live slots across
  offerings; a client cannot hold overlapping live bookings, book their own
  session, or double-book a slot. `minNoticeMinutes` / `maxAdvanceDays` /
  capacity (group sessions) are enforced at booking and reschedule.
  A blackout added after slots exist does **not** silently cancel them —
  the host cancels those slots explicitly, which refunds booked clients.
- **Meeting link privacy.** `meetingRef` (offering- or slot-level, supplied
  by the host) appears only in the booking view of its client/host/admin
  while `confirmed`/`completed` — never in public offering/slot listings,
  never for a pending/cancelled booking.
- **Reschedule** moves a live booking to another slot of the same offering,
  carrying payment + policy snapshot; client reschedule must beat the
  full-refund cutoff, host/admin may move any time before start.
- **Reporting.** `summary()` counts recorded state only
  (`source: "recorded_bookings_only"`); money is verified-payment snapshots
  per currency, never summed across currencies; pending/failed refunds are
  reported separately and not deducted from net until actually refunded.

## Kill-switch

Flags: `module`, `publishing` (offerings/availability/slots), `booking`
(new bookings, confirm, reschedule), `refunds` (refund processing).
Disabling requires actor + reason and is audit-logged. **Cancellation is
deliberately never gated** — a client/host must always be able to cancel and
free a slot; the refund then sits honestly at `pending` until refunds are
re-enabled and processed. Reads (offerings, slot calendar, own bookings)
stay available while disabled.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` holds the
matching PostgreSQL schema (up/down: paid-gate and refund CHECKs, one-payment
/ one-refund UNIQUEs, live-slot and live-booking partial UNIQUEs, host-overlap
exclusion constraint via `btree_gist`) but it has not been applied to a live
database here. `postgres-store.js` (`PostgresBookingStore`, Wave 16 Dev3) is the durable layer beside the synchronous service over the `packages/db` adapter: `hydrate()` restores offerings/availability/blackouts/slots/bookings/audit/kill-switch flags (migration 0002 adds the kill-switch table) and rebuilds the slug/payment-use/refund-use/idempotency indexes; write methods persist each record. Not yet wired into the live service; tests use a recording fake pool (`tests/postgres-store.test.js`, 5 tests), no live PostgreSQL claimed. Group **capacity** and client-overlap need a transaction with
a slot row/advisory lock in the parent's DB layer — a plain constraint cannot
express them. The parent app must wire HTTP routes, authentication/roles
(`actorId`/`clientId`/`isAdmin` are inputs, not proof of identity), the real
`paymentVerifier` + `refundProcessor`, notifications/reminders, calendar sync
(Google/ICS), and meeting-link creation. Confirm payment before the hold
expires; if a gateway captured money after expiry, refunding it is the
parent's job (the error says so). Nothing here claims a live session, a
collected payment, or a delivered refund.

HTTP is wired (Wave 12 Dev3): `routes.js` (34 routes under `/api/v1/booking`) mounted by `server/marketplace-wiring.js`; actor/client/host come from the session only, and paid bookings/refunds settle only through host-injected `bookingDeps.paymentVerifier` / `bookingDeps.refundProcessor` (none configured = `pending_payment` / refund `pending`). Proven in `server/tests/marketplace-wiring.test.js`.

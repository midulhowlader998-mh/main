import { test } from "node:test";
import assert from "node:assert/strict";
import { BookingService, zonedTimeToUtc } from "../index.js";

let seq = 0;
// 2026-01-05 is a Monday. Clock starts 2026-01-01T10:00Z (Thursday).
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new BookingService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    // Test doubles ONLY: the module ships no payment/refund system.
    paymentVerifier: async ({ amountMinor, currency, clientId, offeringId }) =>
      ({ status: "succeeded", amountMinor, currency, clientId, offeringId }),
    refundProcessor: async ({ amountMinor, currency, bookingId }) =>
      ({ status: "succeeded", amountMinor, currency, bookingId, refundId: `rf_${++seq}` }),
    ...opts,
  });
  return { svc, advanceMs: (ms) => { clock += ms; },
           advanceHours: (h) => { clock += h * 3600000; },
           setClock: (iso) => { clock = Date.parse(iso); } };
}
function paidOffering(svc, over = {}) {
  const o = svc.createOffering({ actorId: "host1", slug: `sess-${++seq}`, title: "1:1 Tutoring",
    durationMinutes: 60, priceMinor: 100000, currency: "BDT",
    fullRefundBeforeHours: 24, partialRefundBeforeHours: 4, partialRefundPercent: 50,
    meetingRef: "https://meet.example/secret", ...over });
  svc.publishOffering(o.id, { actorId: "host1" });
  return svc.getOffering(o.id, { actorId: "host1" });
}
function slotAt(svc, offeringId, startAt) {
  return svc.createSlot(offeringId, { actorId: "host1", startAt });
}
async function confirmedBooking(svc, offeringId, startAt, clientId = "client1") {
  const slot = slotAt(svc, offeringId, startAt);
  const b = svc.book(slot.id, { clientId });
  return svc.confirmPayment(b.id, { paymentId: `pay_${++seq}`, clientId });
}
const throws = (fn, code) => assert.throws(fn, (e) => e.code === code, code);
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code, code);

test("timezone: Dhaka wall time and DST-zone conversion are exact", () => {
  assert.equal(zonedTimeToUtc("2026-01-05", 9 * 60, "Asia/Dhaka"), "2026-01-05T03:00:00.000Z"); // UTC+6
  assert.equal(zonedTimeToUtc("2026-01-05", 9 * 60, "America/New_York"), "2026-01-05T14:00:00.000Z"); // EST -5
  assert.equal(zonedTimeToUtc("2026-07-06", 9 * 60, "America/New_York"), "2026-07-06T13:00:00.000Z"); // EDT -4
});

test("availability -> generated calendar slots: buffer step, blackout, idempotent, past skipped", () => {
  const { svc } = makeService();
  const o = paidOffering(svc, { bufferMinutes: 30 });
  svc.addAvailability(o.id, { actorId: "host1", weekday: 1, startTime: "09:00", endTime: "12:00", timezone: "Asia/Dhaka" });
  svc.addBlackout(o.id, { actorId: "host1", date: "2026-01-12", reason: "holiday" });
  const gen = svc.generateSlots(o.id, { actorId: "host1", fromDate: "2026-01-05", toDate: "2026-01-19" });
  // Mondays 5,12,19 Jan; 09:00+60m, step 90m -> starts 09:00, 10:30 (12:00 end fits 10:30+60)
  assert.equal(gen.created, 4); // 5th + 19th, 12th blacked out
  assert.equal(gen.skippedBlackout, 2);
  assert.equal(gen.slots[0].startAt, "2026-01-05T03:00:00.000Z");
  assert.equal(gen.slots[1].startAt, "2026-01-05T04:30:00.000Z");
  assert.equal(gen.slots[0].endAt, "2026-01-05T04:00:00.000Z");
  const again = svc.generateSlots(o.id, { actorId: "host1", fromDate: "2026-01-05", toDate: "2026-01-19" });
  assert.equal(again.created, 0);
  assert.equal(again.skippedExisting, 4);
  assert.equal(svc.listSlots({ offeringId: o.id, onlyAvailable: true }).length, 4);
  throws(() => svc.generateSlots(o.id, { actorId: "host1", fromDate: "2026-01-01", toDate: "2026-06-01" }), "VALIDATION_FAILED");
  throws(() => svc.addAvailability(o.id, { actorId: "host1", weekday: 1, startTime: "09:00", endTime: "10:00", timezone: "Mars/Olympus" }), "INVALID_TIMEZONE");
  throws(() => svc.addAvailability(o.id, { actorId: "other", weekday: 1, startTime: "09:00", endTime: "10:00", timezone: "Asia/Dhaka" }), "FORBIDDEN");
});

test("host cannot double-book time; explicit slot validation", () => {
  const { svc } = makeService();
  const o1 = paidOffering(svc);
  const o2 = paidOffering(svc);
  slotAt(svc, o1.id, "2026-01-06T10:00:00.000Z");
  throws(() => slotAt(svc, o1.id, "2026-01-06T10:00:00.000Z"), "SLOT_ALREADY_EXISTS");
  throws(() => slotAt(svc, o2.id, "2026-01-06T10:30:00.000Z"), "HOST_SLOT_OVERLAP");
  throws(() => slotAt(svc, o1.id, "2025-12-31T10:00:00.000Z"), "SLOT_IN_PAST");
  const ok = slotAt(svc, o2.id, "2026-01-06T11:00:00.000Z"); // back-to-back is fine
  assert.equal(ok.remainingCapacity, 1);
});

test("paid gate: pending hold, exact-amount verification, one payment one booking, meeting redaction", async () => {
  const { svc } = makeService();
  const o = paidOffering(svc);
  const slot = slotAt(svc, o.id, "2026-01-06T10:00:00.000Z");
  const b = svc.book(slot.id, { clientId: "client1", idempotencyKey: "k1" });
  assert.equal(b.status, "pending_payment");
  assert.equal(b.meetingRef, null);
  assert.equal(svc.book(slot.id, { clientId: "client1", idempotencyKey: "k1" }).id, b.id); // idempotent
  throws(() => svc.book(slot.id, { clientId: "client2" }), "SLOT_FULL"); // hold counts
  throws(() => svc.getBooking(b.id, { actorId: "stranger" }), "FORBIDDEN");
  assert.equal(svc.getOffering(o.id).meetingRef, null); // public view
  assert.equal(svc.listSlots({ offeringId: o.id })[0].meetingRef, undefined);
  const confirmed = await svc.confirmPayment(b.id, { paymentId: "pay_1", clientId: "client1" });
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.meetingRef, "https://meet.example/secret");
  assert.equal((await svc.confirmPayment(b.id, { paymentId: "pay_1", clientId: "client1" })).status, "confirmed");
  const slot2 = slotAt(svc, o.id, "2026-01-07T10:00:00.000Z");
  const b2 = svc.book(slot2.id, { clientId: "client2" });
  await rejects(svc.confirmPayment(b2.id, { paymentId: "pay_1", clientId: "client2" }), "PAYMENT_ALREADY_USED");
  await rejects(svc.confirmPayment(b2.id, { paymentId: "pay_2", clientId: "client1" }), "FORBIDDEN");
});

test("no verifier / wrong amount: never confirmed on a claim", async () => {
  const { svc } = makeService({ paymentVerifier: null });
  const o = paidOffering(svc);
  const slot = slotAt(svc, o.id, "2026-01-06T10:00:00.000Z");
  const b = svc.book(slot.id, { clientId: "client1" });
  await rejects(svc.confirmPayment(b.id, { paymentId: "p1", clientId: "client1" }), "PAYMENT_VERIFIER_NOT_CONFIGURED");
  assert.equal(svc.getBooking(b.id, { actorId: "client1" }).status, "pending_payment");

  const bad = makeService({ paymentVerifier: async () => ({ status: "succeeded" }) }); // bare claim, no echo
  const o2 = paidOffering(bad.svc);
  const s2 = slotAt(bad.svc, o2.id, "2026-01-06T10:00:00.000Z");
  const b2 = bad.svc.book(s2.id, { clientId: "client1" });
  await rejects(bad.svc.confirmPayment(b2.id, { paymentId: "p1", clientId: "client1" }), "PAYMENT_NOT_VERIFIED");
});

test("hold expiry releases the slot; expired hold cannot confirm", async () => {
  const { svc, advanceMs } = makeService({ holdMinutes: 15 });
  const o = paidOffering(svc);
  const slot = slotAt(svc, o.id, "2026-01-06T10:00:00.000Z");
  const b = svc.book(slot.id, { clientId: "client1" });
  advanceMs(16 * 60000);
  assert.equal(svc.getBooking(b.id, { actorId: "client1" }).status, "expired");
  assert.equal(svc.getSlot(slot.id).remainingCapacity, 1);
  await rejects(svc.confirmPayment(b.id, { paymentId: "p1", clientId: "client1" }), "HOLD_EXPIRED");
  assert.equal(svc.book(slot.id, { clientId: "client2" }).status, "pending_payment");
});

test("free session confirms instantly; capacity + client overlap + notice/advance gates", () => {
  const { svc } = makeService();
  const o = paidOffering(svc, { priceMinor: 0, currency: null, capacity: 2, minNoticeMinutes: 120, maxAdvanceDays: 7 });
  const slot = slotAt(svc, o.id, "2026-01-03T10:00:00.000Z");
  assert.equal(svc.book(slot.id, { clientId: "c1" }).status, "confirmed");
  throws(() => svc.book(slot.id, { clientId: "c1" }), "ALREADY_BOOKED");
  svc.book(slot.id, { clientId: "c2" });
  throws(() => svc.book(slot.id, { clientId: "c3" }), "SLOT_FULL");
  const o2 = paidOffering(svc, { priceMinor: 0, currency: null });
  // different host would avoid HOST_SLOT_OVERLAP; same host overlapping slot cannot exist,
  // so client-overlap is exercised via a second host's offering:
  const o3 = svc.createOffering({ actorId: "host2", slug: `sess-${++seq}`, title: "Other",
    durationMinutes: 60, priceMinor: 0 });
  svc.publishOffering(o3.id, { actorId: "host2" });
  const s3 = svc.createSlot(o3.id, { actorId: "host2", startAt: "2026-01-03T10:30:00.000Z" });
  throws(() => svc.book(s3.id, { clientId: "c1" }), "CLIENT_OVERLAP");
  const soon = slotAt(svc, o.id, "2026-01-01T11:00:00.000Z"); // 60m ahead < 120m notice
  throws(() => svc.book(soon.id, { clientId: "c9" }), "TOO_SOON");
  const far = slotAt(svc, o.id, "2026-01-20T10:00:00.000Z");
  throws(() => svc.book(far.id, { clientId: "c9" }), "TOO_FAR_AHEAD");
  throws(() => svc.book(slot.id, { clientId: "host1" }), "FORBIDDEN");
  assert.ok(o2.id);
});

test("cancel refund states: full / partial (floored) / none by policy snapshot; idempotent", async () => {
  const { svc, setClock } = makeService();
  const o = paidOffering(svc, { priceMinor: 99999 }); // odd amount proves flooring
  const bFull = await confirmedBooking(svc, o.id, "2026-01-06T10:00:00.000Z", "c1");
  const cancelled = svc.cancelBooking(bFull.id, { actorId: "c1", reason: "plans changed" });
  assert.equal(cancelled.status, "cancelled_by_client");
  assert.equal(cancelled.refundStatus, "pending"); // owed, NOT yet refunded
  assert.equal(cancelled.refundAmountMinor, 99999);
  assert.equal(svc.cancelBooking(bFull.id, { actorId: "c1" }).refundAmountMinor, 99999); // no double

  const bPartial = await confirmedBooking(svc, o.id, "2026-01-06T12:00:00.000Z", "c2");
  setClock("2026-01-05T20:00:00.000Z"); // 16h before: <24 full, >=4 partial
  const partial = svc.cancelBooking(bPartial.id, { actorId: "c2" });
  assert.equal(partial.refundAmountMinor, 49999); // floor(99999 * 50%)
  assert.equal(partial.refundStatus, "pending");

  const bLate = await confirmedBooking(svc, o.id, "2026-01-06T14:00:00.000Z", "c3");
  setClock("2026-01-06T11:00:00.000Z"); // 3h before: inside partial cutoff
  const late = svc.cancelBooking(bLate.id, { actorId: "c3" });
  assert.equal(late.refundStatus, "not_eligible");
  assert.equal(late.refundAmountMinor, 0);
  await rejects(svc.processRefund(bLate.id, { actorId: "host1" }), "NO_REFUND_OWED");
  throws(() => svc.cancelBooking(bLate.id, { actorId: "stranger" }), "FORBIDDEN");
});

test("policy snapshot: later offering edits do not change an existing booking's refund", async () => {
  const { svc, setClock } = makeService();
  const o = paidOffering(svc);
  const b = await confirmedBooking(svc, o.id, "2026-01-06T10:00:00.000Z", "c1");
  svc.updateOffering(o.id, { actorId: "host1", fullRefundBeforeHours: 48,
    partialRefundBeforeHours: null, partialRefundPercent: null, priceMinor: 5 });
  setClock("2026-01-05T04:00:00.000Z"); // 30h before: full under snapshot (>=24), none under new (<48)
  const cancelled = svc.cancelBooking(b.id, { actorId: "c1" });
  assert.equal(cancelled.refundAmountMinor, 100000);
});

test("host cancel + cancelSlot: always 100% owed; slot freed for others after client cancel", async () => {
  const { svc, setClock } = makeService();
  const o = paidOffering(svc);
  const b = await confirmedBooking(svc, o.id, "2026-01-06T10:00:00.000Z", "c1");
  setClock("2026-01-06T09:00:00.000Z"); // 1h before — client would get nothing
  const cancelled = svc.cancelBooking(b.id, { actorId: "host1", reason: "sick" });
  assert.equal(cancelled.status, "cancelled_by_host");
  assert.equal(cancelled.refundAmountMinor, 100000);

  const s2 = slotAt(svc, o.id, "2026-01-07T10:00:00.000Z");
  const b2 = svc.book(s2.id, { clientId: "c2" });
  await svc.confirmPayment(b2.id, { paymentId: `pay_${++seq}`, clientId: "c2" });
  const res = svc.cancelSlot(s2.id, { actorId: "host1", reason: "venue" });
  assert.equal(res.slot.status, "cancelled");
  assert.equal(res.cancelledBookings[0].refundStatus, "pending");
  assert.equal(res.cancelledBookings[0].refundAmountMinor, 100000);
  assert.equal(svc.listSlots({ offeringId: o.id }).some((s) => s.id === s2.id), false);
});

test("processRefund: exact echo only, failure is retryable, no processor stays pending", async () => {
  let attempts = 0;
  const { svc } = makeService({ refundProcessor: async ({ amountMinor, currency, bookingId }) => {
    attempts++;
    if (attempts === 1) return { status: "failed" };
    return { status: "succeeded", amountMinor, currency, bookingId, refundId: "rf_1" };
  } });
  const o = paidOffering(svc);
  const b = await confirmedBooking(svc, o.id, "2026-01-06T10:00:00.000Z", "c1");
  svc.cancelBooking(b.id, { actorId: "c1" });
  await rejects(svc.processRefund(b.id, { actorId: "host1" }), "REFUND_NOT_CONFIRMED");
  assert.equal(svc.getBooking(b.id, { actorId: "c1" }).refundStatus, "failed");
  const done = await svc.processRefund(b.id, { actorId: "host1" });
  assert.equal(done.refundStatus, "refunded");
  assert.equal(done.refundId, "rf_1");
  assert.equal((await svc.processRefund(b.id, { actorId: "host1" })).refundStatus, "refunded"); // idempotent
  await rejects(svc.processRefund(b.id, { actorId: "c1" }), "FORBIDDEN");

  const noProc = makeService({ refundProcessor: null });
  const o2 = paidOffering(noProc.svc);
  const b2 = await confirmedBooking(noProc.svc, o2.id, "2026-01-06T10:00:00.000Z", "c1");
  noProc.svc.cancelBooking(b2.id, { actorId: "c1" });
  await rejects(noProc.svc.processRefund(b2.id, { actorId: "host1" }), "REFUND_PROCESSOR_NOT_CONFIGURED");
  assert.equal(noProc.svc.getBooking(b2.id, { actorId: "c1" }).refundStatus, "pending");
});

test("reschedule: carries payment, respects capacity + client cutoff", async () => {
  const { svc, setClock } = makeService();
  const o = paidOffering(svc);
  const b = await confirmedBooking(svc, o.id, "2026-01-06T10:00:00.000Z", "c1");
  const target = slotAt(svc, o.id, "2026-01-08T10:00:00.000Z");
  const moved = svc.rescheduleBooking(b.id, { actorId: "c1", newSlotId: target.id });
  assert.equal(moved.slotId, target.id);
  assert.equal(moved.status, "confirmed");
  assert.ok(moved.paymentId);
  assert.equal(svc.getSlot(b.slotId).remainingCapacity, 1); // old slot freed
  assert.equal(svc.getSlot(target.id).remainingCapacity, 0);
  setClock("2026-01-08T00:00:00.000Z"); // 10h before new start < 24h cutoff
  const target2 = slotAt(svc, o.id, "2026-01-09T10:00:00.000Z");
  throws(() => svc.rescheduleBooking(b.id, { actorId: "c1", newSlotId: target2.id }), "RESCHEDULE_TOO_LATE");
  assert.equal(svc.rescheduleBooking(b.id, { actorId: "host1", newSlotId: target2.id }).slotId, target2.id);
});

test("complete / no-show states and their refund consequences", async () => {
  const { svc, setClock } = makeService();
  const o = paidOffering(svc);
  const b1 = await confirmedBooking(svc, o.id, "2026-01-06T10:00:00.000Z", "c1");
  const b2 = await confirmedBooking(svc, o.id, "2026-01-06T12:00:00.000Z", "c2");
  const b3 = await confirmedBooking(svc, o.id, "2026-01-06T14:00:00.000Z", "c3");
  throws(() => svc.markCompleted(b1.id, { actorId: "host1" }), "SESSION_NOT_STARTED");
  setClock("2026-01-06T11:05:00.000Z");
  assert.equal(svc.markCompleted(b1.id, { actorId: "host1" }).status, "completed");
  throws(() => svc.cancelBooking(b1.id, { actorId: "c1" }), "INVALID_STATE");
  setClock("2026-01-06T12:20:00.000Z"); // start + 20m >= 15m grace
  const ns = svc.markNoShow(b2.id, { actorId: "host1", who: "client" });
  assert.equal(ns.status, "no_show_client");
  assert.equal(ns.refundStatus, "not_eligible");
  setClock("2026-01-06T14:20:00.000Z");
  const hn = svc.markNoShow(b3.id, { actorId: "host1", who: "host" });
  assert.equal(hn.status, "no_show_host");
  assert.equal(hn.refundStatus, "pending");
  assert.equal(hn.refundAmountMinor, 100000);
});

test("kill-switch: booking/publishing/refunds gated, reads + cancellation always work", async () => {
  const { svc } = makeService();
  const o = paidOffering(svc);
  const b = await confirmedBooking(svc, o.id, "2026-01-06T10:00:00.000Z", "c1");
  throws(() => svc.killSwitch.set("booking", false, { by: "admin" }), "REASON_REQUIRED");
  svc.killSwitch.set("module", false, { by: "admin", reason: "incident" });
  const slot = svc.listSlots({ offeringId: o.id })[0]; // reads stay up
  assert.ok(slot.id);
  throws(() => svc.book(slot.id, { clientId: "c2" }), "MODULE_DISABLED");
  throws(() => svc.createSlot(o.id, { actorId: "host1", startAt: "2026-01-09T10:00:00.000Z" }), "MODULE_DISABLED");
  const cancelled = svc.cancelBooking(b.id, { actorId: "c1" }); // never trapped
  assert.equal(cancelled.refundStatus, "pending");
  await rejects(svc.processRefund(b.id, { actorId: "host1" }), "MODULE_DISABLED");
  svc.killSwitch.set("module", true, { by: "admin" });
  assert.equal((await svc.processRefund(b.id, { actorId: "host1" })).refundStatus, "refunded");
  assert.equal(svc.killSwitch.snapshot().history.length, 2);
});

test("summary: recorded only, per-currency, pending refund not deducted", async () => {
  const { svc } = makeService();
  const o = paidOffering(svc);
  const b1 = await confirmedBooking(svc, o.id, "2026-01-06T10:00:00.000Z", "c1");
  await confirmedBooking(svc, o.id, "2026-01-06T12:00:00.000Z", "c2");
  svc.cancelBooking(b1.id, { actorId: "c1" });
  const s = svc.summary();
  assert.equal(s.source, "recorded_bookings_only");
  assert.equal(s.bookingsByStatus.confirmed, 1);
  assert.equal(s.bookingsByStatus.cancelled_by_client, 1);
  assert.deepEqual(s.money.BDT, { grossVerifiedMinor: 200000, refundedMinor: 0,
    refundPendingMinor: 100000, refundFailedMinor: 0, netMinor: 200000 });
  await svc.processRefund(b1.id, { actorId: "host1" });
  assert.equal(svc.summary().money.BDT.netMinor, 100000);
});

test("validation: float price, bad policy pair, draft offering not bookable", () => {
  const { svc } = makeService();
  throws(() => svc.createOffering({ actorId: "h", slug: "x", title: "X", durationMinutes: 60, priceMinor: 10.5, currency: "BDT" }), "INVALID_PRICE");
  throws(() => svc.createOffering({ actorId: "h", slug: "x", title: "X", durationMinutes: 60, priceMinor: 100 }), "INVALID_CURRENCY");
  throws(() => paidOffering(svc, { partialRefundPercent: null }), "VALIDATION_FAILED");
  throws(() => paidOffering(svc, { partialRefundBeforeHours: 24 }), "VALIDATION_FAILED");
  const draft = svc.createOffering({ actorId: "host1", slug: `draft-${++seq}`, title: "D", durationMinutes: 60 });
  const slot = svc.createSlot(draft.id, { actorId: "host1", startAt: "2026-01-06T10:00:00.000Z" });
  throws(() => svc.book(slot.id, { clientId: "c1" }), "OFFERING_NOT_PUBLISHED");
  svc.publishOffering(draft.id, { actorId: "host1" });
  svc.archiveOffering(draft.id, { actorId: "host1" });
  throws(() => svc.book(slot.id, { clientId: "c1" }), "OFFERING_NOT_PUBLISHED");
  throws(() => svc.publishOffering(draft.id, { actorId: "host1" }), "INVALID_STATE");
});

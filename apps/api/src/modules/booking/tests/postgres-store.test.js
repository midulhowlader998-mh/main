import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresBookingStore } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    const maxPlaceholder = Math.max(0, ...[...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(params.length, maxPlaceholder,
      `placeholder count ${maxPlaceholder} != params ${params.length}: ${text}`);
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim())) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresBookingStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const START = "2026-12-27T04:00:00.000Z";
const END = "2026-12-27T05:00:00.000Z";
const offeringRow = {
  id: "off_1", slug: "ielts-1to1", host_id: "host_1", title: "IELTS 1:1",
  description: null, duration_minutes: 60, price_minor: "100000",
  currency: "BDT", capacity: 1, buffer_minutes: 15, min_notice_minutes: 0,
  max_advance_days: null, full_refund_before_hours: 24,
  partial_refund_before_hours: 4, partial_refund_percent: 50,
  meeting_ref: "https://meet.example/secret", status: "published",
  published_at: new Date(AT), created_at: new Date(AT),
  updated_at: new Date(AT),
};
const slotRow = {
  id: "slot_1", offering_id: "off_1", host_id: "host_1",
  start_at: new Date(START), end_at: new Date(END), status: "open",
  meeting_ref: null, cancel_reason: null,
  created_at: new Date(AT), updated_at: new Date(AT),
};
const bookingRow = {
  id: "bkg_1", slot_id: "slot_1", offering_id: "off_1",
  client_id: "client_1", status: "confirmed", price_minor: "100000",
  currency: "BDT", full_refund_before_hours: 24,
  partial_refund_before_hours: 4, partial_refund_percent: 50,
  payment_id: "pay_1", paid_at: new Date(AT), hold_expires_at: null,
  refund_status: "none", refund_amount_minor: "0", refund_id: null,
  refunded_at: null, refund_reason: null, cancelled_at: null,
  cancel_reason: null, idempotency_key: "book-key-1", notes: null,
  created_at: new Date(AT), updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresBookingStore(null), TypeError);
  assert.throws(() => new PostgresBookingStore({}), TypeError);
});

test("upsertSlot requires the denormalised hostId", async () => {
  const { store } = fakeStore([{ match: "INSERT INTO booking_slots" }]);
  const slot = {
    id: "slot_1", offeringId: "off_1", startAt: START, endAt: END,
    status: "open", meetingRef: null, cancelReason: null,
    createdAt: AT, updatedAt: AT,
  };
  await assert.rejects(store.upsertSlot(slot), TypeError);
  assert.deepEqual(await store.upsertSlot(slot, "host_1"), slot);
});

test("unique/exclusion backstops map to service codes", async () => {
  const dup = (constraint) => Object.assign(new Error("duplicate key"),
    { code: "23505", constraint });
  const overlap = Object.assign(new Error("exclusion violation"),
    { code: "23P01", constraint: "booking_slots_host_id_start_at_excl" });
  const { store } = fakeStore([
    { match: "INSERT INTO booking_offerings",
      error: dup("booking_offerings_slug_key") },
    { match: "INSERT INTO booking_bookings",
      error: dup("booking_bookings_payment_id_key") },
    { match: "INSERT INTO booking_slots", error: overlap },
  ]);
  const offering = {
    id: "off_1", slug: "ielts-1to1", hostId: "host_1", title: "IELTS 1:1",
    description: null, durationMinutes: 60, priceMinor: 100000,
    currency: "BDT", capacity: 1, bufferMinutes: 15, minNoticeMinutes: 0,
    maxAdvanceDays: null, fullRefundBeforeHours: 24,
    partialRefundBeforeHours: 4, partialRefundPercent: 50,
    meetingRef: null, status: "published", publishedAt: AT,
    createdAt: AT, updatedAt: AT,
  };
  await assert.rejects(store.upsertOffering(offering),
    (err) => err.code === "SLUG_TAKEN");
  await assert.rejects(store.upsertBooking({
    id: "bkg_2", slotId: "slot_1", offeringId: "off_1",
    clientId: "client_2", status: "confirmed", priceMinor: 100000,
    currency: "BDT",
    policy: { fullRefundBeforeHours: 24, partialRefundBeforeHours: 4,
      partialRefundPercent: 50 },
    paymentId: "pay_1", paidAt: AT, holdExpiresAt: null,
    refundStatus: "none", refundAmountMinor: 0, refundId: null,
    refundedAt: null, refundReason: null, cancelledAt: null,
    cancelReason: null, notes: null, createdAt: AT, updatedAt: AT,
  }), (err) => err.code === "CONFLICT");
  await assert.rejects(store.upsertSlot({
    id: "slot_2", offeringId: "off_1", startAt: START, endAt: END,
    status: "open", meetingRef: null, cancelReason: null,
    createdAt: AT, updatedAt: AT,
  }, "host_1"), (err) => err.code === "SLOT_OVERLAP");
});

test("hydrate: indexes rebuilt, meeting ref only for the confirmed client", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM booking_offerings ORDER BY", rows: [offeringRow] },
    { match: "FROM booking_availability ORDER BY", rows: [] },
    { match: "FROM booking_blackouts ORDER BY", rows: [] },
    { match: "FROM booking_slots ORDER BY", rows: [slotRow] },
    { match: "FROM booking_bookings ORDER BY", rows: [bookingRow] },
    { match: "FROM booking_audit_log ORDER BY", rows: [] },
    { match: "FROM booking_kill_switch ORDER BY",
      rows: [{ flag: "refunds", enabled: false }] },
  ]);
  const service = await store.hydrate(null, { now: () => AT });
  assert.equal(queue.length, 0);
  assert.equal(service.slugIndex.get("ielts-1to1"), "off_1");
  assert.equal(service.paymentUse.get("pay_1"), "bkg_1");
  assert.equal(service.idempotency.get("client_1:book-key-1"), "bkg_1");
  assert.equal(service.killSwitch.isEnabled("refunds"), false);
  // Public offering view never carries the meeting ref.
  assert.equal(service.getOffering("off_1", { actorId: "stranger" }).meetingRef, null);
  // Confirmed client sees it; policy snapshot round-trips nested.
  const view = service.getBooking("bkg_1", { actorId: "client_1" });
  assert.equal(view.meetingRef, "https://meet.example/secret");
  assert.deepEqual(view.policy, {
    fullRefundBeforeHours: 24, partialRefundBeforeHours: 4,
    partialRefundPercent: 50,
  });
  assert.equal(view.priceMinor, 100000); // bigint string -> int
  // Idempotent replay after restart returns the same booking.
  const replay = service.book("slot_1",
    { clientId: "client_1", idempotencyKey: "book-key-1" });
  assert.equal(replay.id, "bkg_1");
});

test("migration 0002 adds the kill-switch table", () => {
  const up = readFileSync(new URL(
    "../migrations/0002_booking_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0002_booking_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE booking_kill_switch/);
  assert.match(down, /DROP TABLE IF EXISTS booking_kill_switch/);
});

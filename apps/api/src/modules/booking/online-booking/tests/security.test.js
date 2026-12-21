import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createOnlineBookingService } from "../service.js";

const T0 = Date.parse("2027-01-05T09:00:00Z");
const teacher = { tenantId: "t1", actorId: "teacher1", role: "teacher", ageBand: "adult" };
const learner = (id, extra = {}) => ({ tenantId: "t1", actorId: id, role: "learner", ageBand: "adult", ...extra });
function make(opts = {}) {
  let clock = T0, n = 0;
  const svc = createOnlineBookingService({ now: () => clock, idGen: (p) => `${p}_${++n}`, ...opts });
  return { svc, advance: (ms) => { clock += ms; } };
}
const slotInput = (extra = {}) => ({
  kind: "live_class_seat", titleBn: "লাইভ ক্লাস", titleEn: "Live class",
  startsAt: "2027-01-06T09:00:00Z", endsAt: "2027-01-06T10:00:00Z",
  capacity: 2, priceMinor: 0, currency: "BDT", joinReference: "join-secret-1", ...extra,
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটের খণ্ড-বুকিং-অডিট কিছুই দেখা যায় না", async () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput());
  const b = svc.hold(learner("s1"), s.id);
  const outsider = { tenantId: "t2", actorId: "s1", role: "learner", ageBand: "adult" };
  const outAdmin = { tenantId: "t2", actorId: "admin2", role: "institution_admin", ageBand: "adult" };
  assert.equal(svc.listAvailability(outsider).total, 0);
  assert.throws(() => svc.hold(outsider, s.id), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.cancel(outsider, b.id), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.getJoinRef(outsider, b.id), (e) => e.code === "NOT_FOUND");
  assert.equal(svc.auditTrail(outAdmin).total, 0);
  assert.equal(svc.stats(outAdmin).slots, 0);
  assert.equal(svc.myBookings(outsider).total, 0);
});

test("অন্যের বুকিং বাতিল বা নিশ্চিত করা যায় না; ভূমিকা বাড়ানো যায় না", async () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput());
  const b = svc.hold(learner("s1"), s.id);
  assert.throws(() => svc.cancel(learner("s2"), b.id), (e) => e.code === "FORBIDDEN");
  await assert.rejects(svc.confirm(learner("s2"), b.id), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.createSlot(learner("s1"), slotInput()), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.auditTrail(learner("s1")), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.closeSlot(learner("s1"), s.id), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.hold(teacher, s.id), (e) => e.code === "FORBIDDEN");
});

test("দেহে পরিচয়-পেমেন্ট-আসন বসানো প্রত্যাখ্যান; যোগাযোগের তথ্য নয়", () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput());
  for (const body of [{ tenantId: "t2" }, { actorId: "x" }, { role: "platform_admin" },
      { ageBand: "adult" }, { guardianConsent: true }, { paid: true },
      { paymentStatus: "succeeded" }, { seatNo: 1 }, { joinRef: "x" },
      { notes: "call me" }, { email: "a@b.com" }, { phone: "01700000000" }])
    assert.throws(() => svc.hold(learner("s1"), s.id, body), (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => svc.createSlot(teacher, slotInput({ titleEn: "mail me a@b.com" })),
    (e) => e.code === "VALIDATION");
});

test("শিশু-নিরাপত্তা: সম্মতি ছাড়া নয়, অনুমতি-খণ্ড ছাড়া নয়, বয়স অজানা হলে নয়", () => {
  const { svc } = make();
  const adultOnly = svc.createSlot(teacher, slotInput());
  const minor = learner("kid1", { ageBand: "minor", guardianConsent: true });
  assert.throws(() => svc.hold(minor, adultOnly.id), (e) => e.code === "CHILD_SAFETY");
  const other = { ...teacher, actorId: "teacher2" };
  assert.throws(() => svc.createSlot(other, slotInput({ allowsMinor: true })),
    (e) => e.code === "CHILD_SAFETY");
  const safe = svc.createSlot(other, slotInput({
    startsAt: "2027-01-07T09:00:00Z", endsAt: "2027-01-07T10:00:00Z",
    allowsMinor: true, guardianWelcome: true, safeguardingPolicy: "recorded_and_guardian_present" }));
  assert.throws(() => svc.hold(learner("kid2", { ageBand: "minor" }), safe.id),
    (e) => e.code === "CHILD_SAFETY");
  assert.equal(svc.hold(minor, safe.id).state, "held");
  assert.throws(() => svc.hold(learner("u1", { ageBand: "unknown" }), safe.id),
    (e) => e.code === "CHILD_SAFETY");
});

test("যোগদান-তথ্য ফাঁস হলে ঘূর্ণন: পুরোনোটা আর দেওয়া হয় না", async () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput());
  const b = svc.hold(learner("s1"), s.id);
  await svc.confirm(learner("s1"), b.id);
  assert.equal(svc.getJoinRef(learner("s1"), b.id).joinReference, "join-secret-1");
  svc.rotateJoinRef(teacher, s.id, { joinReference: "join-secret-2" });
  assert.equal(svc.getJoinRef(learner("s1"), b.id).joinReference, "join-secret-2");
  const audit = svc.auditTrail({ tenantId: "t1", actorId: "admin", role: "institution_admin", ageBand: "adult" });
  assert.equal(JSON.stringify(audit).includes("join-secret"), false);
});

test("পেমেন্ট যাচাই চলাকালে ধারণ শেষ হলে আসন ফিরে আসে না", async () => {
  let release;
  const slowPort = { verify: (r) => new Promise((res) => {
    release = () => res({ status: "succeeded", amountMinor: r.amountMinor, currency: r.currency, bookingId: r.bookingId });
  }) };
  const { svc, advance } = make({ paymentPort: slowPort, holdTtlMs: 60000 });
  const s = svc.createSlot(teacher, slotInput({ priceMinor: 10000, capacity: 1 }));
  const b = svc.hold(learner("s1"), s.id);
  const pending = svc.confirm(learner("s1"), b.id, { paymentId: "pay1" });
  advance(61000);
  release();
  await assert.rejects(pending, (e) => e.code === "HOLD_EXPIRED");
  assert.equal(svc.myBookings(learner("s1")).bookings[0].state, "expired");
  assert.equal(svc.hold(learner("s2"), s.id).seatNo, 1);
});

test("যুগপৎ ধারণের চেষ্টা: আসনের বেশি কেউ পায় না, আসন-সংখ্যা অনন্য", () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput({ capacity: 3 }));
  const results = [];
  for (let i = 1; i <= 10; i++) {
    try { results.push(svc.hold(learner(`s${i}`), s.id)); }
    catch (e) { assert.equal(e.code, "SLOT_FULL"); }
  }
  assert.equal(results.length, 3);
  assert.deepEqual(results.map((b) => b.seatNo).sort(), [1, 2, 3]);
});

test("লেখা বন্ধ থাকলে নতুন ধারণ নয়, বাতিল তবু চলবে", async () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput());
  const b = svc.hold(learner("s1"), s.id);
  const frozen = make({ writesEnabled: false }).svc;
  assert.throws(() => frozen.createSlot(teacher, slotInput()), (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.cancel(learner("s1"), b.id).state, "cancelled");
});

test("পরিসংখ্যান সৎ: গ্রাহক শূন্য, আয় শূন্য, পাইলট শূন্য, পোর্ট অসংযুক্ত", () => {
  const { svc } = make();
  const stats = svc.stats({ tenantId: "t1", actorId: "admin", role: "platform_admin", ageBand: "adult" });
  assert.equal(stats.customers, 0); assert.equal(stats.revenueMinor, 0); assert.equal(stats.pilot, 0);
  assert.equal(stats.paymentBound, false); assert.equal(stats.refundBound, false);
});

test("মাইগ্রেশন: ডিজিটাল-মাত্র, আসন-অনন্য, RLS, যোগাযোগের কলাম নেই", () => {
  const sql = readFileSync(new URL("../migrations/0001_online_booking.sql", import.meta.url), "utf8");
  assert.match(sql, /online_booking_live_seat/);
  assert.match(sql, /online_booking_payment_once/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /'online_session','live_class_seat','digital_consultation'/);
  assert.doesNotMatch(sql, /\bnotes\b|\bemail\b|\bphone\b/);
  assert.match(sql, /NOT allows_minor OR \(guardian_welcome/);
});

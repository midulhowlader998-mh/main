import { test } from "node:test";
import assert from "node:assert/strict";
import { createOnlineBookingService } from "../service.js";
import { createOnlineBookingRoutes } from "../routes.js";
import { onlineBookingScreen } from "../screen.js";
import { ERROR_TEXT } from "../errors.js";

const T0 = Date.parse("2027-01-05T09:00:00Z");
const teacher = { tenantId: "t1", actorId: "teacher1", role: "teacher", ageBand: "adult" };
const learner = (id, extra = {}) => ({ tenantId: "t1", actorId: id, role: "learner", ageBand: "adult", ...extra });
function make(opts = {}) {
  let clock = T0, n = 0;
  const svc = createOnlineBookingService({ now: () => clock, idGen: (p) => `${p}_${++n}`, ...opts });
  return { svc, advance: (ms) => { clock += ms; } };
}
const slotInput = (extra = {}) => ({
  kind: "online_session", titleBn: "গণিত সাক্ষাৎ", titleEn: "Maths session",
  startsAt: "2027-01-06T09:00:00Z", endsAt: "2027-01-06T10:00:00Z",
  capacity: 1, priceMinor: 0, currency: "BDT", joinReference: "join-secret-1", ...extra,
});
const paidPort = { verify: async (r) => ({ status: "succeeded", amountMinor: r.amountMinor, currency: r.currency, bookingId: r.bookingId }) };

test("বিনামূল্যের খণ্ড: ধরা, নিশ্চিত, যোগদান-তথ্য শুধু নিশ্চিতের পর", async () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput());
  assert.equal(s.seatsFree, 1);
  assert.equal("joinReference" in s, false);
  const b = svc.hold(learner("s1"), s.id, { idempotencyKey: "k1" });
  assert.equal(b.state, "held"); assert.equal(b.seatNo, 1);
  assert.throws(() => svc.getJoinRef(learner("s1"), b.id), (e) => e.code === "INVALID_STATE");
  const c = await svc.confirm(learner("s1"), b.id);
  assert.equal(c.state, "confirmed");
  assert.equal(svc.getJoinRef(learner("s1"), b.id).joinReference, "join-secret-1");
  assert.throws(() => svc.getJoinRef(learner("s2"), b.id), (e) => e.code === "FORBIDDEN");
});

test("শারীরিক সেবা প্রত্যাখ্যান: হোটেল বা স্থান বুকিং নয়", () => {
  const { svc } = make();
  for (const kind of ["hotel_room", "venue", "restaurant_table", "physical_class"])
    assert.throws(() => svc.createSlot(teacher, slotInput({ kind })), (e) => e.code === "DIGITAL_ONLY");
});

test("এক আসনে দ্বৈত বুকিং অসম্ভব: দ্বিতীয়জন পূর্ণ দেখে, অপেক্ষা-তালিকা ক্রম মানে", async () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput());
  const b1 = svc.hold(learner("s1"), s.id);
  assert.throws(() => svc.hold(learner("s2"), s.id), (e) => e.code === "SLOT_FULL");
  const w2 = svc.joinWaitlist(learner("s2"), s.id);
  const w3 = svc.joinWaitlist(learner("s3"), s.id);
  assert.equal(w2.position, 1); assert.equal(w3.position, 2);
  await svc.confirm(learner("s1"), b1.id);
  svc.cancel(learner("s1"), b1.id);
  const mine2 = svc.myBookings(learner("s2")).bookings;
  assert.equal(mine2.length, 1); assert.equal(mine2[0].state, "held"); assert.equal(mine2[0].seatNo, 1);
  assert.equal(svc.myBookings(learner("s3")).total, 0);
  assert.throws(() => svc.hold(learner("s3"), s.id), (e) => e.code === "SLOT_FULL");
});

test("ধারণের মেয়াদ শেষ হলে আসন মুক্ত হয় ও পরেরজন পায়", () => {
  const { svc, advance } = make({ holdTtlMs: 60000 });
  const s = svc.createSlot(teacher, slotInput());
  svc.hold(learner("s1"), s.id);
  svc.joinWaitlist(learner("s2"), s.id);
  advance(61000);
  const list = svc.listAvailability(learner("s2"));
  assert.equal(list.slots[0].seatsFree, 0); // promoted hold occupies it
  assert.equal(svc.myBookings(learner("s1")).bookings[0].state, "expired");
  assert.equal(svc.myBookings(learner("s2")).bookings[0].state, "held");
});

test("পেমেন্ট পোর্ট অসংযুক্ত: অর্থসহ বুকিং নিশ্চিত হয় না, আসন ধরা থাকে", async () => {
  const { svc } = make();
  assert.equal(svc.paymentBound, false);
  const s = svc.createSlot(teacher, slotInput({ priceMinor: 50000 }));
  const b = svc.hold(learner("s1"), s.id);
  assert.equal(b.state, "pending_payment");
  await assert.rejects(svc.confirm(learner("s1"), b.id, { paymentId: "p1" }),
    (e) => e.code === "PAYMENT_PORT_UNBOUND" && e.status === 503);
  assert.equal(svc.myBookings(learner("s1")).bookings[0].state, "pending_payment");
  assert.equal(svc.listAvailability(learner("s2")).slots[0].seatsFree, 0);
});

test("পোর্ট যুক্ত হলে হুবহু মিল ছাড়া নিশ্চিত নয়; এক পেমেন্ট একবারই", async () => {
  const { svc } = make({ paymentPort: paidPort });
  const s = svc.createSlot(teacher, slotInput({ priceMinor: 50000, capacity: 2 }));
  const b1 = svc.hold(learner("s1"), s.id);
  const b2 = svc.hold(learner("s2"), s.id);
  assert.notEqual(b1.seatNo, b2.seatNo);
  assert.equal((await svc.confirm(learner("s1"), b1.id, { paymentId: "pay1" })).state, "confirmed");
  await assert.rejects(svc.confirm(learner("s2"), b2.id, { paymentId: "pay1" }),
    (e) => e.code === "PAYMENT_NOT_VERIFIED");
  const wrong = make({ paymentPort: { verify: async () => ({ status: "succeeded", amountMinor: 1, currency: "BDT", bookingId: "x" }) } });
  const ws = wrong.svc.createSlot(teacher, slotInput({ priceMinor: 50000 }));
  const wb = wrong.svc.hold(learner("s1"), ws.id);
  await assert.rejects(wrong.svc.confirm(learner("s1"), wb.id, { paymentId: "p9" }),
    (e) => e.code === "PAYMENT_NOT_VERIFIED");
  assert.equal(wrong.svc.myBookings(learner("s1")).bookings[0].state, "pending_payment");
});

test("বাতিলে ফেরত পাওনা লেখা থাকে; পোর্ট ছাড়া ফেরত পাঠানো দাবি নয়", async () => {
  const { svc } = make({ paymentPort: paidPort });
  const s = svc.createSlot(teacher, slotInput({ priceMinor: 50000 }));
  const b = svc.hold(learner("s1"), s.id);
  await svc.confirm(learner("s1"), b.id, { paymentId: "pay1" });
  const c = svc.cancel(learner("s1"), b.id);
  assert.equal(c.refundOwedMinor, 50000); assert.equal(c.refundStatus, "pending");
  await assert.rejects(svc.processRefund(teacher, b.id), (e) => e.code === "REFUND_PORT_UNBOUND");
  assert.equal(svc.cancel(learner("s1"), b.id).refundOwedMinor, 50000); // idempotent
});

test("ফেরত পোর্ট হুবহু মিললে তবেই refunded", async () => {
  const { svc } = make({ paymentPort: paidPort,
    refundPort: { send: async (r) => ({ status: "succeeded", refundId: "r1", amountMinor: r.amountMinor, currency: r.currency, bookingId: r.bookingId }) } });
  const s = svc.createSlot(teacher, slotInput({ priceMinor: 40000 }));
  const b = svc.hold(learner("s1"), s.id);
  await svc.confirm(learner("s1"), b.id, { paymentId: "pay1" });
  svc.cancel(teacher, b.id);
  assert.equal((await svc.processRefund(teacher, b.id)).refundStatus, "refunded");
});

test("পুনঃনির্ধারণ: লক্ষ্য পূর্ণ হলে পুরোনো বুকিং অক্ষত; সফল হলে পুরোনো আসন মুক্ত", async () => {
  const { svc } = make();
  const s1 = svc.createSlot(teacher, slotInput());
  const other = { ...teacher, actorId: "teacher2" };
  const s2 = svc.createSlot(other, slotInput({ startsAt: "2027-01-07T09:00:00Z", endsAt: "2027-01-07T10:00:00Z" }));
  const b1 = svc.hold(learner("s1"), s1.id);
  await svc.confirm(learner("s1"), b1.id);
  svc.hold(learner("s2"), s2.id);
  assert.throws(() => svc.reschedule(learner("s1"), b1.id, { toSlotId: s2.id }), (e) => e.code === "SLOT_FULL");
  assert.equal(svc.myBookings(learner("s1")).bookings[0].slotId, s1.id);
  const s3 = svc.createSlot(other, slotInput({ startsAt: "2027-01-08T09:00:00Z", endsAt: "2027-01-08T10:00:00Z" }));
  const moved = svc.reschedule(learner("s1"), b1.id, { toSlotId: s3.id });
  assert.equal(moved.slotId, s3.id); assert.equal(moved.state, "confirmed");
  assert.equal(svc.listAvailability(learner("s9")).slots.find((x) => x.id === s1.id).seatsFree, 1);
});

test("সেবাদাতা প্রাপ্যতা তুললে নিশ্চিত বুকিং থাকে; খণ্ড বাতিলে পুরো ফেরত পাওনা", async () => {
  const { svc } = make({ paymentPort: paidPort });
  const s = svc.createSlot(teacher, slotInput({ priceMinor: 30000, capacity: 2 }));
  const b1 = svc.hold(learner("s1"), s.id);
  await svc.confirm(learner("s1"), b1.id, { paymentId: "pay1" });
  svc.hold(learner("s2"), s.id);
  svc.closeSlot(teacher, s.id);
  assert.equal(svc.myBookings(learner("s1")).bookings[0].state, "confirmed");
  assert.equal(svc.myBookings(learner("s2")).bookings[0].state, "expired");
  assert.throws(() => svc.hold(learner("s3"), s.id), (e) => e.code === "SLOT_CLOSED");
  const r = svc.cancelSlotByProvider(teacher, s.id);
  assert.equal(r.refundOwedMinor, 30000);
  assert.equal(svc.myBookings(learner("s1")).bookings[0].refundStatus, "pending");
});

test("ধারণক্ষমতা নিশ্চিত বুকিংয়ের নিচে নামানো যায় না; বাড়ালে অপেক্ষা-তালিকা ডাক পায়", async () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput({ capacity: 2 }));
  for (const id of ["s1", "s2"]) { const b = svc.hold(learner(id), s.id); await svc.confirm(learner(id), b.id); }
  svc.joinWaitlist(learner("s3"), s.id);
  assert.throws(() => svc.setCapacity(teacher, s.id, { capacity: 1 }), (e) => e.code === "CAPACITY_BELOW_BOOKED");
  svc.setCapacity(teacher, s.id, { capacity: 3 });
  assert.equal(svc.myBookings(learner("s3")).bookings[0].state, "held");
});

test("দ্বৈত জমা: একই idempotency চাবিতে একই বুকিং ফেরে", () => {
  const { svc } = make();
  const s = svc.createSlot(teacher, slotInput({ capacity: 2 }));
  const a = svc.hold(learner("s1"), s.id, { idempotencyKey: "same" });
  const b = svc.hold(learner("s1"), s.id, { idempotencyKey: "same" });
  assert.equal(a.id, b.id);
  assert.throws(() => svc.hold(learner("s1"), s.id, { idempotencyKey: "other" }), (e) => e.code === "ALREADY_BOOKED");
});

test("গণ-ধারণ আটকানো: সীমার বেশি ধরে রাখা যায় না", () => {
  const { svc } = make({ maxActiveHoldsPerActor: 2 });
  const ids = [];
  for (let d = 6; d <= 8; d++) {
    const t = { ...teacher, actorId: `teacher${d}` };
    ids.push(svc.createSlot(t, slotInput({
      startsAt: `2027-01-0${d}T09:00:00Z`, endsAt: `2027-01-0${d}T10:00:00Z` })).id);
  }
  svc.hold(learner("s1"), ids[0]); svc.hold(learner("s1"), ids[1]);
  assert.throws(() => svc.hold(learner("s1"), ids[2]), (e) => e.code === "HOLD_LIMIT");
});

test("সেবাদাতার একই সঙ্গে দুই খণ্ড নয়; শিক্ষার্থীর উপচে-পড়া বুকিং নয়", () => {
  const { svc } = make();
  svc.createSlot(teacher, slotInput());
  assert.throws(() => svc.createSlot(teacher, slotInput({
    startsAt: "2027-01-06T09:30:00Z", endsAt: "2027-01-06T10:30:00Z" })), (e) => e.code === "VALIDATION");
  const other = { ...teacher, actorId: "teacher2" };
  const s2 = svc.createSlot(other, slotInput());
  const s1 = svc.listAvailability(learner("s1")).slots[0];
  svc.hold(learner("s1"), s1.id);
  assert.throws(() => svc.hold(learner("s1"), s2.id), (e) => e.code === "ALREADY_BOOKED");
});

test("পর্দা: বাংলা-ইংরেজি একটিমাত্র বদল, সৎ খালি অবস্থা, যোগদান-তথ্য নেই", () => {
  const { svc } = make();
  const empty = onlineBookingScreen(svc.listAvailability(learner("s1")), "bn");
  assert.equal(empty.state, "empty"); assert.equal(empty.languageToggle.count, 1);
  svc.createSlot(teacher, slotInput({ titleBn: "<b>গণিত</b>" }));
  const bn = onlineBookingScreen(svc.listAvailability(learner("s1")), "bn");
  const en = onlineBookingScreen(svc.listAvailability(learner("s1")), "en");
  assert.equal(bn.cards[0].title.includes("<b>"), false);
  assert.equal(en.cards[0].kindLabel, "Online session");
  assert.equal(JSON.stringify(bn).includes("join-secret"), false);
});

test("পথ: সেশন থেকে পরিচয়, দেহে ভাড়াটে বসালে প্রত্যাখ্যান, ত্রুটি দ্বিভাষিক", async () => {
  const { svc } = make();
  const handle = createOnlineBookingRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/online-booking/slots", actor: teacher, body: slotInput() });
  assert.equal(created.status, 201);
  const forged = await handle({ method: "POST", path: `/api/online-booking/slots/${created.body.id}/hold`,
    actor: learner("s1"), body: { tenantId: "t2", ageBand: "adult" } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(forged.body.error.messages.bn && forged.body.error.messages.en);
  const ok = await handle({ method: "POST", path: `/api/online-booking/slots/${created.body.id}/hold`,
    actor: learner("s1"), body: {} });
  assert.equal(ok.status, 201);
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, code); assert.ok(text.en.length > 0, code);
  }
});

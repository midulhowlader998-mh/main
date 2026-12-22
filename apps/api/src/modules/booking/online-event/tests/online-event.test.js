import { test } from "node:test";
import assert from "node:assert/strict";
import { createOnlineEventService } from "../service.js";
import { createOnlineEventRoutes } from "../routes.js";
import { onlineEventScreen } from "../screen.js";
import { ERROR_TEXT } from "../errors.js";

const T0 = Date.parse("2027-01-05T09:00:00Z");
const organizer = { tenantId: "t1", actorId: "org1", role: "organizer", ageBand: "adult" };
const admin = { tenantId: "t1", actorId: "admin1", role: "institution_admin", ageBand: "adult" };
const learner = (id, extra = {}) => ({ tenantId: "t1", actorId: id, role: "learner", ageBand: "adult", ...extra });
function make(opts = {}) {
  let clock = T0, n = 0;
  const svc = createOnlineEventService({ now: () => clock, idGen: (p) => `${p}_${++n}`, ...opts });
  return { svc, advance: (ms) => { clock += ms; }, set: (ms) => { clock = ms; } };
}
const eventInput = (extra = {}) => ({
  kind: "webinar", titleBn: "গণিত ওয়েবিনার", titleEn: "Maths Webinar", publish: true,
  sessions: [{ id: "s1", startsAt: "2027-01-06T09:00:00Z", endsAt: "2027-01-06T10:00:00Z" }],
  capacity: 2, priceMinor: 0, currency: "BDT", ...extra,
});
const paidPort = { verify: async (r) => ({ status: "succeeded", amountMinor: r.amountMinor, currency: r.currency, registrationId: r.registrationId }) };

test("বিনামূল্যের ইভেন্ট: খসড়া লুকানো, প্রকাশ, নিবন্ধন, নিশ্চিত, যোগদান-টোকেন শুধু মালিকের", async () => {
  const { svc } = make();
  const draft = svc.createEvent(organizer, eventInput({ publish: false }));
  assert.equal(draft.state, "draft"); assert.equal(draft.slug, "maths-webinar");
  assert.throws(() => svc.getEventBySlug(learner("a1"), draft.slug), (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listEvents(learner("a1")).total, 0);
  svc.publishEvent(organizer, draft.id);
  assert.equal(svc.getEventBySlug(learner("a1"), draft.slug).seatsFree, 2);
  const r = svc.register(learner("a1"), draft.id, { idempotencyKey: "k1" });
  assert.equal(r.state, "held"); assert.equal(r.seatNo, 1);
  assert.equal("joinToken" in r, false);
  assert.throws(() => svc.getJoinLink(learner("a1"), r.id), (e) => e.code === "INVALID_STATE");
  const again = svc.register(learner("a1"), draft.id, { idempotencyKey: "k1" });
  assert.equal(again.id, r.id);
  const c = await svc.confirm(learner("a1"), r.id);
  assert.equal(c.state, "confirmed");
  const link = svc.getJoinLink(learner("a1"), r.id);
  assert.ok(link.joinToken);
  assert.throws(() => svc.getJoinLink(learner("a2"), r.id), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.getJoinLink(organizer, r.id), (e) => e.code === "FORBIDDEN");
});

test("শারীরিক ইভেন্ট প্রত্যাখ্যান: স্থান/ঠিকানা ক্ষেত্রও নয়", () => {
  const { svc } = make();
  for (const kind of ["physical_conference", "venue_event", "hotel_seminar", "offline_workshop"])
    assert.throws(() => svc.createEvent(organizer, eventInput({ kind })), (e) => e.code === "DIGITAL_ONLY");
  assert.throws(() => svc.createEvent(organizer, eventInput({ venue: "হল" })), (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => svc.createEvent(organizer, eventInput({ address: "ঢাকা" })), (e) => e.code === "FORBIDDEN_FIELD");
});

test("আসন অখণ্ডতা: শেষ আসনে একজন, বাকিরা অপেক্ষা-তালিকায় ক্রমে, বাতিলে প্রথমজন ওঠে", async () => {
  const { svc } = make();
  const e = svc.createEvent(organizer, eventInput({ capacity: 1 }));
  const r1 = svc.register(learner("a1"), e.id);
  assert.throws(() => svc.register(learner("a2"), e.id), (x) => x.code === "EVENT_FULL");
  const w2 = svc.joinWaitlist(learner("a2"), e.id);
  const w3 = svc.joinWaitlist(learner("a3"), e.id);
  assert.equal(w2.position, 1); assert.equal(w3.position, 2);
  assert.equal(svc.joinWaitlist(learner("a2"), e.id).position, 1);
  await svc.confirm(learner("a1"), r1.id);
  svc.cancelRegistration(learner("a1"), r1.id);
  const mine2 = svc.myRegistrations(learner("a2")).registrations;
  assert.equal(mine2.length, 1); assert.equal(mine2[0].state, "held"); assert.equal(mine2[0].seatNo, 1);
  assert.equal(svc.myRegistrations(learner("a3")).total, 0);
  assert.throws(() => svc.register(learner("a3"), e.id), (x) => x.code === "EVENT_FULL");
  // Promoted hold belongs to a2 only.
  await assert.rejects(() => svc.confirm(learner("a3"), mine2[0].id), (x) => x.code === "FORBIDDEN");
});

test("ধারণের মেয়াদ শেষ হলে আসন মুক্ত হয় ও অপেক্ষমাণ পায়; দেরি-নিশ্চিতকরণ ফেরে না", async () => {
  const { svc, advance } = make({ holdTtlMs: 60000 });
  const e = svc.createEvent(organizer, eventInput({ capacity: 1 }));
  const r1 = svc.register(learner("a1"), e.id);
  svc.joinWaitlist(learner("a2"), e.id);
  advance(61000);
  assert.equal(svc.myRegistrations(learner("a1")).registrations[0].state, "expired");
  assert.equal(svc.myRegistrations(learner("a2")).registrations[0].seatNo, 1);
  await assert.rejects(() => svc.confirm(learner("a1"), r1.id), (x) => x.code === "HOLD_EXPIRED");
});

test("অর্থসহ ইভেন্ট: পেমেন্ট পোর্ট unbound থাকলে সৎ ব্যর্থতা, আসন ধরা থাকে, ভুয়া নিশ্চিত নয়", async () => {
  const { svc } = make();
  const e = svc.createEvent(organizer, eventInput({ priceMinor: 50000 }));
  const r = svc.register(learner("a1"), e.id);
  assert.equal(r.state, "pending_payment");
  await assert.rejects(() => svc.confirm(learner("a1"), r.id, { paymentId: "p1" }),
    (x) => x.code === "PAYMENT_PORT_UNBOUND" && x.status === 503);
  assert.equal(svc.myRegistrations(learner("a1")).registrations[0].state, "pending_payment");
  assert.equal(svc.stats(admin).paymentBound, false);
});

test("বাঁধা পেমেন্ট পোর্ট: হুবহু মিল ছাড়া নিশ্চিত নয়, এক পেমেন্ট একবারই", async () => {
  let verdict = null;
  const { svc } = make({ paymentPort: { verify: async (r) => verdict ?? { status: "succeeded", amountMinor: r.amountMinor, currency: r.currency, registrationId: r.registrationId } } });
  const e = svc.createEvent(organizer, eventInput({ priceMinor: 50000, capacity: 3 }));
  const r1 = svc.register(learner("a1"), e.id);
  verdict = { status: "succeeded", amountMinor: 1, currency: "BDT", registrationId: r1.id };
  await assert.rejects(() => svc.confirm(learner("a1"), r1.id, { paymentId: "p1" }), (x) => x.code === "PAYMENT_NOT_VERIFIED");
  verdict = null;
  assert.equal((await svc.confirm(learner("a1"), r1.id, { paymentId: "p1" })).state, "confirmed");
  const r2 = svc.register(learner("a2"), e.id);
  await assert.rejects(() => svc.confirm(learner("a2"), r2.id, { paymentId: "p1" }), (x) => x.code === "PAYMENT_NOT_VERIFIED");
});

test("আয়োজক বাতিল: সবার পূর্ণ ফেরত পাওনা, টোকেন প্রত্যাহার, অপেক্ষা-তালিকা খালি", async () => {
  const { svc } = make({ paymentPort: paidPort });
  const e = svc.createEvent(organizer, eventInput({ priceMinor: 40000, capacity: 2 }));
  const r1 = svc.register(learner("a1"), e.id);
  await svc.confirm(learner("a1"), r1.id, { paymentId: "p1" });
  const r2 = svc.register(learner("a2"), e.id);
  svc.joinWaitlist; // seats full after r2? capacity 2, both taken
  const w = svc.joinWaitlist(learner("a3"), e.id);
  assert.equal(w.position, 1);
  const out = svc.cancelEvent(organizer, e.id);
  assert.equal(out.state, "cancelled"); assert.equal(out.cancelledRegistrations, 2);
  assert.equal(out.refundOwedMinor, 40000);
  const mine = svc.myRegistrations(learner("a1")).registrations[0];
  assert.equal(mine.refundStatus, "pending"); assert.equal(mine.refundOwedMinor, 40000);
  assert.throws(() => svc.getJoinLink(learner("a1"), r1.id), (x) => x.code === "INVALID_STATE");
  assert.equal(svc.listRegistrations(organizer, e.id).waitlistWaiting, 0);
  // Refund port unbound: stays owed, never "refunded".
  await assert.rejects(() => svc.processRefund(organizer, r1.id), (x) => x.code === "REFUND_PORT_UNBOUND");
  assert.equal(svc.myRegistrations(learner("a1")).registrations[0].refundStatus, "pending");
  assert.equal(r2.state, "pending_payment");
});

test("নিজে বাতিলে ফেরতের সূত্র ও দ্বৈত বাতিলে দ্বৈত ফেরত নয়", async () => {
  const { svc } = make({ paymentPort: paidPort });
  const e = svc.createEvent(organizer, eventInput({ priceMinor: 10000 }));
  const r = svc.register(learner("a1"), e.id);
  await svc.confirm(learner("a1"), r.id, { paymentId: "p1" });
  const c1 = svc.cancelRegistration(learner("a1"), r.id);
  assert.equal(c1.refundOwedMinor, 10000); assert.equal(c1.refundStatus, "pending");
  const c2 = svc.cancelRegistration(learner("a1"), r.id);
  assert.equal(c2.refundOwedMinor, 10000);
  assert.equal(svc.stats(admin).refundPendingMinor, 10000);
});

test("উপস্থিতি: অধিবেশনে চেক-ইন, দ্বৈত চেক-ইন একবারই গণনা, নিবন্ধন মানেই উপস্থিত নয়", async () => {
  const { svc, set } = make();
  const e = svc.createEvent(organizer, eventInput({
    sessions: [
      { id: "s1", startsAt: "2027-01-06T09:00:00Z", endsAt: "2027-01-06T10:00:00Z" },
      { id: "s2", startsAt: "2027-01-06T11:00:00Z", endsAt: "2027-01-06T12:00:00Z" },
    ],
  }));
  const r1 = svc.register(learner("a1"), e.id); await svc.confirm(learner("a1"), r1.id);
  const r2 = svc.register(learner("a2"), e.id); await svc.confirm(learner("a2"), r2.id);
  const token = svc.getJoinLink(learner("a1"), r1.id).joinToken;
  assert.throws(() => svc.checkIn(learner("a1"), r1.id, { sessionId: "s1", joinToken: token }),
    (x) => x.code === "INVALID_STATE"); // too early
  set(Date.parse("2027-01-06T09:05:00Z"));
  const first = svc.checkIn(learner("a1"), r1.id, { sessionId: "s1", joinToken: token });
  assert.equal(first.alreadyRecorded, false);
  assert.equal(svc.checkIn(learner("a1"), r1.id, { sessionId: "s1", joinToken: token }).alreadyRecorded, true);
  const summary = svc.attendanceSummary(organizer, e.id);
  assert.equal(summary.confirmed, 2); assert.equal(summary.attendedDistinct, 1);
  assert.equal(summary.notCheckedIn, 1);
  assert.deepEqual(summary.perSession, [{ sessionId: "s1", checkedIn: 1 }, { sessionId: "s2", checkedIn: 0 }]);
});

test("সময়সূচি বদল: নিশ্চিতদের স্বীকৃতি লাগবে, দাম বদলে পুরোনো স্ন্যাপশট অটুট, ব্যর্থ হালনাগাদে কিছু বদলায় না", async () => {
  const { svc } = make();
  const e = svc.createEvent(organizer, eventInput({ priceMinor: 10000 }));
  const r = svc.register(learner("a1"), e.id);
  assert.throws(() => svc.updateEvent(organizer, e.id, { capacity: 0, titleEn: "Changed" }),
    (x) => x.code === "VALIDATION");
  assert.equal(svc.getEventBySlug(learner("a1"), e.slug).titleEn, "Maths Webinar");
  const updated = svc.updateEvent(organizer, e.id, {
    priceMinor: 20000,
    sessions: [{ id: "s1", startsAt: "2027-01-07T09:00:00Z", endsAt: "2027-01-07T10:00:00Z" }],
  });
  assert.equal(updated.priceMinor, 20000); assert.equal(updated.detailsVersion, 2);
  // r is held, not confirmed: no acknowledgement flag; snapshot price kept.
  assert.equal(svc.myRegistrations(learner("a1")).registrations[0].priceMinor, 10000);
  // Confirmed registrants must acknowledge a schedule change.
  const free = svc.createEvent(organizer, eventInput({ titleEn: "Free One" }));
  const fr = svc.register(learner("a5"), free.id);
  await svc.confirm(learner("a5"), fr.id);
  svc.updateEvent(organizer, free.id, { sessions: [
    { id: "s1", startsAt: "2027-01-08T09:00:00Z", endsAt: "2027-01-08T10:00:00Z" }] });
  assert.equal(svc.myRegistrations(learner("a5")).registrations[0].acknowledgementRequired, true);
  assert.equal(svc.acknowledgeChange(learner("a5"), fr.id).acknowledgementRequired, false);
  assert.throws(() => svc.acknowledgeChange(learner("a6"), fr.id), (x) => x.code === "FORBIDDEN");
});

test("আসন সংখ্যা জীবিত নিবন্ধনের নিচে নয়; বাড়ালে অপেক্ষমাণ ওঠে", () => {
  const { svc } = make();
  const e = svc.createEvent(organizer, eventInput({ capacity: 1 }));
  svc.register(learner("a1"), e.id);
  svc.joinWaitlist(learner("a2"), e.id);
  assert.throws(() => svc.updateEvent(organizer, e.id, { capacity: 1, sessions: [
    { id: "s1", startsAt: "2027-01-06T09:00:00Z", endsAt: "2027-01-06T10:00:00Z" }] }) && svc.updateEvent(organizer, e.id, { capacity: 0 }),
    (x) => x.code === "VALIDATION");
  const e2 = svc.createEvent(organizer, eventInput({ titleEn: "Pair", capacity: 2 }));
  svc.register(learner("b1"), e2.id); svc.register(learner("b2"), e2.id);
  assert.throws(() => svc.updateEvent(organizer, e2.id, { capacity: 1 }),
    (x) => x.code === "CAPACITY_BELOW_BOOKED");
  const grown = svc.updateEvent(organizer, e.id, { capacity: 2 });
  assert.equal(grown.seatsFree, 0);
  assert.equal(svc.myRegistrations(learner("a2")).registrations[0].seatNo, 2);
});

test("পর্দা ও রুট: বাংলা/ইংরেজি, একটিমাত্র ভাষা-নিয়ন্ত্রণ, সৎ খালি অবস্থা, টোকেন ফাঁস নয়", async () => {
  const { svc } = make();
  const empty = onlineEventScreen(svc.listEvents(learner("a1")), "bn");
  assert.equal(empty.state, "empty"); assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.emptyLabel.includes("নেই"));
  const e = svc.createEvent(organizer, eventInput({ capacity: 1 }));
  svc.register(learner("a1"), e.id);
  const bn = onlineEventScreen(svc.listEvents(learner("a2")), "bn");
  assert.equal(bn.cards[0].canWaitlist, true); assert.ok(bn.cards[0].seatsLabel.includes("অপেক্ষা"));
  const en = onlineEventScreen(svc.listEvents(learner("a2")), "en");
  assert.ok(en.cards[0].seatsLabel.includes("waitlist"));
  assert.equal(JSON.stringify(bn).includes("join_"), false);
  const handle = createOnlineEventRoutes(svc);
  const res = await handle({ method: "GET", path: "/api/online-events/screen", actor: learner("a2"), query: { locale: "en" } });
  assert.equal(res.status, 200); assert.equal(res.body.total, 1);
  const bad = await handle({ method: "DELETE", path: "/api/online-events", actor: learner("a2") });
  assert.equal(bad.status, 405); assert.ok(bad.body.error.messages.bn);
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, code); assert.ok(text.en.length > 0, code);
  }
});

test("পরিসংখ্যান সৎ: গ্রাহক ০, আয় ০, পাইলট ০", () => {
  const { svc } = make();
  svc.createEvent(organizer, eventInput());
  const s = svc.stats(admin);
  assert.equal(s.customers, 0); assert.equal(s.revenueMinor, 0); assert.equal(s.pilot, 0);
  assert.throws(() => svc.stats(learner("a1")), (x) => x.code === "FORBIDDEN");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { MembershipService, proratedDueMinor } from "../service.js";

const admin = { accountId: "admin1", role: "platform_admin", tenantId: null };
const billing = { accountId: "bill1", role: "billing_manager", tenantId: "t1" };
const member = { accountId: "u1", role: "member", tenantId: "t1" };
const inst = { accountId: "inst1", role: "institution_admin", tenantId: "t1" };
const seatUser = { accountId: "s1", role: "seat_member", tenantId: "t1" };
let seq = 0;
const key = () => `key-${++seq}-abcdefgh`;
const okPort = { verify: async (x) => ({ verified: true, ...x }),
  verifyRefund: async (x) => ({ verified: true, ...x }) };

function setup({ ports = true } = {}) {
  let nowMs = Date.UTC(2027, 0, 1);
  const svc = new MembershipService({ now: () => nowMs,
    paymentPort: ports ? okPort : null, refundPort: ports ? okPort : null });
  const mk = (nameBn, nameEn, amountMinor, extra = {}) => {
    const { plan } = svc.createPlan(admin, { nameBn, nameEn,
      prices: [{ currency: "BDT", interval: "month", amountMinor }],
      entitlementKeys: ["course.all", "book.library"], seatLimit: 2,
      graceDays: 7, ...extra });
    svc.updatePlan(admin, plan.id, { status: "published", expectedVersion: 1 });
    return plan;
  };
  const basic = mk("মৌলিক", "Basic", 30000);
  const pro = mk("প্রো", "Pro", 60000,
    { entitlementKeys: ["course.all", "book.library", "tool.premium"], seatLimit: 5 });
  return { svc, basic, pro, advance: (days) => { nowMs += days * 86_400_000; } };
}
async function activeMember(svc, plan, actor = member) {
  const { membership } = svc.join(actor, { planId: plan.id, currency: "BDT",
    interval: "month", idempotencyKey: key() });
  const r = await svc.confirmPayment(actor, { membershipId: membership.id,
    provider: "testpay", reference: `ref-${membership.id}`,
    idempotencyKey: key() });
  return r.membership;
}

test("যোগদান অপেক্ষমাণ থাকে, যাচাইকৃত পেমেন্টেই সক্রিয় হয়", async () => {
  const { svc, basic } = setup();
  const { membership, payment } = svc.join(member, { planId: basic.id,
    currency: "BDT", interval: "month", idempotencyKey: key() });
  assert.equal(membership.status, "pending_payment");
  assert.equal(membership.entitled, false);
  assert.equal(payment.amountMinor, 30000);
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, false);
  const r = await svc.confirmPayment(member, { membershipId: membership.id,
    provider: "testpay", reference: "ref-1", idempotencyKey: key() });
  assert.equal(r.membership.status, "active");
  const ent = svc.checkEntitlement(member, "course.all");
  assert.equal(ent.allowed, true);
  assert.equal(ent.sourcePlan.nameEn, "Basic");
  assert.equal(svc.checkEntitlement(member, "tool.premium").allowed, false);
});

test("পেমেন্ট port বাঁধা না থাকলে pending সৎভাবে pending-ই থাকে, 503 আসে", async () => {
  const { svc, basic } = setup({ ports: false });
  const { membership, payment } = svc.join(member, { planId: basic.id,
    currency: "BDT", interval: "month", idempotencyKey: key() });
  assert.equal(payment.state, "payment_port_unbound");
  await assert.rejects(svc.confirmPayment(member, { membershipId: membership.id,
    provider: "x", reference: "ref-x", idempotencyKey: key() }),
    (e) => e.code === "PAYMENT_PORT_UNBOUND" && e.statusCode === 503
      && e.messageBn.includes("অপেক্ষমাণ"));
  assert.equal(svc.getMembership(member, membership.id).membership.status,
    "pending_payment");
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, false);
});

test("ভুল পরিমাণ বা অযাচাইকৃত পেমেন্টে অধিকার মেলে না", async () => {
  let nowMs = Date.UTC(2027, 0, 1);
  const bad = { verify: async (x) => ({ verified: true, ...x, amountMinor: 1 }) };
  const svc = new MembershipService({ now: () => nowMs, paymentPort: bad });
  const { plan } = svc.createPlan(admin, { nameBn: "ক", nameEn: "A",
    prices: [{ currency: "BDT", interval: "month", amountMinor: 1000 }],
    entitlementKeys: ["x.y"] });
  svc.updatePlan(admin, plan.id, { status: "published", expectedVersion: 1 });
  const { membership } = svc.join(member, { planId: plan.id, currency: "BDT",
    interval: "month", idempotencyKey: key() });
  await assert.rejects(svc.confirmPayment(member, { membershipId: membership.id,
    provider: "p", reference: "ref-bad-1", idempotencyKey: key() }),
    (e) => e.code === "AMOUNT_MISMATCH");
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, false);
});

test("একই idempotency চাবিতে দ্বৈত যোগদান হয় না, ভিন্ন তথ্যে সংঘাত", () => {
  const { svc, basic, pro } = setup();
  const k = key();
  const a = svc.join(member, { planId: basic.id, currency: "BDT",
    interval: "month", idempotencyKey: k });
  const b = svc.join(member, { planId: basic.id, currency: "BDT",
    interval: "month", idempotencyKey: k });
  assert.equal(b.deduplicated, true);
  assert.equal(a.membership.id, b.membership.id);
  assert.throws(() => svc.join(member, { planId: pro.id, currency: "BDT",
    interval: "month", idempotencyKey: k }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  assert.throws(() => svc.join(member, { planId: pro.id, currency: "BDT",
    interval: "month", idempotencyKey: key() }),
    (e) => e.code === "MEMBERSHIP_EXISTS");
});

test("বাতিলে চক্রের শেষ পর্যন্ত অধিকার থাকে, নবায়ন হয় না, ফেরানো যায়", async () => {
  const { svc, basic, advance } = setup();
  const m = await activeMember(svc, basic);
  const c = svc.cancel(member, { membershipId: m.id, idempotencyKey: key() });
  assert.equal(c.membership.status, "cancelled_but_running");
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, true);
  await assert.rejects(svc.renew(member, { membershipId: m.id,
    provider: "testpay", reference: "ref-renew", idempotencyKey: key() }),
    (e) => e.code === "INVALID_STATE");
  const back = svc.resume(member, { membershipId: m.id, idempotencyKey: key() });
  assert.equal(back.membership.status, "active");
  svc.cancel(member, { membershipId: m.id, idempotencyKey: key() });
  advance(32);
  assert.equal(svc.getMembership(member, m.id).membership.status, "ended");
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, false);
  // শেষের পর আবার যোগদান করা যায়
  const again = svc.join(member, { planId: basic.id, currency: "BDT",
    interval: "month", idempotencyKey: key() });
  assert.equal(again.membership.status, "pending_payment");
});

test("pending বাতিল সঙ্গে সঙ্গে শেষ, অধিকার কখনো ছিল না", () => {
  const { svc, basic } = setup();
  const { membership } = svc.join(member, { planId: basic.id, currency: "BDT",
    interval: "month", idempotencyKey: key() });
  const c = svc.cancel(member, { membershipId: membership.id, idempotencyKey: key() });
  assert.equal(c.membership.status, "ended");
  assert.equal(c.membership.entitled, false);
});

test("নবায়ন ব্যর্থ হলে করুণা-অবস্থা, তারপর নবায়নে ধারাবাহিক চক্র", async () => {
  const { svc, basic, advance } = setup();
  const m = await activeMember(svc, basic);
  advance(31); // চক্র শেষ, grace-এর ভিতরে
  assert.equal(svc.getMembership(member, m.id).membership.status, "grace");
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, true);
  const f = svc.recordRenewalFailure(billing, { membershipId: m.id });
  assert.equal(f.membership.status, "grace");
  const r = await svc.renew(member, { membershipId: m.id, provider: "testpay",
    reference: "ref-renew-1", idempotencyKey: key() });
  assert.equal(r.membership.status, "active");
  assert.equal(r.membership.cycles.length, 2);
});

test("করুণা-সময় পেরোলে শেষ; দেরির পেমেন্টে নতুন চক্র, পেছনে অধিকার নয়", async () => {
  const { svc, basic, advance } = setup();
  const m = await activeMember(svc, basic);
  advance(45);
  assert.equal(svc.getMembership(member, m.id).membership.status, "ended");
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, false);
  const r = await svc.renew(member, { membershipId: m.id, provider: "testpay",
    reference: "ref-late", idempotencyKey: key() });
  assert.equal(r.membership.status, "active");
  assert.equal(r.membership.cycles.at(-1).cycleStartAt, r.membership.cycleStartAt);
});

test("একই পেমেন্ট-reference দ্বিতীয়বার ব্যবহার হয় না", async () => {
  const { svc, basic } = setup();
  const m = await activeMember(svc, basic);
  await assert.rejects(svc.renew(member, { membershipId: m.id,
    provider: "testpay", reference: `ref-${m.id}`, idempotencyKey: key() }),
    (e) => e.code === "PAYMENT_REFERENCE_REUSED");
});

test("উন্নীতকরণে আনুপাতিক হিসাব; যাচাইয়ের আগে পুরোনো অধিকার", async () => {
  const { svc, basic, pro, advance } = setup();
  const m = await activeMember(svc, basic);
  advance(15); // জানুয়ারির 31 দিনের চক্রের প্রায় অর্ধেক
  const ch = svc.changePlan(member, { membershipId: m.id, planId: pro.id,
    currency: "BDT", interval: "month", idempotencyKey: key() });
  const due = ch.membership.pendingChange.amountDueMinor;
  assert.ok(due > 0 && due < 30000);
  assert.equal(ch.membership.plan.nameEn, "Basic");
  assert.equal(svc.checkEntitlement(member, "tool.premium").allowed, false);
  const r = await svc.confirmPayment(member, { membershipId: m.id,
    provider: "testpay", reference: "ref-upgrade", idempotencyKey: key() });
  assert.equal(r.membership.plan.nameEn, "Pro");
  assert.equal(svc.checkEntitlement(member, "tool.premium").allowed, true);
});

test("আনুপাতিক সূত্র: ceil, পূর্ণ চক্রে পুরো পার্থক্য", () => {
  assert.equal(proratedDueMinor(100, 200, 0, 1000, 0), 100);
  assert.equal(proratedDueMinor(100, 200, 0, 1000, 500), 50);
  assert.equal(proratedDueMinor(100, 101, 0, 1000, 999), 1);
  assert.equal(proratedDueMinor(200, 100, 0, 1000, 0), 0);
});

test("অবনমন পরের চক্রে কার্যকর, মাঝচক্রে অধিকার কাটে না", async () => {
  const { svc, basic, pro } = setup();
  const m = await activeMember(svc, pro);
  const ch = svc.changePlan(member, { membershipId: m.id, planId: basic.id,
    currency: "BDT", interval: "month", idempotencyKey: key() });
  assert.equal(ch.membership.pendingChange.kind, "scheduled");
  assert.equal(svc.checkEntitlement(member, "tool.premium").allowed, true);
  const r = await svc.renew(member, { membershipId: m.id, provider: "testpay",
    reference: "ref-down-renew", idempotencyKey: key() });
  assert.equal(r.membership.plan.nameEn, "Basic");
  assert.equal(svc.checkEntitlement(member, "tool.premium").allowed, false);
});

test("পূর্ণ ফেরত যাচাই হলেই অধিকার ও আসন প্রত্যাহার; অনুরোধে নয়", async () => {
  const { svc, basic } = setup();
  const m = await activeMember(svc, basic, inst);
  svc.assignSeat(inst, { membershipId: m.id, accountId: "s1", idempotencyKey: key() });
  const req = svc.requestRefund(inst, { membershipId: m.id, amountMinor: 30000,
    reason: "ভুল করে কেনা", idempotencyKey: key() });
  assert.equal(req.membership.refund.status, "pending");
  assert.equal(svc.getMyEntitlements(seatUser).entitlement.entitled, true);
  const done = await svc.confirmRefund(billing, { membershipId: m.id,
    provider: "testpay", reference: "refund-1", idempotencyKey: key() });
  assert.equal(done.membership.status, "refunded");
  assert.equal(svc.getMyEntitlements(inst).entitlement.entitled, false);
  assert.equal(svc.getMyEntitlements(seatUser).entitlement.entitled, false);
});

test("আংশিক ফেরতে সদস্যপদ চলে; পরিশোধের বেশি ফেরত নয়", async () => {
  const { svc, basic } = setup();
  const m = await activeMember(svc, basic);
  assert.throws(() => svc.requestRefund(member, { membershipId: m.id,
    amountMinor: 30001, idempotencyKey: key() }),
    (e) => e.code === "REFUND_EXCEEDS_PAID");
  svc.requestRefund(member, { membershipId: m.id, amountMinor: 10000,
    idempotencyKey: key() });
  const r = await svc.confirmRefund(billing, { membershipId: m.id,
    provider: "testpay", reference: "refund-part", idempotencyKey: key() });
  assert.equal(r.membership.status, "active");
  assert.equal(r.membership.refund.status, "partially_refunded");
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, true);
});

test("ফেরত port না থাকলে ফেরত pending-ই থাকে, 503", async () => {
  const { svc, basic } = setup();
  const m = await activeMember(svc, basic);
  svc.requestRefund(member, { membershipId: m.id, amountMinor: 30000,
    idempotencyKey: key() });
  svc.refundPort = null;
  await assert.rejects(svc.confirmRefund(billing, { membershipId: m.id,
    provider: "testpay", reference: "refund-x", idempotencyKey: key() }),
    (e) => e.code === "REFUND_PORT_UNBOUND" && e.statusCode === 503);
  assert.equal(svc.getMembership(member, m.id).membership.status, "active");
});

test("আসন সীমা, দ্বৈত আসন গণনা নয়, আসনপ্রাপ্তের অধিকার", async () => {
  const { svc, basic } = setup();
  const m = await activeMember(svc, basic, inst);
  svc.assignSeat(inst, { membershipId: m.id, accountId: "s1", idempotencyKey: key() });
  const dup = svc.assignSeat(inst, { membershipId: m.id, accountId: "s1",
    idempotencyKey: key() });
  assert.equal(dup.membership.seatsUsed, 1);
  svc.assignSeat(inst, { membershipId: m.id, accountId: "s2", idempotencyKey: key() });
  assert.throws(() => svc.assignSeat(inst, { membershipId: m.id,
    accountId: "s3", idempotencyKey: key() }),
    (e) => e.code === "SEAT_LIMIT_EXCEEDED");
  const ent = svc.getMyEntitlements(seatUser).entitlement;
  assert.equal(ent.entitled, true);
  assert.equal(ent.via, "seat");
  assert.equal(ent.sourcePlan.nameEn, "Basic");
  svc.revokeSeat(inst, { membershipId: m.id, accountId: "s1" });
  assert.equal(svc.getMyEntitlements(seatUser).entitlement.entitled, false);
});

test("আসন বেশি থাকলে ছোট পরিকল্পনায় অবনমন আটকায়", async () => {
  const { svc, basic, pro } = setup();
  const m = await activeMember(svc, pro, inst);
  for (const s of ["s1", "s2", "s3"])
    svc.assignSeat(inst, { membershipId: m.id, accountId: s, idempotencyKey: key() });
  assert.throws(() => svc.changePlan(inst, { membershipId: m.id, planId: basic.id,
    currency: "BDT", interval: "month", idempotencyKey: key() }),
    (e) => e.code === "DOWNGRADE_SEATS_BLOCK");
});

test("স্থগিত হলে অধিকার বন্ধ, তুললে আগের অবস্থা; চক্র পেরোলে শেষ", async () => {
  const { svc, basic, advance } = setup();
  const m = await activeMember(svc, basic);
  assert.throws(() => svc.suspend(billing, { membershipId: m.id }),
    (e) => e.code === "VALIDATION");
  svc.suspend(billing, { membershipId: m.id, reason: "অপব্যবহারের অভিযোগ" });
  assert.equal(svc.getMyEntitlements(member).entitlement.entitled, false);
  advance(45);
  const r = svc.reinstate(billing, { membershipId: m.id });
  assert.equal(r.membership.status, "ended");
});

test("পরিকল্পনা বদলালেও চলমান সদস্যপদের snapshot বদলায় না", async () => {
  const { svc, basic } = setup();
  const m = await activeMember(svc, basic);
  const plan = svc.listPlans(admin).plans.find((p) => p.id === basic.id);
  svc.updatePlan(admin, basic.id, { expectedVersion: plan.version,
    prices: [{ currency: "BDT", interval: "month", amountMinor: 99000 }],
    entitlementKeys: ["course.all"] });
  const view = svc.getMembership(member, m.id).membership;
  assert.equal(view.plan.price.amountMinor, 30000);
  assert.deepEqual(view.plan.entitlementKeys, ["course.all", "book.library"]);
});

test("খসড়া/নিষ্ক্রিয় পরিকল্পনায় যোগদান হয় না; শূন্য দামও নয়", () => {
  const { svc } = setup();
  const { plan } = svc.createPlan(admin, { nameBn: "খসড়া", nameEn: "Drafty",
    prices: [{ currency: "BDT", interval: "month", amountMinor: 100 }],
    entitlementKeys: ["x.y"] });
  assert.throws(() => svc.join(member, { planId: plan.id, currency: "BDT",
    interval: "month", idempotencyKey: key() }),
    (e) => e.code === "PLAN_NOT_FOUND");
  assert.throws(() => svc.createPlan(admin, { nameBn: "ফ্রি", nameEn: "Free",
    prices: [{ currency: "BDT", interval: "month", amountMinor: 0 }],
    entitlementKeys: ["x.y"] }), (e) => e.code === "VALIDATION");
  assert.equal(svc.listPlans(member).plans.some((p) => p.id === plan.id), false);
});

test("audit-এ বাংলা ও ইংরেজি বার্তা থাকে, পেমেন্ট-reference থাকে না", async () => {
  const { svc, basic } = setup();
  const m = await activeMember(svc, basic);
  const { audit } = svc.listAudit(billing);
  assert.ok(audit.length >= 2);
  for (const a of audit) {
    assert.ok(a.message.bn && a.message.en);
    assert.equal(JSON.stringify(a).includes(`ref-${m.id}`), false);
  }
  assert.throws(() => svc.listAudit(member), (e) => e.code === "FORBIDDEN");
});

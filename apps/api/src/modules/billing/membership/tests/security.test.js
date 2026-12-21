import { test } from "node:test";
import assert from "node:assert/strict";
import { MembershipService } from "../service.js";
import { createMembershipRoutes } from "../routes.js";

const admin = { accountId: "admin1", role: "platform_admin", tenantId: null };
const billing = { accountId: "bill1", role: "billing_manager", tenantId: "t1" };
const member = { accountId: "u1", role: "member", tenantId: "t1" };
const other = { accountId: "u2", role: "member", tenantId: "t1" };
const foreign = { accountId: "u9", role: "member", tenantId: "t2" };
const foreignBilling = { accountId: "bill9", role: "billing_manager", tenantId: "t2" };
const inst = { accountId: "inst1", role: "institution_admin", tenantId: "t1" };
let seq = 0;
const key = () => `sec-key-${++seq}-abcd`;
const okPort = { verify: async (x) => ({ verified: true, ...x }),
  verifyRefund: async (x) => ({ verified: true, ...x }) };

function setup() {
  const svc = new MembershipService({ paymentPort: okPort, refundPort: okPort });
  const { plan } = svc.createPlan(admin, { nameBn: "মৌলিক", nameEn: "Basic",
    prices: [{ currency: "BDT", interval: "month", amountMinor: 30000 }],
    entitlementKeys: ["course.all"], seatLimit: 2 });
  svc.updatePlan(admin, plan.id, { status: "published", expectedVersion: 1 });
  return { svc, plan };
}
async function active(svc, plan, actor = member) {
  const { membership } = svc.join(actor, { planId: plan.id, currency: "BDT",
    interval: "month", idempotencyKey: key() });
  await svc.confirmPayment(actor, { membershipId: membership.id,
    provider: "testpay", reference: `ref-${membership.id}`, idempotencyKey: key() });
  return membership.id;
}

test("অন্য tenant-এর সদস্যপদ পড়া/বাতিল/ফেরত সব NOT_FOUND", async () => {
  const { svc, plan } = setup();
  const id = await active(svc, plan);
  assert.throws(() => svc.getMembership(foreign, id), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.cancel(foreign, { membershipId: id, idempotencyKey: key() }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.requestRefund(foreignBilling,
    { membershipId: id, amountMinor: 1, idempotencyKey: key() }),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.getMyEntitlements(foreign).entitlement.entitled, false);
  // অস্তিত্বহীন রেকর্ডেও একই উত্তর — অস্তিত্ব ফাঁস হয় না
  assert.throws(() => svc.getMembership(member, "no-such-id"),
    (e) => e.code === "NOT_FOUND");
});

test("একই tenant-এর অন্য সদস্য অন্যের সদস্যপদ ছুঁতে পারে না", async () => {
  const { svc, plan } = setup();
  const id = await active(svc, plan);
  assert.throws(() => svc.getMembership(other, id), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.cancel(other, { membershipId: id, idempotencyKey: key() }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.changePlan(other, { membershipId: id, planId: plan.id,
    currency: "BDT", interval: "month", idempotencyKey: key() }),
    (e) => e.code === "NOT_FOUND");
});

test("body দিয়ে tenant/role/amount/status/entitlement ঢোকানো যায় না", () => {
  const { svc, plan } = setup();
  for (const extra of [{ tenantId: "t2" }, { role: "platform_admin" },
      { amountMinor: 1 }, { status: "active" }, { entitlementKeys: ["all"] },
      { paidMinor: 30000 }])
    assert.throws(() => svc.join(member, { planId: plan.id, currency: "BDT",
      interval: "month", idempotencyKey: key(), ...extra }),
      (e) => e.code === "FORBIDDEN_FIELD");
});

test("ভূমিকার সীমা: সদস্য পরিকল্পনা/ফেরত-নিশ্চিত/স্থগিত পারে না", async () => {
  const { svc, plan } = setup();
  const id = await active(svc, plan);
  assert.throws(() => svc.createPlan(member, { nameBn: "x", nameEn: "X",
    prices: [{ currency: "BDT", interval: "month", amountMinor: 1 }],
    entitlementKeys: ["a.b"] }), (e) => e.code === "FORBIDDEN");
  svc.requestRefund(member, { membershipId: id, amountMinor: 30000,
    idempotencyKey: key() });
  await assert.rejects(svc.confirmRefund(member, { membershipId: id,
    provider: "testpay", reference: "refund-self", idempotencyKey: key() }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.suspend(member, { membershipId: id, reason: "x" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.assignSeat(member, { membershipId: id,
    accountId: "s1", idempotencyKey: key() }), (e) => e.code === "FORBIDDEN");
  assert.equal(svc.getMembership(member, id).membership.status, "active");
});

test("আসনপ্রাপ্ত সদস্য বাতিল/আসন বণ্টন পারে না, শুধু অধিকার পড়ে", async () => {
  const { svc, plan } = setup();
  const id = await active(svc, plan, inst);
  svc.assignSeat(inst, { membershipId: id, accountId: "s1", idempotencyKey: key() });
  const seat = { accountId: "s1", role: "seat_member", tenantId: "t1" };
  assert.equal(svc.getMyEntitlements(seat).entitlement.entitled, true);
  assert.throws(() => svc.cancel(seat, { membershipId: id, idempotencyKey: key() }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.join(seat, { planId: plan.id, currency: "BDT",
    interval: "month", idempotencyKey: key() }), (e) => e.code === "FORBIDDEN");
});

test("platform_admin বৈশ্বিক পড়া audit হয়", async () => {
  const { svc, plan } = setup();
  const id = await active(svc, plan);
  svc.getMembership(admin, id);
  const { audit } = svc.listAudit(admin);
  assert.ok(audit.some((a) => a.action === "membership.read_by_platform_admin"
    && a.message.bn && a.message.en));
});

test("route-এ body-র actor/tenant উপেক্ষা নয়, প্রত্যাখ্যাত", async () => {
  const { svc, plan } = setup();
  const handle = createMembershipRoutes(svc);
  const r = await handle({ method: "POST", path: "/api/memberships/join",
    actor: member, body: { planId: plan.id, currency: "BDT", interval: "month",
      idempotencyKey: key(), tenantId: "t2", amountMinor: 1 } });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(r.body.error.message.bn && r.body.error.message.en);
});

test("ত্রুটি-বার্তায় ভেতরের বিবরণ বা reference ফাঁস হয় না", async () => {
  const { svc, plan } = setup();
  const id = await active(svc, plan);
  try {
    svc.getMembership(foreign, id);
    assert.fail("should throw");
  } catch (e) {
    assert.equal(e.message.includes(id), false);
    assert.ok(e.messageBn && e.messageEn);
  }
});

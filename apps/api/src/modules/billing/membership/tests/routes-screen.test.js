import { test } from "node:test";
import assert from "node:assert/strict";
import { MembershipService } from "../service.js";
import { createMembershipRoutes } from "../routes.js";
import { membershipPlanListScreen, myMembershipScreen,
  entitlementsScreen, seatListScreen } from "../screen.js";

const admin = { accountId: "admin1", role: "platform_admin", tenantId: null };
const member = { accountId: "u1", role: "member", tenantId: "t1" };
let seq = 0;
const key = () => `route-key-${++seq}-abcd`;

function setup() {
  const svc = new MembershipService({
    paymentPort: { verify: async (x) => ({ verified: true, ...x }) } });
  return { svc, handle: createMembershipRoutes(svc) };
}
async function publishedPlan(handle) {
  const created = await handle({ method: "POST", path: "/api/admin/memberships/plans",
    actor: admin, body: { nameBn: "মৌলিক", nameEn: "Basic",
      prices: [{ currency: "BDT", interval: "month", amountMinor: 30000 }],
      entitlementKeys: ["course.all"], seatLimit: 2 } });
  assert.equal(created.status, 201);
  const id = created.body.plan.id;
  const pub = await handle({ method: "PATCH",
    path: `/api/admin/memberships/plans/${id}`, actor: admin,
    body: { status: "published", expectedVersion: 1 } });
  assert.equal(pub.status, 200);
  return id;
}

test("route প্রবাহ: পরিকল্পনা, যোগদান pending, যাচাইয়ে সক্রিয়, অধিকার", async () => {
  const { handle } = setup();
  const planId = await publishedPlan(handle);
  const list = await handle({ method: "GET", path: "/api/memberships/plans",
    actor: member });
  assert.equal(list.body.plans.length, 1);
  const join = await handle({ method: "POST", path: "/api/memberships/join",
    actor: member, body: { planId, currency: "BDT", interval: "month",
      idempotencyKey: key() } });
  assert.equal(join.status, 202);
  assert.equal(join.body.membership.status, "pending_payment");
  const ent0 = await handle({ method: "GET",
    path: "/api/memberships/me/entitlements", actor: member });
  assert.equal(ent0.body.entitlement.entitled, false);
  const confirm = await handle({ method: "POST",
    path: "/api/memberships/confirm-payment", actor: member,
    body: { membershipId: join.body.membership.id, provider: "testpay",
      reference: "ref-route-1", idempotencyKey: key() } });
  assert.equal(confirm.body.membership.status, "active");
  const ent = await handle({ method: "GET",
    path: "/api/memberships/me/entitlements", actor: member });
  assert.equal(ent.body.entitlement.entitled, true);
  assert.equal(ent.body.entitlement.sourcePlan.nameBn, "মৌলিক");
  const cancel = await handle({ method: "POST", path: "/api/memberships/cancel",
    actor: member, body: { membershipId: join.body.membership.id,
      idempotencyKey: key() } });
  assert.equal(cancel.body.membership.status, "cancelled_but_running");
});

test("route: অজানা পথ 404, ভুল পদ্ধতি 405, লগইন ছাড়া 401", async () => {
  const { handle } = setup();
  assert.equal((await handle({ method: "GET", path: "/nope", actor: member })).status, 404);
  assert.equal((await handle({ method: "DELETE", path: "/api/memberships/plans",
    actor: member })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/memberships/plans" })).status, 401);
});

test("পর্দা: pending কখনো সক্রিয় দেখায় না, বাতিলের পথ স্পষ্ট", async () => {
  const { svc, handle } = setup();
  const planId = await publishedPlan(handle);
  const { membership } = svc.join(member, { planId, currency: "BDT",
    interval: "month", idempotencyKey: key() });
  const bn = myMembershipScreen(membership, "bn");
  assert.equal(bn.entitled, false);
  assert.ok(bn.statusLabel.includes("সক্রিয় নয়"));
  assert.equal(bn.canCancel, true);
  assert.deepEqual(bn.entitlementKeys, []);
  const en = myMembershipScreen(membership, "en");
  assert.ok(en.statusLabel.includes("not active"));
  assert.equal(en.minTouchTargetPx, 44);
});

test("পর্দা: খালি অবস্থা সৎভাবে খালি, দুই ভাষায়", () => {
  assert.equal(membershipPlanListScreen([], "bn").state, "empty");
  assert.ok(membershipPlanListScreen([], "en").emptyMessage.en.includes("No membership"));
  assert.equal(myMembershipScreen(null, "bn").state, "empty");
  assert.equal(entitlementsScreen(null, "bn").entitled, false);
  assert.equal(seatListScreen(null, "en").state, "empty");
});

test("পর্দা: পরিকল্পনা তালিকায় দাম ও আসন server-এর সংখ্যাই", async () => {
  const { svc, handle } = setup();
  await publishedPlan(handle);
  const screen = membershipPlanListScreen(svc.listPlans(member).plans, "bn");
  assert.equal(screen.items[0].prices[0].amountMinor, 30000);
  assert.equal(screen.items[0].seatLimit, 2);
  assert.equal(screen.layout, "rows");
});

/**
 * Steps 101-105 billing-plan wiring: session actor (role/tenantType
 * from coordinator resolvers only) is truth, member cannot manage
 * or change plans (403), pending_payment is never active, no
 * payment adapter => honest 503 with no state change, no usage
 * port => limit-reducing change fails closed. Real
 * BillingPlanService behind the handlers (no fake success).
 * Mounting in money-wiring/wiring, the RBAC catalog code, a real
 * payment adapter/usage counts and live PostgreSQL are the
 * coordinator's steps and are NOT claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBillingPlanWiring, sanitizeBillingPlanBody,
  billingPlanWiringHttpError, BILLING_PLAN_ROUTE_PERMISSIONS,
} from "../wiring-steps-0101-0105.js";

const planInput = (over = {}) => ({
  nameBn: "প্রো", nameEn: "Pro", tenantTypes: ["school", "coaching"],
  prices: [{ currency: "BDT", interval: "month", amountMinor: 49900 }],
  limits: { seats: 100, storageBytes: 10_000_000, apiCallsPerMonth: 50_000 },
  entitlements: [{ key: "reports.export", roles: ["tenant_owner"] },
                 { key: "dashboard.view", roles: ["tenant_owner", "member"] }],
  ...over,
});
const smallInput = () => planInput({
  nameBn: "ছোট", nameEn: "Small",
  prices: [{ currency: "BDT", interval: "month", amountMinor: 9900 }],
  limits: { seats: 5, storageBytes: 1_000_000, apiCallsPerMonth: 5_000 },
});

function setup(deps = {}) {
  let seq = 0;
  const wiring = createBillingPlanWiring({
    idGen: () => `id-${++seq}`,
    // Host truth, as the coordinator must supply it: admin by
    // account, membership re-read, tenant type from the record.
    isPlatformAdmin: (ctx) => ctx.accountId === "admin-1",
    membershipRole: (_tenantId, accountId) =>
      accountId === "owner-1" ? "owner"
        : accountId === "member-1" ? "member" : null,
    tenantType: (tenantId) => (tenantId === "tenant-1" ? "school" : null),
    ...deps,
  });
  const route = (method, path) => {
    const found = wiring.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  const call = (method, path, ctx) => route(method, path).handler(
    { params: {}, query: {}, body: {}, ...ctx });
  const admin = { accountId: "admin-1", tenantId: null };
  const owner = { accountId: "owner-1", tenantId: "tenant-1" };
  const member = { accountId: "member-1", tenantId: "tenant-1" };
  const publish = async (input = planInput()) => {
    const created = await call("POST", PLANS_ADMIN, { ...admin, body: input });
    const plan = created.body.plan;
    const published = await call("PATCH", PLAN_ADMIN, { ...admin,
      params: { id: plan.id },
      body: { expectedVersion: plan.version, status: "published" } });
    return published.body.plan;
  };
  return { wiring, route, call, admin, owner, member, publish };
}
const PLANS = "/api/v1/billing/plans";
const SUBSCRIPTION = "/api/v1/billing/subscription";
const PLANS_ADMIN = "/api/v1/admin/billing/plans";
const PLAN_ADMIN = "/api/v1/admin/billing/plans/:id";
const CHANGE = "/api/v1/billing/subscription/change";
const changeBody = (planId, over = {}) => ({ planId, currency: "BDT",
  interval: "month", idempotencyKey: "key-00001", ...over });

test("route table: 5 unique routes, exact gates, boot guards", () => {
  const { wiring } = setup();
  assert.equal(wiring.routes.length, 5);
  assert.deepEqual(
    wiring.routes.map((r) => [r.method, r.path, r.permission]),
    [
      ["GET", PLANS, "authenticated"],
      ["GET", SUBSCRIPTION, "tenant.billing.read"],
      ["POST", PLANS_ADMIN, "platform.billing.plan.manage"],
      ["PATCH", PLAN_ADMIN, "platform.billing.plan.manage"],
      ["POST", CHANGE, "tenant.billing.write"],
    ]);
  assert.deepEqual({ ...BILLING_PLAN_ROUTE_PERMISSIONS }, {
    [`GET ${PLANS}`]: "authenticated",
    [`GET ${SUBSCRIPTION}`]: "tenant.billing.read",
    [`POST ${PLANS_ADMIN}`]: "platform.billing.plan.manage",
    [`PATCH ${PLAN_ADMIN}`]: "platform.billing.plan.manage",
    [`POST ${CHANGE}`]: "tenant.billing.write",
  });
  assert.ok(wiring.routes.every((r) => typeof r.handler === "function"));
  // No delete route exists at all: deactivation only, by design.
  assert.ok(!wiring.routes.some((r) => r.method === "DELETE"));
  // Defaults are the honest ones: no payment, no usage port.
  assert.equal(wiring.paymentAvailable, false);
  assert.equal(wiring.usageConfigured, false);
  assert.equal(setup({ paymentAvailable: true }).wiring.paymentAvailable, true);
  // A truthy non-true paymentAvailable never enables payment.
  assert.equal(setup({ paymentAvailable: "yes" }).wiring.paymentAvailable, false);
  // Half-configured host fails at boot, never silently degrades.
  assert.throws(() => createBillingPlanWiring({ service: {} }), TypeError);
  assert.throws(() => createBillingPlanWiring({ usagePort: {} }), TypeError);
  assert.throws(
    () => createBillingPlanWiring({ membershipRole: "owner" }), TypeError);
});

test("admin draft -> publish; member/owner 403; draft hidden", async () => {
  const { call, admin, owner, member } = setup();
  const created = await call("POST", PLANS_ADMIN,
    { ...admin, body: planInput() });
  assert.equal(created.status, 201);
  assert.equal(created.body.plan.status, "draft");
  const planId = created.body.plan.id;
  // Draft is invisible to the tenant, visible to the admin.
  assert.equal((await call("GET", PLANS, member)).body.plans.length, 0);
  assert.equal((await call("GET", PLANS, admin)).body.plans.length, 1);
  // Member and owner cannot create or publish — even claiming
  // platform_admin in the body (actor is session + resolvers only).
  for (const ctx of [member, owner]) {
    await assert.rejects(
      call("POST", PLANS_ADMIN, { ...ctx,
        body: { ...planInput({ nameBn: "অন্য", nameEn: "Other" }),
          role: "platform_admin" } }),
      (err) => err.status === 403 && err.code === "FORBIDDEN");
    await assert.rejects(
      call("PATCH", PLAN_ADMIN, { ...ctx, params: { id: planId },
        body: { expectedVersion: 1, status: "published",
          role: "platform_admin" } }),
      (err) => err.status === 403 && err.code === "FORBIDDEN");
  }
  const published = await call("PATCH", PLAN_ADMIN, { ...admin,
    params: { id: planId },
    body: { expectedVersion: 1, status: "published" } });
  assert.equal(published.status, 200);
  assert.equal(published.body.plan.status, "published");
  // Now the member sees exactly the published, applicable plan.
  const listed = await call("GET", PLANS, member);
  assert.equal(listed.body.plans.length, 1);
  assert.equal(listed.body.plans[0].id, planId);
  // No session: 401 before anything else.
  await assert.rejects(call("GET", PLANS, {}),
    (err) => err.status === 401 && err.code === "UNAUTHENTICATED");
  // Non-member of the bound tenant: 403, module untouched.
  await assert.rejects(
    call("GET", PLANS, { accountId: "outsider", tenantId: "tenant-1" }),
    (err) => err.status === 403 && err.code === "PERMISSION_DENIED");
});

test("no payment adapter: owner change is honest 503, no state", async () => {
  const { wiring, call, owner, member, publish } = setup();
  const plan = await publish();
  assert.equal(wiring.paymentAvailable, false);
  await assert.rejects(
    call("POST", CHANGE, { ...owner, body: changeBody(plan.id) }),
    (err) => err.status === 503 && err.code === "PAYMENT_UNAVAILABLE" &&
      /পেমেন্ট/.test(err.messageBn));
  // Nothing moved: no subscription, no pending request.
  const sub = await call("GET", SUBSCRIPTION, owner);
  assert.equal(sub.body.subscription, null);
  assert.equal(sub.body.pendingChange, null);
  // Member cannot even ask (403 before the payment question).
  await assert.rejects(
    call("POST", CHANGE, { ...member,
      body: changeBody(plan.id, { idempotencyKey: "key-00002" }) }),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
});

test("payment on: pending is never active until verified proof", async () => {
  const { wiring, call, owner, member, publish } = setup(
    { paymentAvailable: true });
  const plan = await publish();
  // Body amount/tenant/limits spoofs are ignored: server snapshot.
  const asked = await call("POST", CHANGE, { ...owner,
    body: changeBody(plan.id, { tenantId: "tenant-2", amountMinor: 1,
      limits: { seats: 999999 }, usage: { seats: 0 } }) });
  assert.equal(asked.status, 202);
  assert.equal(asked.body.changeRequest.status, "pending_payment");
  assert.equal(asked.body.changeRequest.price.amountMinor, 49900);
  assert.equal(asked.body.changeRequest.limits.seats, 100);
  assert.equal(asked.body.changeRequest.tenantId, "tenant-1");
  // Pending is not entitlement: subscription still null everywhere.
  const sub = await call("GET", SUBSCRIPTION, member);
  assert.equal(sub.body.subscription, null);
  assert.equal(sub.body.pendingChange.status, "pending_payment");
  assert.equal(wiring.checkEntitlement(
    { tenantId: "tenant-1", role: "member",
      featureKey: "dashboard.view" }).allowed, false);
  // Idempotent replay returns the same request; different payload 409.
  const replay = await call("POST", CHANGE,
    { ...owner, body: changeBody(plan.id) });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
  assert.equal(replay.body.changeRequest.requestId,
    asked.body.changeRequest.requestId);
  await assert.rejects(
    call("POST", CHANGE, { ...owner,
      body: changeBody(plan.id, { interval: "year" }) }),
    (err) => err.status === 409 && err.code === "IDEMPOTENCY_CONFLICT");
  // Unverified or short proof never activates.
  const requestId = asked.body.changeRequest.requestId;
  assert.throws(() => wiring.confirmPaidChange({ requestId,
    proof: { provider: "gw", reference: "r1", amountMinor: 49900,
      currency: "BDT", signatureVerified: false } }),
    (err) => err.status === 422 && err.code === "PAYMENT_PROOF_INVALID");
  assert.throws(() => wiring.confirmPaidChange({ requestId,
    proof: { provider: "gw", reference: "r1", amountMinor: 1,
      currency: "BDT", signatureVerified: true } }),
    (err) => err.status === 422 && err.code === "PAYMENT_AMOUNT_MISMATCH");
  assert.equal((await call("GET", SUBSCRIPTION, owner))
    .body.subscription, null);
  // Host-verified proof at the snapshot amount activates, once.
  const done = wiring.confirmPaidChange({ requestId,
    proof: { provider: "gw", reference: "r1", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  assert.equal(done.subscription.status, "active");
  assert.equal(done.subscription.limits.seats, 100);
  const after = await call("GET", SUBSCRIPTION, member);
  assert.equal(after.body.subscription.status, "active");
  assert.equal(after.body.pendingChange, null);
  assert.equal(wiring.checkEntitlement(
    { tenantId: "tenant-1", role: "member",
      featureKey: "dashboard.view" }).allowed, true);
  assert.equal(wiring.checkEntitlement(
    { tenantId: "tenant-1", role: "member",
      featureKey: "reports.export" }).allowed, false);
});

test("usage port absent: downgrade fails closed; present: checked", async () => {
  // No usage port: first subscription works (nothing to reduce),
  // the limit-reducing downgrade is blocked 503, state unchanged.
  const noUsage = setup({ paymentAvailable: true });
  const big = await noUsage.publish();
  const small = await noUsage.publish(smallInput());
  const first = await noUsage.call("POST", CHANGE,
    { ...noUsage.owner, body: changeBody(big.id) });
  noUsage.wiring.confirmPaidChange({
    requestId: first.body.changeRequest.requestId,
    proof: { provider: "gw", reference: "r1", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  await assert.rejects(
    noUsage.call("POST", CHANGE, { ...noUsage.owner,
      body: changeBody(small.id, { idempotencyKey: "key-00003" }) }),
    (err) => err.status === 503 && err.code === "USAGE_UNVERIFIED");
  const kept = await noUsage.call("GET", SUBSCRIPTION, noUsage.owner);
  assert.equal(kept.body.subscription.planId, big.id);
  assert.equal(kept.body.pendingChange, null);

  // Usage port present but usage above the small plan: 422 naming
  // the exceeded limits; usage within limits: pending as usual.
  let usage = { seats: 50, storageBytes: 100, apiCallsPerMonth: 10 };
  const withUsage = setup({ paymentAvailable: true,
    usagePort: { getUsage: () => usage } });
  assert.equal(withUsage.wiring.usageConfigured, true);
  const big2 = await withUsage.publish();
  const small2 = await withUsage.publish(smallInput());
  const first2 = await withUsage.call("POST", CHANGE,
    { ...withUsage.owner, body: changeBody(big2.id) });
  withUsage.wiring.confirmPaidChange({
    requestId: first2.body.changeRequest.requestId,
    proof: { provider: "gw", reference: "r1", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  await assert.rejects(
    withUsage.call("POST", CHANGE, { ...withUsage.owner,
      body: changeBody(small2.id, { idempotencyKey: "key-00003" }) }),
    (err) => err.status === 422 && err.code === "USAGE_EXCEEDS_PLAN" &&
      err.details.exceeded.includes("seats"));
  usage = { seats: 3, storageBytes: 100, apiCallsPerMonth: 10 };
  const downgrade = await withUsage.call("POST", CHANGE,
    { ...withUsage.owner,
      body: changeBody(small2.id, { idempotencyKey: "key-00004" }) });
  assert.equal(downgrade.status, 202);
  assert.equal(downgrade.body.changeRequest.status, "pending_payment");
  // Still on the big plan until a verified proof lands.
  assert.equal((await withUsage.call("GET", SUBSCRIPTION, withUsage.owner))
    .body.subscription.planId, big2.id);
});

test("tenantType truth: inapplicable plan hidden and unjoinable", async () => {
  const { call, owner, member, publish } = setup(
    { paymentAvailable: true });
  await publish(planInput({ nameBn: "কোচিং", nameEn: "CoachingOnly",
    tenantTypes: ["coaching"] }));
  // tenant-1 is a school (resolver truth): not listed, change 422 —
  // a body tenantType claim changes nothing.
  assert.equal((await call("GET", PLANS, member)).body.plans.length, 0);
  const listed = await call("GET", PLANS,
    { accountId: "admin-1", tenantId: null });
  await assert.rejects(
    call("POST", CHANGE, { ...owner,
      body: changeBody(listed.body.plans[0].id, { tenantType: "coaching" }) }),
    (err) => err.status === 422 && err.code === "PLAN_NOT_APPLICABLE");
});

test("helpers: sanitize + error translation units", () => {
  assert.deepEqual(
    sanitizeBillingPlanBody({ plan: { id: "p1", auditLog: [1],
      nested: [{ idempotencyKey: "k", keep: 1 }] } }),
    { plan: { id: "p1", nested: [{ keep: 1 }] } });
  const err = new Error("usage exceeds");
  err.code = "USAGE_EXCEEDS_PLAN";
  err.statusCode = 422;
  err.details = { exceeded: ["seats"], secret: "must-not-leak" };
  const http = billingPlanWiringHttpError(err);
  assert.equal(http.status, 422);
  assert.deepEqual(http.details, { exceeded: ["seats"] });
  // Unknown errors pass through untouched (app layer collapses to 500).
  const boom = new Error("boom");
  assert.equal(billingPlanWiringHttpError(boom), boom);
});

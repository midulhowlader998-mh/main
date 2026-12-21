// Steps 101-105 billing plan: core flow, screens/API, edge cases, security.
import test from "node:test";
import assert from "node:assert/strict";
import { BillingPlanService } from "../service.js";
import { createBillingPlanRoutes } from "../routes.js";
import { planListScreen, planCompareScreen, adminPlanEditScreen,
  subscriptionCardScreen } from "../screen.js";

const admin = { accountId: "admin-1", role: "platform_admin", tenantId: null };
const admin2 = { accountId: "admin-2", role: "platform_admin", tenantId: null };
const owner = { accountId: "owner-1", role: "tenant_owner",
  tenantId: "tenant-1", tenantType: "school" };
const owner2 = { accountId: "owner-2", role: "tenant_owner",
  tenantId: "tenant-2", tenantType: "school" };
const member = { accountId: "member-1", role: "member",
  tenantId: "tenant-1", tenantType: "school" };

const planInput = (over = {}) => ({
  nameBn: "প্রো", nameEn: "Pro", tenantTypes: ["school", "coaching"],
  prices: [{ currency: "BDT", interval: "month", amountMinor: 49900 },
           { currency: "BDT", interval: "year", amountMinor: 499000 }],
  limits: { seats: 100, storageBytes: 10_000_000, apiCallsPerMonth: 50_000 },
  entitlements: [{ key: "reports.export", roles: ["tenant_owner"] },
                 { key: "dashboard.view", roles: ["tenant_owner", "member"] }],
  ...over,
});
function setup(opts = {}) {
  let n = 0;
  const svc = new BillingPlanService({ paymentAvailable: true,
    idGen: () => `id-${++n}`,
    usagePort: { getUsage: () => ({ seats: 10, storageBytes: 100, apiCallsPerMonth: 10 }) },
    ...opts });
  const { plan } = svc.createPlan(admin, planInput());
  svc.updatePlan(admin, plan.id, { expectedVersion: 1, status: "published" });
  return { svc, planId: plan.id };
}
const throwsCode = (fn, code, status) => assert.throws(fn,
  (e) => e.code === code && (status === undefined || e.statusCode === status));

// --- 102 core flow ---
test("admin drafts, publishes; owner requests; verified proof activates snapshot", () => {
  const { svc, planId } = setup();
  const { changeRequest } = svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00001" });
  assert.equal(changeRequest.status, "pending_payment");
  assert.equal(changeRequest.price.amountMinor, 49900);
  assert.equal(svc.getSubscription(owner).subscription, null); // not yet entitled
  const { subscription } = svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r1", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  assert.equal(subscription.status, "active");
  assert.equal(subscription.limits.seats, 100);
  assert.equal(svc.getSubscription(member).subscription.planId, planId);
});

test("draft plan invisible to tenants and cannot be joined", () => {
  const svc = new BillingPlanService({ paymentAvailable: true });
  const { plan } = svc.createPlan(admin, planInput());
  assert.equal(svc.listPlans(owner).plans.length, 0);
  assert.equal(svc.listPlans(admin).plans.length, 1);
  throwsCode(() => svc.requestChange(owner,
    { planId: plan.id, currency: "BDT", interval: "month", idempotencyKey: "key-00002" }),
    "PLAN_NOT_FOUND", 404);
});

test("later plan edit bumps revision and never rewrites tenant snapshot", () => {
  const { svc, planId } = setup();
  const { changeRequest } = svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00003" });
  svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r2", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  const v = svc.listPlans(admin).plans[0].version;
  svc.updatePlan(admin, planId, { expectedVersion: v,
    prices: [{ currency: "BDT", interval: "month", amountMinor: 99900 }],
    limits: { seats: 5, storageBytes: null, apiCallsPerMonth: null } });
  const sub = svc.getSubscription(owner).subscription;
  assert.equal(sub.price.amountMinor, 49900);
  assert.equal(sub.limits.seats, 100);
  assert.equal(svc.listPlans(admin).plans[0].revision, 2);
});

test("audit records old and new limits+price on change", () => {
  const { svc, planId } = setup();
  svc.requestChange(owner, { planId, currency: "BDT", interval: "year",
    idempotencyKey: "key-00004" });
  const entry = svc.auditLog.find((a) => a.action === "subscription.change_requested");
  assert.equal(entry.after.price.amountMinor, 499000);
  assert.equal(entry.after.limits.seats, 100);
});

// --- 104 edge cases ---
test("duplicate name (either language, folded) is 409", () => {
  const { svc } = setup();
  throwsCode(() => svc.createPlan(admin, planInput({ nameBn: "অন্য", nameEn: " pro " })),
    "PLAN_NAME_TAKEN", 409);
  throwsCode(() => svc.createPlan(admin, planInput({ nameBn: "প্রো", nameEn: "Other" })),
    "PLAN_NAME_TAKEN", 409);
});

test("zero/negative/fractional price and bad limits rejected", () => {
  const svc = new BillingPlanService({});
  for (const amountMinor of [0, -5, 10.5, "100"])
    throwsCode(() => svc.createPlan(admin, planInput({
      prices: [{ currency: "BDT", interval: "month", amountMinor }] })),
      "PLAN_PRICE_INVALID", 422);
  throwsCode(() => svc.createPlan(admin, planInput({ limits: { seats: -1 } })),
    "PLAN_INPUT_INVALID", 422);
  throwsCode(() => svc.createPlan(admin, planInput({ limits: { seats: 1.5 } })),
    "PLAN_INPUT_INVALID", 422);
});

test("two admins editing: stale expectedVersion conflicts, first write stands", () => {
  const { svc, planId } = setup();
  const v = svc.listPlans(admin).plans[0].version;
  svc.updatePlan(admin, planId, { expectedVersion: v, nameEn: "Pro Plus" });
  throwsCode(() => svc.updatePlan(admin2, planId,
    { expectedVersion: v, nameEn: "Hijack" }), "PLAN_VERSION_CONFLICT", 409);
  assert.equal(svc.listPlans(admin).plans[0].nameEn, "Pro Plus");
});

test("inactive plan refuses new tenant; existing subscription untouched", () => {
  const { svc, planId } = setup();
  const { changeRequest } = svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00005" });
  svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r3", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  const v = svc.listPlans(admin).plans[0].version;
  svc.updatePlan(admin, planId, { expectedVersion: v, status: "inactive" });
  throwsCode(() => svc.requestChange(owner2,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00006" }),
    "PLAN_INACTIVE", 409);
  assert.equal(svc.getSubscription(owner).subscription.status, "active");
  assert.equal(svc.listPlans(owner2).plans.length, 0);
});

test("downgrade below current usage blocked with exceeded list", () => {
  const { svc, planId } = setup();
  const { plan: small } = svc.createPlan(admin, planInput({
    nameBn: "ছোট", nameEn: "Small",
    prices: [{ currency: "BDT", interval: "month", amountMinor: 9900 }],
    limits: { seats: 5, storageBytes: 10_000_000, apiCallsPerMonth: 50_000 } }));
  svc.updatePlan(admin, small.id, { expectedVersion: 1, status: "published" });
  const { changeRequest } = svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00007" });
  svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r4", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  svc.usagePort = { getUsage: () => ({ seats: 80, storageBytes: 1, apiCallsPerMonth: 1 }) };
  assert.throws(() => svc.requestChange(owner,
    { planId: small.id, currency: "BDT", interval: "month", idempotencyKey: "key-00008" }),
    (e) => e.code === "USAGE_EXCEEDS_PLAN" && e.details.exceeded.includes("seats"));
});

test("unknown usage fails closed on limit-reducing change", () => {
  const { svc, planId } = setup({ usagePort: null });
  const { changeRequest } = svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00009" });
  svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r5", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  const { plan: small } = svc.createPlan(admin, planInput({
    nameBn: "ছোট", nameEn: "Small",
    prices: [{ currency: "BDT", interval: "month", amountMinor: 9900 }],
    limits: { seats: 5, storageBytes: null, apiCallsPerMonth: null } }));
  svc.updatePlan(admin, small.id, { expectedVersion: 1, status: "published" });
  throwsCode(() => svc.requestChange(owner,
    { planId: small.id, currency: "BDT", interval: "month", idempotencyKey: "key-00010" }),
    "USAGE_UNVERIFIED", 503);
});

test("idempotent replay returns same request; different payload conflicts", () => {
  const { svc, planId } = setup();
  const a = svc.requestChange(owner, { planId, currency: "BDT",
    interval: "month", idempotencyKey: "key-00011" });
  const b = svc.requestChange(owner, { planId, currency: "BDT",
    interval: "month", idempotencyKey: "key-00011" });
  assert.equal(b.deduplicated, true);
  assert.equal(a.changeRequest.requestId, b.changeRequest.requestId);
  throwsCode(() => svc.requestChange(owner, { planId, currency: "BDT",
    interval: "year", idempotencyKey: "key-00011" }), "IDEMPOTENCY_CONFLICT", 409);
});

test("payment unavailable: honest 503, no state change", () => {
  const { svc, planId } = setup({ paymentAvailable: false });
  throwsCode(() => svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00012" }),
    "PAYMENT_UNAVAILABLE", 503);
  assert.equal(svc.getSubscription(owner).pendingChange, null);
});

test("not-applicable tenant type and unoffered currency rejected", () => {
  const { svc, planId } = setup();
  throwsCode(() => svc.requestChange({ ...owner, tenantType: "university" },
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00013" }),
    "PLAN_NOT_APPLICABLE", 422);
  throwsCode(() => svc.requestChange(owner,
    { planId, currency: "USD", interval: "month", idempotencyKey: "key-00014" }),
    "PLAN_PRICE_NOT_OFFERED", 422);
});

// --- 105 security ---
test("member cannot change plan or manage plans; owner cannot publish", () => {
  const { svc, planId } = setup();
  throwsCode(() => svc.requestChange(member,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00015" }),
    "FORBIDDEN", 403);
  throwsCode(() => svc.createPlan(member, planInput({ nameEn: "X", nameBn: "এক্স" })),
    "FORBIDDEN", 403);
  throwsCode(() => svc.updatePlan(owner, planId,
    { expectedVersion: 2, status: "inactive" }), "FORBIDDEN", 403);
  throwsCode(() => svc.requestChange(admin,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00016" }),
    "FORBIDDEN", 403);
});

test("tampered amount/limits/usage/tenant in body are ignored (routes)", async () => {
  const { svc, planId } = setup();
  const handle = createBillingPlanRoutes(svc);
  const r = await handle({ method: "POST", path: "/api/billing/subscription/change",
    actor: owner, body: { planId, currency: "BDT", interval: "month",
      idempotencyKey: "key-00017", amountMinor: 1, tenantId: "tenant-2",
      limits: { seats: 999999 }, usage: { seats: 0 }, role: "platform_admin" } });
  assert.equal(r.status, 202);
  assert.equal(r.body.changeRequest.price.amountMinor, 49900);
  assert.equal(r.body.changeRequest.limits.seats, 100);
  assert.equal(r.body.changeRequest.tenantId, "tenant-1");
  assert.equal(svc.getSubscription(owner2).pendingChange, null);
});

test("cross-tenant subscription read sees only own (empty) state", () => {
  const { svc, planId } = setup();
  const { changeRequest } = svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00018" });
  svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r6", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  assert.equal(svc.getSubscription(owner2).subscription, null);
});

test("unverified or mismatched payment proof never activates", () => {
  const { svc, planId } = setup();
  const { changeRequest } = svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00019" });
  throwsCode(() => svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r7", amountMinor: 49900,
      currency: "BDT", signatureVerified: false } }), "PAYMENT_PROOF_INVALID", 422);
  throwsCode(() => svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r7", amountMinor: 100,
      currency: "BDT", signatureVerified: true } }), "PAYMENT_AMOUNT_MISMATCH", 422);
  assert.equal(svc.getSubscription(owner).subscription, null);
});

test("payment reference replay dedupes; reuse for another change refused", () => {
  const { svc, planId } = setup();
  const a = svc.requestChange(owner, { planId, currency: "BDT",
    interval: "month", idempotencyKey: "key-00020" }).changeRequest;
  const proof = { provider: "gw", reference: "r8", amountMinor: 49900,
    currency: "BDT", signatureVerified: true };
  svc.confirmPaidChange({ requestId: a.requestId, proof });
  assert.equal(svc.confirmPaidChange({ requestId: a.requestId, proof }).deduplicated, true);
  const b = svc.requestChange(owner2, { planId, currency: "BDT",
    interval: "month", idempotencyKey: "key-00021" }).changeRequest;
  throwsCode(() => svc.confirmPaidChange({ requestId: b.requestId, proof }),
    "PAYMENT_REFERENCE_REUSED", 409);
  assert.equal(svc.getSubscription(owner2).subscription, null);
});

test("write rate limit trips at the cap", () => {
  const svc = new BillingPlanService({ maxWritesPerMinute: 2 });
  svc.createPlan(admin, planInput());
  svc.createPlan(admin, planInput({ nameBn: "দুই", nameEn: "Two" }));
  throwsCode(() => svc.createPlan(admin, planInput({ nameBn: "তিন", nameEn: "Three" })),
    "RATE_LIMITED", 429);
});

test("entitlement: role gate and limit gate from snapshot", () => {
  const { svc, planId } = setup();
  const { changeRequest } = svc.requestChange(owner,
    { planId, currency: "BDT", interval: "month", idempotencyKey: "key-00022" });
  svc.confirmPaidChange({ requestId: changeRequest.requestId,
    proof: { provider: "gw", reference: "r9", amountMinor: 49900,
      currency: "BDT", signatureVerified: true } });
  assert.equal(svc.checkEntitlement({ tenantId: "tenant-1", role: "member",
    featureKey: "reports.export" }).allowed, false);
  assert.equal(svc.checkEntitlement({ tenantId: "tenant-1", role: "member",
    featureKey: "dashboard.view" }).allowed, true);
  assert.equal(svc.checkEntitlement({ tenantId: "tenant-1", role: "member",
    limitKey: "seats", usage: 100 }).allowed, false);
  assert.equal(svc.checkEntitlement({ tenantId: "tenant-9", role: "member",
    featureKey: "dashboard.view" }).allowed, false);
});

// --- 103 routes + screens ---
test("routes: spec paths, auth, method and bilingual errors", async () => {
  const { svc } = setup();
  const handle = createBillingPlanRoutes(svc);
  assert.equal((await handle({ method: "GET", path: "/api/billing/plans",
    actor: owner })).status, 200);
  assert.equal((await handle({ method: "GET", path: "/api/billing/plans" })).status, 401);
  assert.equal((await handle({ method: "DELETE", path: "/api/billing/plans",
    actor: admin })).status, 405); // no delete path exists
  const created = await handle({ method: "POST", path: "/api/admin/billing/plans",
    actor: admin, body: planInput({ nameBn: "নতুন", nameEn: "New" }) });
  assert.equal(created.status, 201);
  const denied = await handle({ method: "POST", path: "/api/admin/billing/plans",
    actor: member, body: planInput({ nameBn: "আর", nameEn: "More" }) });
  assert.equal(denied.status, 403);
  assert.ok(denied.body.error.message.bn && denied.body.error.message.en);
  const patched = await handle({ method: "PATCH",
    path: `/api/admin/billing/plans/${created.body.plan.id}`, actor: admin,
    body: { expectedVersion: 1, status: "published" } });
  assert.equal(patched.body.plan.status, "published");
});

test("screens: empty honest, compare rows, pending never active, bn/en", () => {
  const { svc, planId } = setup();
  assert.equal(planListScreen([]).state, "empty");
  assert.ok(planListScreen([]).emptyMessage.bn);
  const plans = svc.listPlans(owner).plans;
  const list = planListScreen(plans, "en");
  assert.equal(list.items[0].name, "Pro");
  assert.match(list.items[0].prices[0].text, /499\.00 BDT/);
  const cmp = planCompareScreen(plans, "bn");
  assert.equal(cmp.layout, "rows");
  assert.equal(cmp.rows.length, 3);
  const edit = adminPlanEditScreen(plans[0]);
  assert.equal(edit.canDelete, false);
  assert.equal(edit.expectedVersion, plans[0].version);
  svc.requestChange(owner, { planId, currency: "BDT", interval: "month",
    idempotencyKey: "key-00023" });
  const card = subscriptionCardScreen(svc.getSubscription(owner), "bn");
  assert.equal(card.state, "none");
  assert.equal(card.pending.isActive, false);
  assert.match(card.pending.statusLabel, /বদলায়নি/);
});

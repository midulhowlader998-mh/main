// Steps 403/405: screen/API agreement bn/en, tenant isolation, evidence
// privacy, body-injection resistance, audit permission.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RefundFlowService } from "../service.js";
import { createRefundFlowRoutes, REFUND_FLOW_ROUTES } from "../routes.js";
import { screenForRefund, screenForRefundList } from "../screen.js";

const buyer = { tenantId: "t1", accountId: "buyer1" };
const seller = { tenantId: "t1", accountId: "seller1" };
const stranger = { tenantId: "t1", accountId: "buyer2" };
const otherTenant = { tenantId: "t2", accountId: "buyer1" };
const ops = { tenantId: "t1", accountId: "ops1" };
const can = (id, code) => id === "ops1" &&
  ["shop.refund.ops", "shop.refund.audit.read"].includes(code);
function setup(extra = {}) {
  const svc = new RefundFlowService({ can,
    orderPort: { getOrder: async () => ({ tenantId: "t1", orderId: "ord1",
      buyerId: "buyer1", sellerId: "seller1", status: "completed",
      paidMinor: 50000, currency: "BDT", paymentRef: "pay_1",
      policyVersion: "v3", policyEligible: true, entitlementIds: ["ent_a"],
      creatorMinor: 45000, platformFeeMinor: 5000 }) },
    ...extra });
  return { svc, handle: createRefundFlowRoutes(svc) };
}
async function created(handle) {
  const res = await handle({ method: "POST", path: "/api/refunds", actor: buyer,
    body: { orderId: "ord1", amountMinor: 50000, reasonCode: "other",
      tenantId: "tX", buyerId: "attacker", status: "completed", paidMinor: 1 } });
  assert.equal(res.status, 201);
  return res.body.data;
}

test("routes declared; body injection of tenant/buyer/status is ignored", async () => {
  assert.equal(REFUND_FLOW_ROUTES.length, 10);
  const { handle } = setup();
  const r = await created(handle);
  assert.equal(r.tenantId, "t1");
  assert.equal(r.buyerId, "buyer1");
  assert.equal(r.status, "submitted");
  assert.equal(r.paidMinor, 50000);
});

test("tenant isolation and non-party reads answer NOT_FOUND, evidence hidden", async () => {
  const { svc, handle } = setup();
  const r = await created(handle);
  svc.addEvidence(seller, { refundId: r.id, ref: "private/seller-note", shared: false });
  for (const actor of [stranger, otherTenant]) {
    const res = await handle({ method: "GET", path: `/api/refunds/${r.id}`, actor });
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, "NOT_FOUND");
  }
  const buyerView = svc.getRefund(buyer, { refundId: r.id });
  assert.equal(buyerView.evidence.some((e) => e.ref === "private/seller-note"), false);
  const opsView = svc.getRefund(ops, { refundId: r.id });
  assert.equal(opsView.evidence.length, 1);
  // Seller of another product cannot decide: not a party, not ops.
  const res = await handle({ method: "POST", path: `/api/refunds/${r.id}/decide`,
    actor: stranger, body: { decision: "approve", reasonCode: "other" } });
  assert.equal(res.status, 404);
});

test("blocked execution over HTTP is 503 with the honest record", async () => {
  const { handle } = setup(); // no provider/ledger ports bound
  const r = await created(handle);
  await handle({ method: "POST", path: `/api/refunds/${r.id}/decide`, actor: seller,
    body: { decision: "approve", reasonCode: "other" } });
  const exec = { tenantId: "t1", accountId: "exec1" };
  const denied = await handle({ method: "POST",
    path: `/api/refunds/${r.id}/execute`, actor: exec, body: {} });
  assert.equal(denied.status, 404); // no permission: existence not leaked
  const svc2 = new RefundFlowService({ can: (id, c) =>
      c === "shop.refund.execute" && id === "exec1",
    orderPort: { getOrder: async () => ({ tenantId: "t1", orderId: "ord1",
      buyerId: "buyer1", sellerId: "seller1", status: "completed",
      paidMinor: 50000, currency: "BDT", paymentRef: "pay_1",
      policyVersion: "v3", policyEligible: true, entitlementIds: ["ent_a"],
      creatorMinor: 45000, platformFeeMinor: 5000 }) } });
  const handle2 = createRefundFlowRoutes(svc2);
  const r2 = await created(handle2);
  await handle2({ method: "POST", path: `/api/refunds/${r2.id}/decide`, actor: seller,
    body: { decision: "approve", reasonCode: "other" } });
  const blocked = await handle2({ method: "POST",
    path: `/api/refunds/${r2.id}/execute`, actor: exec, body: {} });
  assert.equal(blocked.status, 503);
  assert.equal(blocked.body.data.status, "approved");
  assert.equal(blocked.body.data.refundedMinor, 0);
});

test("screens bn/en: blocked and empty states are honest, values escaped", async () => {
  const { svc } = setup();
  const r = await svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 50000, reasonCode: "other" });
  svc.decide(seller, { refundId: r.id, decision: "approve", reasonCode: "other" });
  const blocked = { ...svc.getRefund(buyer, { refundId: r.id }),
    executionState: "blocked_provider_unbound", policyVersion: "<script>" };
  const bn = screenForRefund(blocked, "bn");
  assert.match(bn, /আটকে আছে/);
  assert.match(bn, /টাকা ফেরত হয়নি/);
  assert.doesNotMatch(bn, /<script>/);
  const en = screenForRefund(blocked, "en");
  assert.match(en, /no money has been returned/);
  assert.match(screenForRefundList({ refunds: [], total: 0 }, "bn"), /কোনো ফেরত-আবেদন নেই/);
  assert.match(screenForRefundList({ refunds: [], total: 0 }, "en"), /No refund requests/);
  assert.match(screenForRefund(null, "bn"), /কোনো ফেরত-আবেদন নেই/);
});

test("audit is permission-gated and tenant-scoped; guest is refused", async () => {
  const { svc, handle } = setup();
  await created(handle);
  assert.equal(svc.listAudit(ops).length, 1);
  assert.throws(() => svc.listAudit(buyer), (e) => e.code === "FORBIDDEN");
  const guest = await handle({ method: "GET", path: "/api/refunds", actor: null });
  assert.equal(guest.status, 401);
  const opsList = await handle({ method: "GET", path: "/api/refunds",
    actor: ops, query: { scope: "ops" } });
  assert.equal(opsList.body.data.total, 1);
  const buyerOps = await handle({ method: "GET", path: "/api/refunds",
    actor: buyer, query: { scope: "ops" } });
  assert.equal(buyerOps.status, 403);
});

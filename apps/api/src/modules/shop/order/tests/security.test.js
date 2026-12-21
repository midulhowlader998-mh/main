// Security tests (step 400): other people's orders, fake
// receipts, access after refund, tenant isolation, secret leaks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OrderService, createOrderRoutes } from "../index.js";

const checkout = { tenantId: "t1", userId: "checkout1", role: "checkout" };
const buyer = { tenantId: "t1", userId: "buyer1", role: "buyer" };
const buyer2 = { tenantId: "t1", userId: "buyer2", role: "buyer" };
const seller = { tenantId: "t1", userId: "seller1", role: "seller" };
const seller2 = { tenantId: "t1", userId: "seller2", role: "seller" };
const admin = { tenantId: "t1", userId: "admin1", role: "institution_admin" };
const otherTenantBuyer = { tenantId: "t2", userId: "buyer1", role: "buyer" };
const otherTenantAdmin =
  { tenantId: "t2", userId: "admin9", role: "institution_admin" };
const otherTenantCheckout =
  { tenantId: "t2", userId: "checkout9", role: "checkout" };

const ports = () => ({
  paymentVerifier: async ({ amountMinor, currency }) =>
    ({ verified: true, amountMinor, currency }),
  entitlementPort: {
    grant: async ({ itemId }) =>
      ({ granted: true, entitlementRef: `ent-secret-${itemId}` }),
    revoke: async () => ({ revoked: true }),
  },
  refundProcessor: async ({ amountMinor, currency }) =>
    ({ refunded: true, refundRef: "rf-secret-9", amountMinor, currency }),
});

let n = 0;
function orderInput(over = {}) {
  n += 1;
  return {
    buyerId: "buyer1", sellerId: "seller1",
    checkoutRef: `chk-secret-${n}`, paymentRef: `pay-secret-${n}`,
    currency: "BDT",
    items: [{
      productId: `prod-${n}`, productVersion: "1",
      titleBn: "পণ্য", titleEn: "Product",
      deliveryType: "download", quantity: 1, unitPriceMinor: 50000,
    }],
    ...over,
  };
}
const code = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
const syncCode = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};

test("other buyer/seller cannot see, receipt, access or refund the order", async () => {
  const svc = new OrderService(ports());
  const o = await svc.createOrder(checkout, orderInput());
  for (const stranger of [buyer2, seller2]) {
    assert.equal(syncCode(() => svc.getOrder(stranger, o.id)), "NOT_FOUND");
    assert.equal(syncCode(() => svc.getReceipt(stranger, o.id)),
      "NOT_FOUND");
    assert.equal(syncCode(() => svc.checkAccess(stranger, o.id)),
      "NOT_FOUND");
    assert.equal(syncCode(() =>
      svc.requestRefund(stranger, o.id, { reason: "চুরি" })), "NOT_FOUND");
  }
  assert.equal(svc.listMine(buyer2).length, 0);
  assert.equal(svc.listSold(seller2).length, 0);
  // The seller cannot probe the buyer's access state either.
  assert.equal(syncCode(() => svc.checkAccess(seller, o.id)), "NOT_FOUND");
});

test("tenant isolation: same user ids in another tenant see nothing", async () => {
  const svc = new OrderService(ports());
  const input = orderInput();
  const o = await svc.createOrder(checkout, input);
  assert.equal(syncCode(() => svc.getOrder(otherTenantBuyer, o.id)),
    "NOT_FOUND");
  assert.equal(syncCode(() => svc.getReceipt(otherTenantBuyer, o.id)),
    "NOT_FOUND");
  assert.equal(svc.listMine(otherTenantBuyer).length, 0);
  assert.equal(svc.listOrders(otherTenantAdmin).length, 0);
  assert.equal(await code(() => svc.decideRefund(otherTenantAdmin, o.id,
    { decision: "approve" })), "NOT_FOUND");
  // The same payment reference in another tenant is a different
  // tenant's business, not a conflict.
  const o2 = await svc.createOrder(otherTenantCheckout, input);
  assert.equal(o2.status, "fulfilled");
  assert.notEqual(o2.id, o.id);
});

test("fake receipt: no create path, tampered id 404, tampered snapshot detected", async () => {
  const svc = new OrderService(ports());
  const handle = createOrderRoutes(svc);
  const o = await svc.createOrder(checkout, orderInput());
  const post = await handle({
    method: "POST", path: `/api/orders/${o.id}/receipt`,
    actor: buyer, body: { totalMinor: 1 },
  });
  assert.equal(post.status, 405);
  const tampered = await handle({
    method: "GET", path: "/api/orders/does-not-exist/receipt",
    actor: buyer,
  });
  assert.equal(tampered.status, 404);
  // Directly corrupt the stored snapshot: the integrity hash
  // must catch it instead of serving altered numbers.
  svc.state.receipts[0].totalMinor = 1;
  assert.equal(syncCode(() => svc.getReceipt(buyer, o.id)),
    "RECEIPT_INTEGRITY_FAILED");
});

test("refund then keep using the product: access is blocked", async () => {
  const svc = new OrderService(ports());
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, true);
  svc.requestRefund(buyer, o.id, { reason: "ফেরত চাই" });
  const decided = await svc.decideRefund(admin, o.id,
    { decision: "approve" });
  assert.equal(decided.order.status, "refunded");
  const access = svc.checkAccess(buyer, o.id).access[0];
  assert.equal(access.allowed, false);
  assert.equal(access.reason, "refunded");
  // Re-fulfilling a refunded order grants nothing back.
  assert.equal((await svc.fulfil(buyer, o.id)).status, "refunded");
  assert.equal(svc.checkAccess(buyer, o.id).access[0].allowed, false);
});

test("self-decision forbidden; buyer/seller cannot decide at all", async () => {
  const svc = new OrderService(ports());
  const o = await svc.createOrder(checkout, orderInput());
  svc.requestRefund(buyer, o.id, { reason: "ফেরত" });
  const buyerAdmin =
    { tenantId: "t1", userId: "buyer1", role: "institution_admin" };
  const sellerAdmin =
    { tenantId: "t1", userId: "seller1", role: "owner" };
  assert.equal(await code(() => svc.decideRefund(buyerAdmin, o.id,
    { decision: "approve" })), "SELF_DECISION_FORBIDDEN");
  assert.equal(await code(() => svc.decideRefund(sellerAdmin, o.id,
    { decision: "approve" })), "SELF_DECISION_FORBIDDEN");
  assert.equal(await code(() => svc.decideRefund(buyer, o.id,
    { decision: "approve" })), "NOT_FOUND");
  assert.equal(await code(() => svc.decideRefund(seller, o.id,
    { decision: "approve" })), "NOT_FOUND");
  assert.equal(svc.getOrder(buyer, o.id).status, "refund_requested");
});

test("secret references never appear in views, receipt or audit", async () => {
  const svc = new OrderService(ports());
  const input = orderInput();
  const o = await svc.createOrder(checkout, input);
  svc.requestRefund(buyer, o.id, { reason: "ফেরত" });
  await svc.decideRefund(admin, o.id, { decision: "approve" });
  const payloads = JSON.stringify([
    svc.getOrder(buyer, o.id), svc.getOrder(seller, o.id),
    svc.listMine(buyer), svc.listSold(seller),
    svc.listOrders(admin), svc.getReceipt(buyer, o.id),
    svc.listAudit(admin, o.id), svc.checkAccess(buyer, o.id),
  ]);
  for (const secret of [input.paymentRef, input.checkoutRef,
      "ent-secret-", "rf-secret-9"])
    assert.ok(!payloads.includes(secret), `leaked: ${secret}`);
});

test("payload spoofing: role/tenant in body cannot create or move an order", async () => {
  const svc = new OrderService(ports());
  const handle = createOrderRoutes(svc);
  // Buyer claiming checkout role in the body is still a buyer.
  const asBuyer = await handle({
    method: "POST", path: "/api/orders", actor: buyer,
    body: { ...orderInput(), role: "checkout", tenantId: "t1" },
  });
  assert.equal(asBuyer.status, 403);
  // Checkout claiming another tenant still lands in its own.
  const created = await handle({
    method: "POST", path: "/api/orders", actor: checkout,
    body: { ...orderInput(), tenantId: "t2", role: "ops" },
  });
  assert.equal(created.status, 201);
  assert.equal(svc.listMine(otherTenantBuyer).length, 0);
  assert.equal(svc.listMine(buyer).length, 1);
  // Unauthenticated actor is rejected.
  const anon = await handle(
    { method: "GET", path: "/api/orders/me", actor: null });
  assert.equal(anon.status, 401);
});

test("payment reference cannot be swapped on retry; amount cannot be lowered", async () => {
  const svc = new OrderService({
    entitlementPort: ports().entitlementPort });
  const input = orderInput();
  const o = await svc.createOrder(checkout, input);
  assert.equal(o.status, "pending_payment");
  assert.equal(await code(() => svc.verifyPayment(buyer, o.id,
    { paymentRef: "pay-someone-elses" })), "VALIDATION");
  assert.equal(svc.getOrder(buyer, o.id).status, "pending_payment");
  assert.equal(await code(() => svc.createOrder(checkout, orderInput({
    totalMinor: 1 }))), "VALIDATION");
  const lowered = orderInput();
  lowered.items = [{ ...lowered.items[0], unitPriceMinor: -5 }];
  assert.equal(await code(() => svc.createOrder(checkout, lowered)),
    "VALIDATION");
});

test("double refund request and caller-set refund amount are rejected", async () => {
  const svc = new OrderService(ports());
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(syncCode(() => svc.requestRefund(buyer, o.id,
    { reason: "ফেরত", amountMinor: 999999 })), "VALIDATION");
  const first = svc.requestRefund(buyer, o.id,
    { reason: "ফেরত", idempotencyKey: "rf-1" });
  const replay = svc.requestRefund(buyer, o.id,
    { reason: "ফেরত", idempotencyKey: "rf-1" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.refundRequest.id, first.refundRequest.id);
  assert.equal(syncCode(() =>
    svc.requestRefund(buyer, o.id, { reason: "আবার ফেরত" })),
    "REFUND_ALREADY_OPEN");
  assert.equal(svc.getOrder(buyer, o.id).refundRequests.length, 1);
});

test("admin list is tenant-scoped and role-gated; audit is party-scoped", async () => {
  const svc = new OrderService(ports());
  const o = await svc.createOrder(checkout, orderInput());
  assert.equal(syncCode(() => svc.listOrders(buyer)), "FORBIDDEN");
  assert.equal(syncCode(() => svc.listOrders(seller)), "FORBIDDEN");
  assert.equal(svc.listOrders(admin).length, 1);
  assert.ok(svc.listAudit(seller, o.id).length > 0);
  assert.equal(syncCode(() => svc.listAudit(buyer2, o.id)), "NOT_FOUND");
  const auditJson = JSON.stringify(svc.listAudit(admin, o.id));
  assert.ok(!auditJson.includes("pay-secret"));
  assert.ok(!auditJson.includes("ent-secret"));
});

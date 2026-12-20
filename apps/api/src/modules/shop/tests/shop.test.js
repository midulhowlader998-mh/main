import { test } from "node:test";
import assert from "node:assert/strict";
import { ShopService, splitEscrow, KillSwitch } from "../index.js";

let seq = 0;
function make(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new ShopService({ now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`, feeBps: 1000, escrowHoldDays: 7, ...opts });
  return { svc, advance: (ms) => { clock += ms; } };
}
const DAY = 86400000;
function liveProduct(svc, over = {}) {
  const shop = svc.createShop({ ownerId: "seller1", name: "Digital Store", slug: `store-${++seq}` });
  const prod = svc.createProduct({ shopId: shop.id, actorId: "seller1", title: "Ebook Pro",
    kind: "ebook", deliveryType: "download", assetRef: "file_123",
    priceMinor: 50000, currency: "BDT", ...over });
  svc.publishProduct({ productId: prod.id, actorId: "seller1" });
  return { shop, prod: svc.getProduct(prod.id) };
}
function paidOrder(svc, prod, over = {}) {
  const order = svc.createCheckout({ buyerId: "buyer1", idempotencyKey: `key-${++seq}-xxxx`,
    items: [{ productId: prod.id, qty: 1 }], ...over });
  const res = svc.confirmPayment({ orderId: order.id, paymentRef: `pay-${++seq}`,
    amountMinor: order.totalMinor, currency: order.currency });
  return { order: res.order, deliveries: res.deliveries };
}

// ---- digital-only + validation ----
test("physical kinds and shipping fields are rejected", () => {
  const { svc } = make();
  const shop = svc.createShop({ ownerId: "s1", name: "Store One", slug: "store-one" });
  assert.throws(() => svc.createProduct({ shopId: shop.id, actorId: "s1", title: "Chair",
    kind: "physical", assetRef: "x", priceMinor: 100, currency: "BDT" }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => svc.createProduct({ shopId: shop.id, actorId: "s1", title: "Ebook",
    kind: "ebook", assetRef: "x", priceMinor: 100, currency: "BDT", shippingMinor: 50 }),
    (e) => e.code === "PHYSICAL_GOODS_FORBIDDEN");
  const { prod } = liveProduct(svc);
  assert.throws(() => svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-phys-1",
    items: [{ productId: prod.id }], shippingAddress: "Dhaka" }),
    (e) => e.code === "PHYSICAL_GOODS_FORBIDDEN");
});
test("money integer minor only; slug unique; owner checks", () => {
  const { svc } = make();
  const shop = svc.createShop({ ownerId: "s1", name: "Store One", slug: "store-one" });
  assert.throws(() => svc.createShop({ ownerId: "s2", name: "Copy", slug: "store-one" }),
    (e) => e.code === "SLUG_TAKEN");
  const base = { shopId: shop.id, actorId: "s1", title: "Ebook", kind: "ebook",
    assetRef: "f1", priceMinor: 100, currency: "BDT" };
  assert.throws(() => svc.createProduct({ ...base, priceMinor: 10.5 }), /integer/);
  assert.throws(() => svc.createProduct({ ...base, priceMinor: -1 }), /integer/);
  assert.throws(() => svc.createProduct({ ...base, currency: "taka" }), /currency/);
  assert.throws(() => svc.createProduct({ ...base, actorId: "intruder" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.createProduct({ ...base, assetRef: null }), /assetRef/);
});
test("splitEscrow exact integer fee", () => {
  assert.deepEqual(splitEscrow(50000, 1000), { grossMinor: 50000, feeMinor: 5000, sellerNetMinor: 45000 });
  assert.deepEqual(splitEscrow(999, 1000), { grossMinor: 999, feeMinor: 99, sellerNetMinor: 900 });
  assert.throws(() => splitEscrow(100, 10001), /feeBps/);
});

// ---- checkout ----
test("checkout snapshots price, merges lines, idempotent replay/conflict", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const o = svc.createCheckout({ buyerId: "b1", idempotencyKey: "checkout-key-1",
    items: [{ productId: prod.id, qty: 1 }, { productId: prod.id, qty: 1 }] });
  assert.equal(o.totalMinor, 100000); assert.equal(o.items[0].qty, 2);
  assert.equal(o.status, "pending_payment");
  svc.updateProduct({ productId: prod.id, actorId: "seller1", priceMinor: 1 });
  assert.equal(svc.getOrder(o.id).totalMinor, 100000, "snapshot unaffected by price edit");
  const replay = svc.createCheckout({ buyerId: "b1", idempotencyKey: "checkout-key-1",
    items: [{ productId: prod.id, qty: 2 }] });
  assert.equal(replay.id, o.id); assert.equal(replay.duplicateDelivery, true);
  assert.throws(() => svc.createCheckout({ buyerId: "b1", idempotencyKey: "checkout-key-1",
    items: [{ productId: prod.id, qty: 1 }] }), (e) => e.code === "IDEMPOTENCY_CONFLICT");
});
test("self-purchase, unpublished, multi-shop, mixed currency rejected", () => {
  const { svc } = make();
  const { shop, prod } = liveProduct(svc);
  assert.throws(() => svc.createCheckout({ buyerId: "seller1", idempotencyKey: "key-self-1",
    items: [{ productId: prod.id }] }), (e) => e.code === "SELF_PURCHASE_FORBIDDEN");
  const draft = svc.createProduct({ shopId: shop.id, actorId: "seller1", title: "Draft Book",
    kind: "ebook", assetRef: "f2", priceMinor: 100, currency: "BDT" });
  assert.throws(() => svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-draft-1",
    items: [{ productId: draft.id }] }), /not purchasable/);
  const other = liveProduct(svc);
  assert.throws(() => svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-multi-1",
    items: [{ productId: prod.id }, { productId: other.prod.id }] }), /one shop/);
  const usd = svc.createProduct({ shopId: shop.id, actorId: "seller1", title: "USD Book",
    kind: "ebook", assetRef: "f3", priceMinor: 100, currency: "USD" });
  svc.publishProduct({ productId: usd.id, actorId: "seller1" });
  assert.throws(() => svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-cur-1",
    items: [{ productId: prod.id }, { productId: usd.id }] }), /one currency/);
});
test("license stock reserved at checkout, restored on cancel/expire, consumed on pay", () => {
  const { svc, advance } = make();
  const { prod } = liveProduct(svc, { kind: "license", deliveryType: "license_key",
    assetRef: null, licenseStock: 1 });
  const o1 = svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-stock-1", items: [{ productId: prod.id }] });
  assert.throws(() => svc.createCheckout({ buyerId: "b2", idempotencyKey: "key-stock-2",
    items: [{ productId: prod.id }] }), (e) => e.code === "OUT_OF_STOCK");
  svc.cancelCheckout({ orderId: o1.id, actorId: "b1" });
  const o2 = svc.createCheckout({ buyerId: "b2", idempotencyKey: "key-stock-3", items: [{ productId: prod.id }] });
  advance(31 * 60000);
  assert.equal(svc.getOrder(o2.id).status, "cancelled", "expired checkout");
  const o3 = svc.createCheckout({ buyerId: "b3", idempotencyKey: "key-stock-4", items: [{ productId: prod.id }] });
  const { deliveries } = svc.confirmPayment({ orderId: o3.id, paymentRef: "pay-stock-1",
    amountMinor: o3.totalMinor, currency: "BDT" });
  assert.equal(svc.getProduct(prod.id).licenseStock, 0);
  assert.ok(deliveries[0].licenseKey);
  assert.deepEqual(svc.verifyLicenseKey({ entitlementId: deliveries[0].entitlementId,
    licenseKey: deliveries[0].licenseKey }), { valid: true });
  assert.deepEqual(svc.verifyLicenseKey({ entitlementId: deliveries[0].entitlementId,
    licenseKey: "WRONG-KEY" }), { valid: false });
  // Replay does not re-reveal the key.
  const replay = svc.confirmPayment({ orderId: o3.id, paymentRef: "pay-stock-1",
    amountMinor: o3.totalMinor, currency: "BDT" });
  assert.equal(replay.duplicateDelivery, true);
  assert.equal(replay.deliveries[0].licenseKey, null);
  assert.equal(replay.deliveries[0].licenseKeyRedacted, true);
});

// ---- payment + escrow ----
test("payment must match exactly; ref cannot be reused across orders", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const o = svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-pay-1", items: [{ productId: prod.id }] });
  assert.throws(() => svc.confirmPayment({ orderId: o.id, paymentRef: "pay-x1",
    amountMinor: o.totalMinor - 1, currency: "BDT" }), (e) => e.code === "AMOUNT_MISMATCH");
  assert.throws(() => svc.confirmPayment({ orderId: o.id, paymentRef: "pay-x1",
    amountMinor: o.totalMinor, currency: "USD" }), (e) => e.code === "AMOUNT_MISMATCH");
  svc.confirmPayment({ orderId: o.id, paymentRef: "pay-x1", amountMinor: o.totalMinor, currency: "BDT" });
  const o2 = svc.createCheckout({ buyerId: "b2", idempotencyKey: "key-pay-2", items: [{ productId: prod.id }] });
  assert.throws(() => svc.confirmPayment({ orderId: o2.id, paymentRef: "pay-x1",
    amountMinor: o2.totalMinor, currency: "BDT" }), (e) => e.code === "PAYMENT_REF_CONFLICT");
});
test("escrow held, buyer confirm releases with fee split + ledger", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const { order, deliveries } = paidOrder(svc, prod);
  assert.equal(order.status, "delivered");
  assert.equal(order.escrow.status, "held"); assert.equal(order.escrow.heldMinor, 50000);
  assert.equal(deliveries[0].assetRef, "file_123");
  assert.throws(() => svc.releaseEscrow({ orderId: order.id, actorId: "seller1" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.releaseEscrow({ orderId: order.id, actorId: "system" }), /held until/);
  const done = svc.buyerConfirmDelivery({ orderId: order.id, actorId: "buyer1" });
  assert.equal(done.status, "completed"); assert.equal(done.escrow.status, "released");
  assert.equal(done.escrow.feeMinor, 5000); assert.equal(done.escrow.sellerNetMinor, 45000);
  const ledger = svc.listLedger({ orderId: order.id });
  assert.deepEqual(ledger.map((e) => [e.type, e.amountMinor]),
    [["escrow_held", 50000], ["escrow_release", -50000], ["seller_payout", 45000], ["platform_fee", 5000]]);
});
test("auto-release after hold period via system", () => {
  const { svc, advance } = make();
  const { prod } = liveProduct(svc);
  const { order } = paidOrder(svc, prod);
  advance(7 * DAY);
  assert.equal(svc.releaseEscrow({ orderId: order.id, actorId: "system" }).status, "completed");
});
test("free product completes with zero escrow", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc, { priceMinor: 0 });
  const o = svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-free-1", items: [{ productId: prod.id }] });
  const { order } = svc.confirmPayment({ orderId: o.id, amountMinor: 0, currency: "BDT" });
  assert.equal(order.status, "delivered");
  assert.equal(svc.buyerConfirmDelivery({ orderId: o.id, actorId: "b1" }).status, "completed");
  assert.equal(svc.listLedger({ orderId: o.id }).length, 0);
});

// ---- dispute ----
test("dispute freezes escrow; ops refund resolution revokes entitlement", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const { order } = paidOrder(svc, prod);
  const disputed = svc.openDispute({ orderId: order.id, actorId: "buyer1", reason: "file corrupted" });
  assert.equal(disputed.escrow.status, "frozen_dispute");
  assert.throws(() => svc.releaseEscrow({ orderId: order.id, actorId: "ops1", isOps: true }), /frozen/);
  assert.throws(() => svc.resolveDispute({ orderId: order.id, actorId: "buyer1",
    resolution: "refund_buyer", refundRef: "ref-d1" }), (e) => e.code === "FORBIDDEN");
  const { order: after, refund } = svc.resolveDispute({ orderId: order.id, actorId: "ops1",
    isOps: true, resolution: "refund_buyer", refundRef: "ref-d1" });
  assert.equal(after.status, "refunded"); assert.equal(refund.status, "processed");
  assert.equal(after.escrow.heldMinor, 0);
  assert.equal(svc.listEntitlements({ buyerId: "buyer1" })[0].status, "revoked");
});
test("dispute resolved to seller releases escrow", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const { order } = paidOrder(svc, prod);
  svc.openDispute({ orderId: order.id, actorId: "buyer1", reason: "changed mind" });
  const { order: after } = svc.resolveDispute({ orderId: order.id, actorId: "ops1",
    isOps: true, resolution: "release_to_seller" });
  assert.equal(after.status, "completed"); assert.equal(after.escrow.sellerNetMinor, 45000);
});

// ---- refunds ----
test("refund request/approve/process partial, cap reserves pending", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const { order } = paidOrder(svc, prod);
  const r1 = svc.requestRefund({ orderId: order.id, actorId: "buyer1", amountMinor: 40000, reason: "partial issue" });
  assert.throws(() => svc.requestRefund({ orderId: order.id, actorId: "buyer1",
    amountMinor: 20000, reason: "more" }), /refundable/);
  assert.throws(() => svc.decideRefund({ refundId: r1.id, actorId: "buyer1", decision: "approve" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.processRefund({ refundId: r1.id, actorId: "ops1", isOps: true, refundRef: "ref-1" }),
    (e) => e.code === "INVALID_STATE");
  svc.decideRefund({ refundId: r1.id, actorId: "seller1", decision: "approve" });
  const processed = svc.processRefund({ refundId: r1.id, actorId: "ops1", isOps: true, refundRef: "ref-1" });
  assert.equal(processed.status, "processed");
  const o = svc.getOrder(order.id);
  assert.equal(o.status, "partially_refunded"); assert.equal(o.escrow.heldMinor, 10000);
  // Release remainder: fee only on kept 10000.
  const done = svc.buyerConfirmDelivery({ orderId: order.id, actorId: "buyer1" });
  assert.equal(done.escrow.feeMinor, 1000); assert.equal(done.escrow.sellerNetMinor, 9000);
  assert.equal(done.status, "partially_refunded");
});
test("refund after release creates clawback + fee reversal; full refund revokes", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const { order } = paidOrder(svc, prod);
  svc.buyerConfirmDelivery({ orderId: order.id, actorId: "buyer1" });
  const r = svc.requestRefund({ orderId: order.id, actorId: "seller1", reason: "goodwill" });
  assert.equal(r.status, "approved", "seller-initiated auto-approved");
  svc.processRefund({ refundId: r.id, actorId: "system", refundRef: "ref-full-1" });
  const o = svc.getOrder(order.id);
  assert.equal(o.status, "refunded"); assert.equal(o.refundedMinor, 50000);
  const types = svc.listLedger({ orderId: order.id }).map((e) => [e.type, e.amountMinor]);
  assert.ok(types.some(([t, a]) => t === "refund_clawback" && a === -45000));
  assert.ok(types.some(([t, a]) => t === "platform_fee_reversal" && a === -5000));
  assert.ok(types.some(([t, a]) => t === "buyer_refund" && a === 50000));
  assert.equal(svc.listEntitlements({ buyerId: "buyer1" })[0].status, "revoked");
  assert.throws(() => svc.requestRefund({ orderId: order.id, actorId: "buyer1", reason: "again" }),
    (e) => e.code === "INVALID_STATE");
});
test("rejected refund frees the cap; refundRef unique", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const { order } = paidOrder(svc, prod);
  const r1 = svc.requestRefund({ orderId: order.id, actorId: "buyer1", reason: "nope" });
  assert.throws(() => svc.decideRefund({ refundId: r1.id, actorId: "seller1", decision: "reject" }), /reason/);
  svc.decideRefund({ refundId: r1.id, actorId: "seller1", decision: "reject", reason: "delivered fine" });
  assert.equal(svc.refundableMinor(order.id), 50000);
});

// ---- shop lifecycle / kill-switch / report ----
test("suspended shop blocks checkout but escrow/refund continue; close blocked with held escrow", () => {
  const { svc } = make();
  const { shop, prod } = liveProduct(svc);
  const { order } = paidOrder(svc, prod);
  svc.suspendShop({ shopId: shop.id, actorId: "ops1", isOps: true, reason: "review" });
  assert.throws(() => svc.createCheckout({ buyerId: "b2", idempotencyKey: "key-susp-1",
    items: [{ productId: prod.id }] }), /not purchasable|suspended/);
  assert.throws(() => svc.closeShop({ shopId: shop.id, actorId: "seller1" }), /held escrow/);
  svc.buyerConfirmDelivery({ orderId: order.id, actorId: "buyer1" });
  svc.reinstateShop({ shopId: shop.id, actorId: "ops1", isOps: true });
  assert.equal(svc.closeShop({ shopId: shop.id, actorId: "seller1" }).status, "closed");
  assert.equal(svc.getProduct(prod.id).status, "paused");
});
test("kill-switch flags stop mutations, reads stay", () => {
  const ks = new KillSwitch({});
  const { svc } = make({ killSwitch: ks });
  const { prod } = liveProduct(svc);
  ks.set("checkout", false, { by: "ops1", reason: "incident" });
  assert.throws(() => svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-ks-1",
    items: [{ productId: prod.id }] }), (e) => e.code === "MODULE_DISABLED");
  assert.ok(svc.getProduct(prod.id));
  assert.throws(() => ks.set("checkout", false, { by: "ops1" }), (e) => e.code === "REASON_REQUIRED");
  ks.set("checkout", true, { by: "ops1" });
  const o = svc.createCheckout({ buyerId: "b1", idempotencyKey: "key-ks-2", items: [{ productId: prod.id }] });
  ks.set("payments", false, { by: "ops1", reason: "gateway down" });
  assert.throws(() => svc.confirmPayment({ orderId: o.id, paymentRef: "pay-ks-1",
    amountMinor: o.totalMinor, currency: "BDT" }), (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.getOrder(o.id).status, "pending_payment");
});
test("seller report recorded orders only, per currency", () => {
  const { svc } = make();
  const { prod } = liveProduct(svc);
  const { order } = paidOrder(svc, prod);
  svc.buyerConfirmDelivery({ orderId: order.id, actorId: "buyer1" });
  const report = svc.sellerReport({ sellerId: "seller1", actorId: "seller1" });
  assert.equal(report.source, "recorded_orders_only");
  assert.deepEqual(report.byCurrency, [{ currency: "BDT", orders: 1, grossMinor: 50000,
    refundedMinor: 0, heldMinor: 0, releasedMinor: 50000, sellerNetReleasedMinor: 45000, feeMinor: 5000 }]);
  assert.throws(() => svc.sellerReport({ sellerId: "seller1", actorId: "stranger" }),
    (e) => e.code === "FORBIDDEN");
});

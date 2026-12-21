// Checkout tests (steps 392+394): server-side totals from the catalog
// port, coupon arithmetic, idempotent session/pay, honest
// pending_payment while ports are unbound, price-change and
// coupon-invalid edges, expiry, cancel, seller summary, audit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CheckoutService } from "../index.js";

const seller = { tenantId: "t1", userId: "seller1", role: "seller" };
const buyer = { tenantId: "t1", userId: "buyer1", role: "buyer" };
const buyer2 = { tenantId: "t1", userId: "buyer2", role: "buyer" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };

function makeCatalog() {
  const products = new Map([
    ["p1", { id: "p1", sellerId: "seller1", titleBn: "বই এক", titleEn: "Book One",
      priceMinor: 50000, currency: "BDT", status: "published", audience: "all_ages" }],
    ["p2", { id: "p2", sellerId: "seller1", titleBn: "কোর্স দুই", titleEn: "Course Two",
      priceMinor: 30000, currency: "BDT", status: "published", audience: "all_ages" }],
    ["free1", { id: "free1", sellerId: "seller1", titleBn: "ফ্রি", titleEn: "Free",
      priceMinor: 0, currency: "BDT", status: "published", audience: "all_ages" }],
    ["draft1", { id: "draft1", sellerId: "seller1", titleBn: "খসড়া", titleEn: "Draft",
      priceMinor: 1000, currency: "BDT", status: "draft", audience: "all_ages" }],
    ["usd1", { id: "usd1", sellerId: "seller1", titleBn: "ডলার", titleEn: "Dollar",
      priceMinor: 1000, currency: "USD", status: "published", audience: "all_ages" }],
  ]);
  return {
    products,
    async getProduct({ tenantId, productId }) {
      if (tenantId !== "t1") return null;
      return products.get(productId) ?? null;
    },
  };
}
const okPayment = {
  calls: 0,
  async verify({ amountMinor, currency }) {
    this.calls += 1;
    return { verified: true, amountMinor, currency };
  },
};
const okEntitlements = {
  granted: [],
  async grant({ productId }) {
    this.granted.push(productId);
    return { entitlementId: `ent-${productId}-${this.granted.length}` };
  },
};
function makeSvc(extra = {}) {
  return new CheckoutService({
    catalog: makeCatalog(),
    payment: { ...okPayment, calls: 0 },
    entitlements: { granted: [], grant: okEntitlements.grant },
    ...extra,
  });
}
const code = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
async function cartWith(svc, actor = buyer) {
  await svc.addToCart(actor, { productId: "p1" });
  await svc.addToCart(actor, { productId: "p2", quantity: 2 });
}

test("cart totals come from the catalog, quantity merges, price change is flagged", async () => {
  const catalog = makeCatalog();
  const svc = makeSvc({ catalog });
  await cartWith(svc);
  let cart = await svc.getCart(buyer);
  assert.equal(cart.subtotalMinor, 50000 + 2 * 30000);
  assert.equal(cart.currency, "BDT");
  assert.equal(cart.items[0].priceChanged, false);
  catalog.products.get("p1").priceMinor = 60000;
  cart = await svc.getCart(buyer);
  assert.equal(cart.items[0].priceChanged, true);
  assert.equal(cart.items[0].unitPriceMinor, 60000);
  assert.equal(cart.subtotalMinor, 60000 + 60000);
  const removed = await svc.removeFromCart(buyer, "p2");
  assert.equal(removed.itemCount, 1);
  assert.equal(await code(() => svc.removeFromCart(buyer, "p2")), "NOT_FOUND");
});

test("empty cart, unpublished, mixed currency and self-purchase are rejected", async () => {
  const svc = makeSvc();
  assert.equal(await code(() =>
    svc.createSession(buyer, { idempotencyKey: "k-empty" })), "EMPTY_CART");
  assert.equal(await code(() =>
    svc.addToCart(buyer, { productId: "draft1" })), "NOT_AVAILABLE");
  assert.equal(await code(() =>
    svc.addToCart(buyer, { productId: "missing" })), "NOT_FOUND");
  await svc.addToCart(buyer, { productId: "p1" });
  assert.equal(await code(() =>
    svc.addToCart(buyer, { productId: "usd1" })), "MIXED_CURRENCY");
  assert.equal(await code(() =>
    svc.addToCart(seller, { productId: "p1" })), "SELF_PURCHASE_FORBIDDEN");
});

test("session snapshots server prices; percent coupon discount is server-computed", async () => {
  const svc = makeSvc();
  await svc.createCoupon(seller, { code: "eid10", percent: 10, currency: "BDT", maxRedemptions: 5 });
  await cartWith(svc);
  const s = await svc.createSession(buyer, { couponCode: "EID10", idempotencyKey: "k1" });
  assert.equal(s.status, "pending_payment");
  assert.equal(s.subtotalMinor, 110000);
  assert.equal(s.discountMinor, 11000);
  assert.equal(s.totalMinor, 99000);
  assert.equal(s.accessGranted, false);
  assert.equal(s.duplicate, false);
  const again = await svc.createSession(buyer, { couponCode: "EID10", idempotencyKey: "k1" });
  assert.equal(again.id, s.id);
  assert.equal(again.duplicate, true);
  assert.equal(await code(() =>
    svc.createSession(buyer, { idempotencyKey: "k1" })), "IDEMPOTENCY_CONFLICT");
});

test("fixed coupon is capped at subtotal; invalid coupons rejected", async () => {
  const svc = makeSvc();
  await svc.createCoupon(seller, { code: "BIG", amountMinor: 999999, currency: "BDT", maxRedemptions: 1 });
  await svc.addToCart(buyer, { productId: "p2" });
  const s = await svc.createSession(buyer, { couponCode: "BIG", idempotencyKey: "k-big" });
  assert.equal(s.discountMinor, 30000);
  assert.equal(s.totalMinor, 0);
  assert.equal(await code(() =>
    svc.createSession(buyer2, { couponCode: "NOPE", idempotencyKey: "k-nope" })), "EMPTY_CART");
  await svc.addToCart(buyer2, { productId: "p2" });
  assert.equal(await code(() =>
    svc.createSession(buyer2, { couponCode: "NOPE", idempotencyKey: "k-nope2" })), "COUPON_INVALID");
  assert.equal(await code(() =>
    svc.createCoupon(seller, { code: "BIG", percent: 5, currency: "BDT", maxRedemptions: 1 })), "COUPON_TAKEN");
  assert.equal(await code(() =>
    svc.createCoupon(buyer, { code: "BUYER1", percent: 5, currency: "BDT", maxRedemptions: 1 })), "FORBIDDEN");
});

test("unbound payment port: pending_payment forever, honest 503, no access", async () => {
  const svc = makeSvc({ payment: null });
  await cartWith(svc);
  const s = await svc.createSession(buyer, { idempotencyKey: "k-unbound" });
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { paymentRef: "ref-1", idempotencyKey: "pay-1" })),
    "PAYMENT_PORT_UNBOUND");
  const after = svc.getSession(buyer, s.id);
  assert.equal(after.status, "pending_payment");
  assert.equal(after.accessGranted, false);
  assert.equal(after.attempts.length, 1);
  assert.equal(after.attempts[0].status, "port_unbound");
  assert.equal("paymentRef" in after.attempts[0], false);
});

test("unbound entitlement port blocks before payment verification", async () => {
  const payment = { calls: 0, async verify() { this.calls += 1; return { verified: true }; } };
  const svc = makeSvc({ payment, entitlements: null });
  await cartWith(svc);
  const s = await svc.createSession(buyer, { idempotencyKey: "k-ent" });
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { paymentRef: "ref-1", idempotencyKey: "pay-ent" })),
    "ENTITLEMENT_PORT_UNBOUND");
  assert.equal(payment.calls, 0); // money never verified into undeliverable checkout
  assert.equal(svc.getSession(buyer, s.id).status, "pending_payment");
});

test("verified exact payment + grant = paid; double pay is idempotent, cart cleared of bought items", async () => {
  const svc = makeSvc();
  await svc.createCoupon(seller, { code: "EID10", percent: 10, currency: "BDT", maxRedemptions: 5 });
  await cartWith(svc);
  const s = await svc.createSession(buyer, { couponCode: "EID10", idempotencyKey: "k-paid" });
  const paid = await svc.pay(buyer, s.id, { paymentRef: "ref-9", idempotencyKey: "pay-paid" });
  assert.equal(paid.status, "paid");
  assert.equal(paid.accessGranted, true);
  assert.ok(paid.items.every((i) => i.entitlementGranted));
  const again = await svc.pay(buyer, s.id, { paymentRef: "ref-9", idempotencyKey: "pay-paid" });
  assert.equal(again.status, "paid");
  assert.equal(again.duplicate, true);
  assert.equal(svc.getSession(buyer, s.id).attempts.length, 1);
  assert.equal((await svc.getCart(buyer)).itemCount, 0);
  // Coupon redemption counted once, at paid; same buyer cannot reuse it.
  await svc.addToCart(buyer, { productId: "p1" });
  assert.equal(await code(() =>
    svc.createSession(buyer, { couponCode: "EID10", idempotencyKey: "k-again" })), "COUPON_INVALID");
  const summary = svc.sellerSummary(seller);
  assert.equal(summary.paidSessions, 1);
  assert.equal(summary.grossByCurrency.BDT, 110000);
  assert.equal(svc.sellerSummary(buyer).paidSessions, 0);
});

test("amount mismatch and unverified payment stay pending with retry path", async () => {
  const svc = makeSvc({
    payment: { async verify({ currency }) {
      return { verified: true, amountMinor: 1, currency };
    } },
  });
  await cartWith(svc);
  const s = await svc.createSession(buyer, { idempotencyKey: "k-mismatch" });
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { paymentRef: "ref-1", idempotencyKey: "pay-m1" })), "AMOUNT_MISMATCH");
  assert.equal(svc.getSession(buyer, s.id).status, "pending_payment");

  const svc2 = makeSvc({
    payment: { async verify() { throw new Error("connection cut"); } },
  });
  await cartWith(svc2);
  const s2 = await svc2.createSession(buyer, { idempotencyKey: "k-cut" });
  assert.equal(await code(() =>
    svc2.pay(buyer, s2.id, { paymentRef: "ref-1", idempotencyKey: "pay-c1" })),
    "PAYMENT_NOT_VERIFIED");
  const after = svc2.getSession(buyer, s2.id);
  assert.equal(after.status, "pending_payment");
  assert.equal(after.attempts[0].status, "not_verified");
});

test("grant failure after verification: payment_verified, retry grants without re-verifying", async () => {
  const payment = { calls: 0, async verify({ amountMinor, currency }) {
    this.calls += 1; return { verified: true, amountMinor, currency };
  } };
  let grantFails = true;
  const entitlements = { async grant({ productId }) {
    if (grantFails) throw new Error("down");
    return { entitlementId: `ent-${productId}` };
  } };
  const svc = makeSvc({ payment, entitlements });
  await cartWith(svc);
  const s = await svc.createSession(buyer, { idempotencyKey: "k-grant" });
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { paymentRef: "ref-1", idempotencyKey: "pay-g1" })),
    "ENTITLEMENT_PORT_UNBOUND");
  assert.equal(svc.getSession(buyer, s.id).status, "payment_verified");
  grantFails = false;
  const paid = await svc.pay(buyer, s.id, { idempotencyKey: "pay-g2" });
  assert.equal(paid.status, "paid");
  assert.equal(payment.calls, 1); // never verified twice
});

test("price change between session and pay blocks payment at either amount", async () => {
  const catalog = makeCatalog();
  const svc = makeSvc({ catalog });
  await cartWith(svc);
  const s = await svc.createSession(buyer, { idempotencyKey: "k-price" });
  catalog.products.get("p1").priceMinor = 1;
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { paymentRef: "ref-1", idempotencyKey: "pay-p1" })), "PRICE_CHANGED");
  const after = svc.getSession(buyer, s.id);
  assert.equal(after.status, "pending_payment");
  assert.equal(after.attempts[0].status, "price_changed");
});

test("coupon exhausted or deactivated between session and pay blocks payment", async () => {
  const svc = makeSvc();
  const coupon = await svc.createCoupon(seller,
    { code: "ONE1", percent: 50, currency: "BDT", maxRedemptions: 1 });
  await svc.addToCart(buyer, { productId: "p1" });
  const s = await svc.createSession(buyer, { couponCode: "ONE1", idempotencyKey: "k-one" });
  await svc.deactivateCoupon(seller, coupon.id);
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { paymentRef: "ref-1", idempotencyKey: "pay-one" })), "COUPON_INVALID");
  assert.equal(svc.getSession(buyer, s.id).status, "pending_payment");
});

test("zero-total checkout needs entitlement port, never fakes access", async () => {
  const svc = makeSvc({ payment: null, entitlements: null });
  await svc.addToCart(buyer, { productId: "free1" });
  const s = await svc.createSession(buyer, { idempotencyKey: "k-free" });
  assert.equal(s.totalMinor, 0);
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { idempotencyKey: "pay-free" })), "ENTITLEMENT_PORT_UNBOUND");
  assert.equal(svc.getSession(buyer, s.id).accessGranted, false);

  const svc2 = makeSvc({ payment: null });
  await svc2.addToCart(buyer, { productId: "free1" });
  const s2 = await svc2.createSession(buyer, { idempotencyKey: "k-free2" });
  const paid = await svc2.pay(buyer, s2.id, { idempotencyKey: "pay-free2" });
  assert.equal(paid.status, "paid");
  assert.equal(paid.accessGranted, true);
});

test("expiry and cancel are honest terminal states", async () => {
  let now = 1_000_000;
  const svc = makeSvc({ now: () => now, sessionTtlMs: 60_000 });
  await cartWith(svc);
  const s = await svc.createSession(buyer, { idempotencyKey: "k-exp" });
  now += 61_000;
  assert.equal(svc.getSession(buyer, s.id).status, "expired");
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { paymentRef: "r", idempotencyKey: "pay-exp" })), "SESSION_EXPIRED");

  const svc2 = makeSvc();
  await cartWith(svc2);
  const s2 = await svc2.createSession(buyer, { idempotencyKey: "k-cancel" });
  assert.equal((await svc2.cancelSession(buyer, s2.id)).status, "cancelled");
  assert.equal(await code(() =>
    svc2.pay(buyer, s2.id, { paymentRef: "r", idempotencyKey: "pay-cancel" })),
    "INVALID_TRANSITION");
  assert.equal(await code(() => svc2.cancelSession(buyer, s2.id)), "INVALID_TRANSITION");
});

test("audit records the flow; audit sink failure rolls back session creation", async () => {
  const svc = makeSvc();
  await cartWith(svc);
  const s = await svc.createSession(buyer, { idempotencyKey: "k-audit" });
  await svc.pay(buyer, s.id, { paymentRef: "ref-1", idempotencyKey: "pay-audit" });
  const actions = svc.listAudit(buyer, s.id).map((r) => r.action);
  assert.deepEqual(actions, [
    "checkout.session_created", "checkout.payment_verified", "checkout.paid",
  ]);
  assert.equal(svc.opsSession(ops, s.id).attempts[0].paymentRef, "ref-1");

  const svc2 = makeSvc({ auditSink: () => { throw new Error("down"); } });
  assert.equal(await code(() =>
    svc2.addToCart(buyer, { productId: "p1" })), "AUDIT_UNAVAILABLE");
  assert.equal((await svc2.getCart(buyer)).itemCount, 0); // rolled back
});

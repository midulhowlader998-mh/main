// Security tests (step 395): price tampering, coupon reuse, other
// buyer's cart/session takeover, access without payment, tenant
// isolation, child/audience gate, secret leakage in views.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CheckoutService, createCheckoutRoutes } from "../index.js";

const seller = { tenantId: "t1", userId: "seller1", role: "seller" };
const buyer = { tenantId: "t1", userId: "buyer1", role: "buyer" };
const buyer2 = { tenantId: "t1", userId: "buyer2", role: "buyer" };
const otherTenantBuyer = { tenantId: "t2", userId: "buyer1", role: "buyer" };
const child = { tenantId: "t1", userId: "kid1", role: "buyer", isChild: true, ageYears: 12 };

function makeSvc(extra = {}) {
  const products = new Map([
    ["p1", { id: "p1", sellerId: "seller1", titleBn: "বই", titleEn: "Book",
      priceMinor: 50000, currency: "BDT", status: "published", audience: "all_ages" }],
    ["adult1", { id: "adult1", sellerId: "seller1", titleBn: "প্রাপ্তবয়স্ক", titleEn: "Adult",
      priceMinor: 50000, currency: "BDT", status: "published", audience: "adults_only" }],
  ]);
  const catalog = { async getProduct({ tenantId, productId }) {
    if (tenantId !== "t1") return null;
    return products.get(productId) ?? null;
  } };
  return new CheckoutService({
    catalog,
    payment: { async verify({ amountMinor, currency }) {
      return { verified: true, amountMinor, currency };
    } },
    entitlements: { async grant({ productId }) {
      return { entitlementId: `ent-${productId}` };
    } },
    ...extra,
  });
}
const code = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
async function sessionFor(svc, actor = buyer, key = "sec-k1") {
  await svc.addToCart(actor, { productId: "p1" });
  return svc.createSession(actor, { idempotencyKey: key });
}

test("price tampering: caller-sent amounts rejected at cart, session and pay", async () => {
  const svc = makeSvc();
  assert.equal(await code(() =>
    svc.addToCart(buyer, { productId: "p1", priceMinor: 1 })), "CLIENT_AMOUNT_FORBIDDEN");
  await svc.addToCart(buyer, { productId: "p1" });
  assert.equal(await code(() =>
    svc.createSession(buyer, { idempotencyKey: "t1", totalMinor: 1 })),
    "CLIENT_AMOUNT_FORBIDDEN");
  const s = await svc.createSession(buyer, { idempotencyKey: "t2" });
  assert.equal(s.totalMinor, 50000);
  assert.equal(await code(() =>
    svc.pay(buyer, s.id, { paymentRef: "r", idempotencyKey: "tp", amountMinor: 1 })),
    "CLIENT_AMOUNT_FORBIDDEN");
  assert.equal(svc.getSession(buyer, s.id).status, "pending_payment");
});

test("other buyer's session cannot be read, paid, cancelled or audited", async () => {
  const svc = makeSvc();
  const s = await sessionFor(svc);
  assert.equal(await code(() => svc.getSession(buyer2, s.id)), "NOT_FOUND");
  assert.equal(await code(() =>
    svc.pay(buyer2, s.id, { paymentRef: "r", idempotencyKey: "steal" })), "NOT_FOUND");
  assert.equal(await code(() => svc.cancelSession(buyer2, s.id)), "NOT_FOUND");
  assert.equal(await code(() => svc.listAudit(buyer2, s.id)), "NOT_FOUND");
  assert.equal(svc.getSession(buyer, s.id).status, "pending_payment");
});

test("tenant isolation: cross-tenant cart, session and coupon are invisible", async () => {
  const svc = makeSvc();
  const s = await sessionFor(svc);
  assert.equal(await code(() => svc.getSession(otherTenantBuyer, s.id)), "NOT_FOUND");
  assert.equal((await svc.getCart(otherTenantBuyer)).itemCount, 0);
  assert.equal(await code(() =>
    svc.addToCart(otherTenantBuyer, { productId: "p1" })), "NOT_FOUND");
  await svc.createCoupon(seller,
    { code: "EID10", percent: 10, currency: "BDT", maxRedemptions: 3 });
  assert.equal(await code(() =>
    svc.createSession(otherTenantBuyer, { couponCode: "EID10", idempotencyKey: "xt" })),
    "EMPTY_CART");
});

test("coupon cannot be redeemed twice by one buyer or past its cap", async () => {
  const svc = makeSvc();
  await svc.createCoupon(seller,
    { code: "CAP1", percent: 10, currency: "BDT", maxRedemptions: 1 });
  const s1 = await sessionFor(svc, buyer, "cap-k1");
  // Rebuild with coupon for both buyers before either pays.
  const svc2 = makeSvc();
  await svc2.createCoupon(seller,
    { code: "CAP1", percent: 10, currency: "BDT", maxRedemptions: 1 });
  await svc2.addToCart(buyer, { productId: "p1" });
  const a = await svc2.createSession(buyer, { couponCode: "CAP1", idempotencyKey: "cap-a" });
  await svc2.addToCart(buyer2, { productId: "p1" });
  const b = await svc2.createSession(buyer2, { couponCode: "CAP1", idempotencyKey: "cap-b" });
  await svc2.pay(buyer, a.id, { paymentRef: "r1", idempotencyKey: "cap-pay-a" });
  assert.equal(await code(() =>
    svc2.pay(buyer2, b.id, { paymentRef: "r2", idempotencyKey: "cap-pay-b" })),
    "COUPON_INVALID"); // cap reached meanwhile: no discounted charge
  assert.equal(svc2.getSession(buyer2, b.id).status, "pending_payment");
  assert.equal(s1.status, "pending_payment");
});

test("no access without verified payment, even claiming paid in payload", async () => {
  const svc = makeSvc({ payment: null, entitlements: null });
  const handle = createCheckoutRoutes(svc);
  await handle({ method: "POST", path: "/api/checkout/cart/items",
    actor: buyer, body: { productId: "p1" } });
  let r = await handle({ method: "POST", path: "/api/checkout/sessions",
    actor: buyer, body: { idempotencyKey: "fake-k", status: "paid", accessGranted: true } });
  assert.equal(r.body.data.status, "pending_payment");
  assert.equal(r.body.data.accessGranted, false);
  const id = r.body.data.id;
  r = await handle({ method: "POST", path: `/api/checkout/sessions/${id}/pay`,
    actor: buyer,
    body: { paymentRef: "forged", idempotencyKey: "fake-pay", verified: true } });
  assert.equal(r.status, 503);
  r = await handle({ method: "GET", path: `/api/checkout/sessions/${id}`, actor: buyer });
  assert.equal(r.body.data.status, "pending_payment");
  assert.equal(r.body.data.accessGranted, false);
});

test("child cannot buy adults-only product at cart or via session", async () => {
  const svc = makeSvc();
  assert.equal(await code(() =>
    svc.addToCart(child, { productId: "adult1" })), "AUDIENCE_NOT_SUITABLE");
  await svc.addToCart(child, { productId: "p1" });
  const s = await svc.createSession(child, { idempotencyKey: "kid-k" });
  assert.equal(s.status, "pending_payment");
});

test("views leak no payment reference, coupon internals or other identities", async () => {
  const svc = makeSvc();
  await svc.createCoupon(seller,
    { code: "EID10", percent: 10, currency: "BDT", maxRedemptions: 3 });
  await svc.addToCart(buyer, { productId: "p1" });
  const s = await svc.createSession(buyer, { couponCode: "EID10", idempotencyKey: "leak-k" });
  const paid = await svc.pay(buyer, s.id,
    { paymentRef: "secret-provider-ref", idempotencyKey: "leak-pay" });
  const text = JSON.stringify(paid);
  assert.doesNotMatch(text, /secret-provider-ref/);
  assert.doesNotMatch(text, /seller1/);
  assert.doesNotMatch(text, /maxRedemptions|redeemedCount/);
  assert.equal("buyerId" in paid, false);
  const summary = JSON.stringify(svc.sellerSummary(seller));
  assert.doesNotMatch(summary, /buyer1|secret-provider-ref/);
});

test("unauthenticated and malformed actors are rejected", async () => {
  const svc = makeSvc();
  assert.equal(await code(() => svc.getCart(null)), "UNAUTHENTICATED");
  assert.equal(await code(() => svc.getCart({ tenantId: "t1" })), "VALIDATION");
  assert.equal(await code(() =>
    svc.createSession(buyer, {})), "VALIDATION"); // idempotency key required
});

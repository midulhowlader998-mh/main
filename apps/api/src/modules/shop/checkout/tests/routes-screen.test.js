// Routes + screen tests (step 393): spec paths over the real service,
// bn/en screens from server views, honest pending/failed wording,
// whitelist drops payload identity claims, 404/405 shapes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CheckoutService, createCheckoutRoutes, CHECKOUT_ROUTES } from "../index.js";

const seller = { tenantId: "t1", userId: "seller1", role: "seller" };
const buyer = { tenantId: "t1", userId: "buyer1", role: "buyer" };

function makeHandle(extra = {}) {
  const catalog = { async getProduct({ productId }) {
    if (productId !== "p1") return null;
    return { id: "p1", sellerId: "seller1", titleBn: "বই <এক>", titleEn: "Book <One>",
      priceMinor: 50000, currency: "BDT", status: "published", audience: "all_ages" };
  } };
  const svc = new CheckoutService({ catalog, ...extra });
  return { svc, handle: createCheckoutRoutes(svc) };
}

test("spec paths: cart -> session -> pay (unbound = honest 503) -> get", async () => {
  const { handle } = makeHandle();
  let r = await handle({ method: "POST", path: "/api/checkout/cart/items",
    actor: buyer, body: { productId: "p1" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.subtotalMinor, 50000);
  r = await handle({ method: "POST", path: "/api/checkout/sessions",
    actor: buyer, body: { idempotencyKey: "route-k1" } });
  assert.equal(r.status, 201);
  const id = r.body.data.id;
  assert.equal(r.body.data.totalMinor, 50000);
  r = await handle({ method: "POST", path: `/api/checkout/sessions/${id}/pay`,
    actor: buyer, body: { paymentRef: "ref-1", idempotencyKey: "route-pay1" } });
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, "ENTITLEMENT_PORT_UNBOUND");
  assert.ok(r.body.error.message.bn.length > 0);
  assert.ok(r.body.error.message.en.length > 0);
  r = await handle({ method: "GET", path: `/api/checkout/sessions/${id}`, actor: buyer });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, "pending_payment");
  assert.equal(r.body.data.accessGranted, false);
});

test("screens render server amounts bn/en, escaped, pending never reads as success", async () => {
  const { handle } = makeHandle();
  await handle({ method: "POST", path: "/api/checkout/cart/items",
    actor: buyer, body: { productId: "p1" } });
  let r = await handle({ method: "GET", path: "/api/checkout/cart/screen",
    actor: buyer, query: { locale: "bn" } });
  assert.match(r.body.html, /ঝুড়ি/);
  assert.match(r.body.html, /50000 BDT/);
  assert.match(r.body.html, /বই &lt;এক&gt;/);
  assert.doesNotMatch(r.body.html, /<এক>/);
  r = await handle({ method: "POST", path: "/api/checkout/sessions",
    actor: buyer, body: { idempotencyKey: "screen-k1" } });
  const id = r.body.data.id;
  await handle({ method: "POST", path: `/api/checkout/sessions/${id}/pay`,
    actor: buyer, body: { paymentRef: "ref-1", idempotencyKey: "screen-pay1" } });
  r = await handle({ method: "GET", path: `/api/checkout/sessions/${id}/screen`,
    actor: buyer, query: { locale: "en" } });
  assert.match(r.body.html, /Payment due/);
  assert.match(r.body.html, /did not go through/); // failed-payment message
  assert.match(r.body.html, /Try again/);
  assert.doesNotMatch(r.body.html, /Payment complete/);
  assert.doesNotMatch(r.body.html, /ref-1/);
  r = await handle({ method: "GET", path: `/api/checkout/sessions/${id}/screen`,
    actor: buyer, query: { locale: "bn" } });
  assert.match(r.body.html, /পরিশোধ বাকি/);
  assert.match(r.body.html, /আবার চেষ্টা করুন/);
});

test("empty cart screen and empty-cart session error are honest", async () => {
  const { handle } = makeHandle();
  let r = await handle({ method: "GET", path: "/api/checkout/cart/screen", actor: buyer });
  assert.match(r.body.html, /ঝুড়ি খালি/);
  r = await handle({ method: "POST", path: "/api/checkout/sessions",
    actor: buyer, body: { idempotencyKey: "empty-k1" } });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, "EMPTY_CART");
});

test("payload identity/amount claims are dropped or rejected, never trusted", async () => {
  const { handle } = makeHandle();
  let r = await handle({ method: "POST", path: "/api/checkout/cart/items",
    actor: buyer,
    body: { productId: "p1", tenantId: "t2", buyerId: "seller1", role: "owner", status: "paid" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.subtotalMinor, 50000);
  r = await handle({ method: "POST", path: "/api/checkout/sessions",
    actor: buyer, body: { idempotencyKey: "spoof-k1", totalMinor: 1 } });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, "CLIENT_AMOUNT_FORBIDDEN");
  r = await handle({ method: "POST", path: "/api/checkout/cart/items",
    actor: buyer, body: { productId: "p1", shippingAddress: "Dhaka" } });
  assert.equal(r.body.error.code, "PHYSICAL_GOODS_FORBIDDEN");
});

test("coupon route, seller summary route, 404 and 405", async () => {
  const { handle } = makeHandle();
  let r = await handle({ method: "POST", path: "/api/checkout/coupons",
    actor: seller,
    body: { code: "EID10", percent: 10, currency: "BDT", maxRedemptions: 3 } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.code, "EID10");
  r = await handle({ method: "GET", path: "/api/checkout/seller/summary", actor: seller });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.paidSessions, 0);
  r = await handle({ method: "GET", path: "/api/checkout/nope", actor: buyer });
  assert.equal(r.status, 404);
  r = await handle({ method: "DELETE", path: "/api/checkout/sessions", actor: buyer });
  assert.equal(r.status, 405);
  assert.ok(CHECKOUT_ROUTES.includes("POST /api/checkout/sessions"));
  assert.ok(CHECKOUT_ROUTES.includes("POST /api/checkout/sessions/{id}/pay"));
  assert.ok(CHECKOUT_ROUTES.includes("GET /api/checkout/sessions/{id}"));
});

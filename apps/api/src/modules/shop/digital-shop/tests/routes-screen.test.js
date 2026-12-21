// Step 383: screen/API agreement, bn/en, honest states over HTTP shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DigitalShopService } from "../service.js";
import { createDigitalShopRoutes, DIGITAL_SHOP_ROUTES } from "../routes.js";
import { screenForStorefront } from "../screen.js";

const seller = { tenantId: "t1", accountId: "seller1" };
const buyer = { tenantId: "t1", accountId: "buyer1" };
const reviewer = { tenantId: "t1", accountId: "rev1" };
const can = (id) => id === "rev1";

async function setup() {
  const svc = new DigitalShopService({ can });
  const handle = createDigitalShopRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/store", actor: seller,
    body: { slug: "dokan", nameBn: "দোকান", nameEn: "Shop", ownerId: "attacker", tenantId: "tX" } });
  const storeId = created.body.data.id;
  await handle({ method: "POST", path: "/api/store/seller-verification", actor: reviewer,
    body: { storeId, decision: "verified" } });
  await handle({ method: "POST", path: "/api/store/open", actor: seller, body: { storeId } });
  return { svc, handle, storeId, created };
}

test("route table carries the four spec paths", () => {
  for (const r of ["GET /api/store", "GET /api/store/categories",
    "GET /api/store/listings", "PUT /api/store/settings"])
    assert.ok(DIGITAL_SHOP_ROUTES.includes(r), r);
});

test("body ownerId/tenantId are ignored; actor comes from session", async () => {
  const { created } = await setup();
  assert.equal(created.status, 201);
  assert.equal(created.body.data.ownerId, "seller1");
  assert.equal(created.body.data.tenantId, "t1");
});

test("full HTTP flow to published listing; screen count matches API count", async () => {
  const { handle, storeId } = await setup();
  const l = await handle({ method: "POST", path: "/api/store/listings", actor: seller,
    body: { storeId, kind: "plugin", titleBn: "প্লাগইন", titleEn: "Plugin",
      priceMinor: 1000, assetRef: "secret-asset" } });
  const id = l.body.data.id;
  await handle({ method: "POST", path: `/api/store/listings/${id}/submit-review`, actor: seller, body: {} });
  await handle({ method: "POST", path: `/api/store/listings/${id}/review`, actor: reviewer,
    body: { decision: "approved" } });
  await handle({ method: "POST", path: `/api/store/listings/${id}/publish`, actor: seller, body: {} });
  const api = await handle({ method: "GET", path: "/api/store/listings", actor: buyer,
    query: { slug: "dokan" } });
  assert.equal(api.body.data.total, 1);
  assert.ok(!JSON.stringify(api.body).includes("secret-asset"));
  const screen = await handle({ method: "GET", path: "/api/store/screen", actor: buyer,
    query: { slug: "dokan", locale: "bn" } });
  assert.ok(screen.body.html.includes("(1)"));
  assert.ok(screen.body.html.includes("প্লাগইন"));
  assert.ok(!screen.body.html.includes("secret-asset"));
  const en = await handle({ method: "GET", path: "/api/store/screen", actor: buyer,
    query: { slug: "dokan", locale: "en" } });
  assert.ok(en.body.html.includes("Plugin"));
  assert.ok(en.body.html.includes("Categories"));
});

test("empty open shop screen is honest in bn and en; no sales claims", async () => {
  const { handle } = await setup();
  const bn = await handle({ method: "GET", path: "/api/store/screen", actor: buyer,
    query: { slug: "dokan" } });
  assert.ok(bn.body.html.includes("এখনো কোনো পণ্য প্রকাশ হয়নি"));
  assert.ok(bn.body.html.includes("(0)"));
  const en = await handle({ method: "GET", path: "/api/store/screen", actor: buyer,
    query: { slug: "dokan", locale: "en" } });
  assert.ok(en.body.html.includes("No products have been published"));
  for (const html of [bn.body.html, en.body.html])
    assert.ok(!/revenue|sales|আয়|বিক্রি হয়েছে|customers/i.test(html));
});

test("closed shop and pending-payment states render as text; XSS escaped", () => {
  const html = screenForStorefront({
    store: { nameBn: "<script>alert(1)</script>", nameEn: "X", status: "closed" },
    categories: [], listings: [], total: 0,
    intent: { status: "pending_payment" },
  }, "bn");
  assert.ok(html.includes("দোকানটি এখন বন্ধ আছে"));
  assert.ok(html.includes("পরিশোধ অপেক্ষমাণ"));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("errors carry status + bn/en; unknown route 404; unbound confirm 503", async () => {
  const { handle, storeId } = await setup();
  const l = await handle({ method: "POST", path: "/api/store/listings", actor: seller,
    body: { storeId, kind: "service", titleBn: "সেবা", titleEn: "Service", priceMinor: 500 } });
  const id = l.body.data.id;
  await handle({ method: "POST", path: `/api/store/listings/${id}/submit-review`, actor: seller, body: {} });
  await handle({ method: "POST", path: `/api/store/listings/${id}/review`, actor: reviewer,
    body: { decision: "approved" } });
  await handle({ method: "POST", path: `/api/store/listings/${id}/publish`, actor: seller, body: {} });
  const intent = await handle({ method: "POST", path: "/api/store/purchase-intents", actor: buyer,
    body: { listingId: id, idempotencyKey: "http-key-0001" } });
  assert.equal(intent.body.data.status, "pending_payment");
  const confirm = await handle({ method: "POST",
    path: `/api/store/purchase-intents/${intent.body.data.id}/confirm`, actor: buyer,
    body: { paymentRef: "p1" } });
  assert.equal(confirm.status, 503);
  assert.equal(confirm.body.error.code, "PAYMENT_PORT_UNBOUND");
  assert.ok(confirm.body.error.messageBn.length > 0);
  const missing = await handle({ method: "GET", path: "/api/store/unknown", actor: buyer, query: {} });
  assert.equal(missing.status, 404);
  const noActor = await handle({ method: "GET", path: "/api/store", actor: null, query: { slug: "dokan" } });
  assert.equal(noActor.status, 401);
});

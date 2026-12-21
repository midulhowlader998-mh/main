// Step 385: abuse attempts — fake shop, other seller's settings, physical
// goods injection, tenant isolation, self-review, privilege minting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DigitalShopService } from "../service.js";
import { createDigitalShopRoutes } from "../routes.js";

const seller = { tenantId: "t1", accountId: "seller1" };
const otherSeller = { tenantId: "t1", accountId: "seller2" };
const buyer = { tenantId: "t1", accountId: "buyer1" };
const reviewer = { tenantId: "t1", accountId: "rev1" };
const foreign = { tenantId: "t2", accountId: "seller1" }; // same id, other tenant
const can = (id) => id === "rev1";
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

function setup(opts = {}) {
  const svc = new DigitalShopService({ can, ...opts });
  const store = svc.createStore(seller, { slug: "dokan", nameBn: "দোকান", nameEn: "Shop" });
  svc.decideSellerVerification(reviewer, { storeId: store.id, decision: "verified" });
  svc.openStore(seller, { storeId: store.id });
  const l = svc.createListing(seller, { storeId: store.id, kind: "course",
    titleBn: "কোর্স", titleEn: "Course", priceMinor: 100, assetRef: "private-asset" });
  svc.submitForReview(seller, { listingId: l.id });
  svc.reviewListing(reviewer, { listingId: l.id, decision: "approved" });
  svc.publishListing(seller, { listingId: l.id });
  return { svc, store, listing: l };
}

test("other seller cannot change settings, categories, listings, or close the shop", () => {
  const { svc, store, listing } = setup();
  assert.equal(code(() => svc.updateSettings(otherSeller, { storeId: store.id, nameEn: "Hacked" })), "NOT_FOUND");
  assert.equal(code(() => svc.getSettings(otherSeller, { storeId: store.id })), "NOT_FOUND");
  assert.equal(code(() => svc.createCategory(otherSeller,
    { storeId: store.id, slug: "x-cat", nameBn: "x", nameEn: "x" })), "NOT_FOUND");
  assert.equal(code(() => svc.createListing(otherSeller, { storeId: store.id, kind: "book",
    titleBn: "বই", titleEn: "Book", priceMinor: 1, assetRef: "a" })), "NOT_FOUND");
  assert.equal(code(() => svc.pauseListing(otherSeller, { listingId: listing.id })), "NOT_FOUND");
  assert.equal(code(() => svc.closeStore(otherSeller, { storeId: store.id })), "NOT_FOUND");
  assert.equal(svc.getStorefront(buyer, { storeSlug: "dokan" }).nameEn, "Shop");
});

test("tenant isolation: same slug/id in another tenant sees nothing", () => {
  const { svc, store, listing } = setup();
  assert.equal(code(() => svc.getStorefront(foreign, { storeSlug: "dokan" })), "NOT_FOUND");
  assert.equal(code(() => svc.listListings(foreign, { storeSlug: "dokan" })), "NOT_FOUND");
  assert.equal(code(() => svc.updateSettings(foreign, { storeId: store.id, nameEn: "X" })), "NOT_FOUND");
  assert.equal(code(() => svc.createPurchaseIntent(foreign,
    { listingId: listing.id, idempotencyKey: "foreign-key-1" })), "NOT_FOUND");
  // Same slug is free in the other tenant (isolation, not global lock).
  const own = svc.createStore(foreign, { slug: "dokan", nameBn: "অন্য", nameEn: "Other" });
  assert.equal(own.tenantId, "t2");
});

test("physical goods injection is rejected loudly at every entry point", async () => {
  const { svc, store } = setup();
  for (const field of ["weightGrams", "shippingAddress", "stock", "courier", "inventoryLocation"]) {
    assert.equal(code(() => svc.createListing(seller, { storeId: store.id, kind: "book",
      titleBn: "বই", titleEn: "Book", priceMinor: 1, assetRef: "a", [field]: "x" })),
      "PHYSICAL_GOODS_FORBIDDEN", field);
  }
  assert.equal(code(() => svc.createStore(otherSeller,
    { slug: "phys", nameBn: "শারীরিক", nameEn: "Phys", shippingAddress: "Dhaka" })),
    "PHYSICAL_GOODS_FORBIDDEN");
  const handle = createDigitalShopRoutes(svc);
  const res = await handle({ method: "POST", path: "/api/store/listings", actor: seller,
    body: { storeId: store.id, kind: "book", titleBn: "বই", titleEn: "Book",
      priceMinor: 1, assetRef: "a", weightGrams: 500 } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "PHYSICAL_GOODS_FORBIDDEN");
});

test("fake shop / self-verification / self-review are blocked", () => {
  const svc = new DigitalShopService({ can });
  const store = svc.createStore(seller, { slug: "fake", nameBn: "ভুয়া", nameEn: "Fake" });
  // Seller cannot verify themself, even claiming reviewer powers in body.
  assert.equal(code(() => svc.decideSellerVerification(seller,
    { storeId: store.id, decision: "verified" })), "FORBIDDEN");
  assert.equal(code(() => svc.openStore(seller, { storeId: store.id })), "SELLER_NOT_VERIFIED");
  // A reviewer who is also the seller is still blocked (can() grants rev1 only,
  // so also prove the explicit guard with a can() that grants the seller).
  const svc2 = new DigitalShopService({ can: () => true });
  const s2 = svc2.createStore(seller, { slug: "fake2", nameBn: "ভুয়া", nameEn: "Fake" });
  assert.equal(code(() => svc2.decideSellerVerification(seller,
    { storeId: s2.id, decision: "verified" })), "SELF_REVIEW_FORBIDDEN");
  const l = svc2.createListing(seller, { storeId: s2.id, kind: "book",
    titleBn: "বই", titleEn: "Book", priceMinor: 1, assetRef: "a" });
  svc2.submitForReview(seller, { listingId: l.id });
  assert.equal(code(() => svc2.reviewListing(seller,
    { listingId: l.id, decision: "approved" })), "SELF_REVIEW_FORBIDDEN");
});

test("default can() denies reviewer powers (mounting unwired mints nobody)", () => {
  const svc = new DigitalShopService(); // no can injected
  const store = svc.createStore(seller, { slug: "deny", nameBn: "বন্ধ", nameEn: "Deny" });
  assert.equal(code(() => svc.decideSellerVerification(reviewer,
    { storeId: store.id, decision: "verified" })), "FORBIDDEN");
  assert.equal(code(() => svc.listAudit(reviewer)), "FORBIDDEN");
});

test("public views leak no assetRef, owner, reviewer, or verification detail", () => {
  const { svc } = setup();
  const pub = JSON.stringify([
    svc.getStorefront(buyer, { storeSlug: "dokan" }),
    svc.listListings(buyer, { storeSlug: "dokan" }),
    svc.listCategories(buyer, { storeSlug: "dokan" }),
  ]);
  for (const leak of ["private-asset", "seller1", "rev1", "sellerVerification", "assetRef"])
    assert.ok(!pub.includes(leak), leak);
});

test("buyer cannot confirm another buyer's intent; suspended store sells nothing", async () => {
  const { svc, store, listing } = setup();
  const intent = svc.createPurchaseIntent(buyer, { listingId: listing.id, idempotencyKey: "sec-key-0001" });
  await assert.rejects(
    svc.confirmPurchaseIntent(otherSeller, { intentId: intent.id, paymentRef: "p" }),
    (e) => e.code === "NOT_FOUND");
  assert.equal(code(() => svc.cancelPurchaseIntent(otherSeller, { intentId: intent.id })), "NOT_FOUND");
  svc.suspendStore(reviewer, { storeId: store.id, reason: "অভিযোগ যাচাই" });
  assert.equal(svc.listListings(buyer, { storeSlug: "dokan" }).total, 0);
  assert.equal(code(() => svc.createPurchaseIntent(buyer,
    { listingId: listing.id, idempotencyKey: "sec-key-0002" })), "STORE_NOT_OPEN");
});

test("no sales/revenue/rating field exists in service output", () => {
  const { svc } = setup();
  const all = JSON.stringify([
    svc.getStorefront(seller, { storeSlug: "dokan" }),
    svc.listListings(buyer, { storeSlug: "dokan" }),
    svc.listOwnListings(seller, { storeId: svc.getStorefront(seller, { storeSlug: "dokan" }).id }),
  ]);
  assert.ok(!/salesCount|revenue|rating|customers|totalSold/i.test(all));
});

test("migration: tenant RLS forced, digital kinds only, no physical/sales columns, down drops all", () => {
  const up = readFileSync(new URL("../migrations/0001_digital_shop.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_digital_shop.down.sql", import.meta.url), "utf8");
  const tables = ["digital_shop_stores", "digital_shop_store_settings", "digital_shop_categories",
    "digital_shop_listings", "digital_shop_purchase_intents", "digital_shop_audit"];
  for (const t of tables) {
    assert.ok(up.includes(`CREATE TABLE ${t}`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(up.includes("ENABLE ROW LEVEL SECURITY"));
  assert.ok(up.includes("FORCE ROW LEVEL SECURITY"));
  assert.ok(up.includes("current_setting(''app.tenant_id'', true)"));
  assert.ok(up.includes("'course','book','template','plugin','service'"));
  assert.ok(up.includes("status <> 'open' OR seller_verification = 'verified'"));
  assert.ok(up.includes("reviewed_by <> seller_id"));
  const columns = up.replace(/--.*$/gm, "");
  for (const banned of ["weight", "shipping", "stock", "courier", "revenue", "sales_count", "rating"])
    assert.ok(!new RegExp(`\\b${banned}`, "i").test(columns), banned);
});

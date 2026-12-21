// Steps 381-384: core flow + edge states.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DigitalShopService } from "../service.js";

const seller = { tenantId: "t1", accountId: "seller1" };
const buyer = { tenantId: "t1", accountId: "buyer1" };
const reviewer = { tenantId: "t1", accountId: "rev1" };
const can = (id, code) => id === "rev1" &&
  ["shop.seller.verify", "shop.listing.review", "shop.store.suspend", "shop.audit.read"].includes(code);
const mk = (opts = {}) => new DigitalShopService({ can, ...opts });

function openShop(svc) {
  const store = svc.createStore(seller, { slug: "amar-dokan", nameBn: "আমার দোকান", nameEn: "My Shop" });
  svc.decideSellerVerification(reviewer, { storeId: store.id, decision: "verified" });
  svc.openStore(seller, { storeId: store.id });
  return store;
}
function published(svc, store, extra = {}) {
  const l = svc.createListing(seller, { storeId: store.id, kind: "course",
    titleBn: "বাংলা কোর্স", titleEn: "Bangla Course", priceMinor: 50000,
    assetRef: "private/asset-1", ...extra });
  svc.submitForReview(seller, { listingId: l.id });
  svc.reviewListing(reviewer, { listingId: l.id, decision: "approved" });
  return svc.publishListing(seller, { listingId: l.id });
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("new store is draft+unverified, empty storefront is honest zero", () => {
  const svc = mk();
  const store = svc.createStore(seller, { slug: "notun", nameBn: "নতুন", nameEn: "New" });
  assert.equal(store.status, "draft");
  assert.equal(store.sellerVerification, "unverified");
  const view = svc.getStorefront(buyer, { storeSlug: "notun" });
  assert.equal(view.publishedListingCount, 0);
  assert.equal(view.sellerVerification, undefined); // not leaked to buyers
  assert.deepEqual(svc.listListings(buyer, { storeSlug: "notun" }),
    { storeStatus: "draft", total: 0, listings: [] });
});

test("unverified seller cannot open or publish (verification gate)", () => {
  const svc = mk();
  const store = svc.createStore(seller, { slug: "gate", nameBn: "দরজা", nameEn: "Gate" });
  assert.equal(code(() => svc.openStore(seller, { storeId: store.id })), "SELLER_NOT_VERIFIED");
  const l = svc.createListing(seller, { storeId: store.id, kind: "book",
    titleBn: "বই", titleEn: "Book", priceMinor: 100, assetRef: "a" });
  svc.submitForReview(seller, { listingId: l.id });
  svc.reviewListing(reviewer, { listingId: l.id, decision: "approved" });
  assert.equal(code(() => svc.publishListing(seller, { listingId: l.id })), "SELLER_NOT_VERIFIED");
});

test("full flow: verify -> open -> category -> review -> publish -> browse/search", () => {
  const svc = mk();
  const store = openShop(svc);
  const cat = svc.createCategory(seller, { storeId: store.id, slug: "courses",
    nameBn: "কোর্স", nameEn: "Courses" });
  const l = published(svc, store, { categoryId: cat.id });
  assert.equal(l.status, "published");
  const all = svc.listListings(buyer, { storeSlug: "amar-dokan" });
  assert.equal(all.total, 1);
  assert.equal(all.listings[0].assetRef, undefined);
  assert.equal(all.listings[0].sellerId, undefined);
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan", categorySlug: "courses" }).total, 1);
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan", query: "bangla" }).total, 1);
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan", query: "বাংলা" }).total, 1);
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan", kind: "book" }).total, 0);
  const cats = svc.listCategories(buyer, { storeSlug: "amar-dokan" });
  assert.equal(cats.categories[0].listingCount, 1);
});

test("empty category and unknown category give honest empty, no fake products", () => {
  const svc = mk();
  const store = openShop(svc);
  svc.createCategory(seller, { storeId: store.id, slug: "empty-cat", nameBn: "খালি", nameEn: "Empty" });
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan", categorySlug: "empty-cat" }).total, 0);
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan", categorySlug: "nope" }).total, 0);
  assert.equal(svc.listCategories(buyer, { storeSlug: "amar-dokan" }).categories[0].listingCount, 0);
});

test("review gate: draft cannot publish, rejection needs reason, resubmit works", () => {
  const svc = mk();
  const store = openShop(svc);
  const l = svc.createListing(seller, { storeId: store.id, kind: "template",
    titleBn: "টেমপ্লেট", titleEn: "Template", priceMinor: 0, assetRef: "a" });
  assert.equal(code(() => svc.publishListing(seller, { listingId: l.id })), "INVALID_STATE");
  svc.submitForReview(seller, { listingId: l.id });
  assert.equal(code(() => svc.reviewListing(reviewer,
    { listingId: l.id, decision: "rejected" })), "REASON_REQUIRED");
  const rej = svc.reviewListing(reviewer, { listingId: l.id, decision: "rejected", reason: "বিবরণ নেই" });
  assert.equal(rej.status, "rejected");
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan" }).total, 0);
  svc.submitForReview(seller, { listingId: l.id });
  svc.reviewListing(reviewer, { listingId: l.id, decision: "approved" });
  assert.equal(svc.publishListing(seller, { listingId: l.id }).status, "published");
});

test("closed store hides listings and blocks purchase; reopen restores", () => {
  const svc = mk();
  const store = openShop(svc);
  const l = published(svc, store);
  svc.closeStore(seller, { storeId: store.id });
  assert.deepEqual(svc.listListings(buyer, { storeSlug: "amar-dokan" }),
    { storeStatus: "closed", total: 0, listings: [] });
  assert.equal(code(() => svc.createPurchaseIntent(buyer,
    { listingId: l.id, idempotencyKey: "key-closed-1" })), "STORE_NOT_OPEN");
  svc.openStore(seller, { storeId: store.id });
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan" }).total, 1);
});

test("purchase intent: unbound ports stay pending_payment, nothing granted", async () => {
  const svc = mk(); // no ports bound
  const store = openShop(svc);
  const l = published(svc, store);
  const intent = svc.createPurchaseIntent(buyer, { listingId: l.id, idempotencyKey: "key-0001-abcd" });
  assert.equal(intent.status, "pending_payment");
  assert.equal(intent.amountMinor, 50000);
  await assert.rejects(svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "x" }),
    (e) => e.code === "PAYMENT_PORT_UNBOUND");
  const again = svc.createPurchaseIntent(buyer, { listingId: l.id, idempotencyKey: "key-0001-abcd" });
  assert.equal(again.id, intent.id); // idempotent
  assert.equal(again.status, "pending_payment");
  assert.equal(again.entitlementId, null);
});

test("entitlement port unbound alone also keeps pending_payment", async () => {
  const svc = mk({ paymentPort: { verify: async () => ({ verified: true, amountMinor: 50000, currency: "BDT" }) } });
  const store = openShop(svc);
  const l = published(svc, store);
  const intent = svc.createPurchaseIntent(buyer, { listingId: l.id, idempotencyKey: "key-0002-abcd" });
  await assert.rejects(svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" }),
    (e) => e.code === "ENTITLEMENT_PORT_UNBOUND");
});

test("bound ports: exact amount completes; mismatch/unverified change nothing", async () => {
  let verdict = { verified: true, amountMinor: 49999, currency: "BDT" };
  const svc = mk({
    paymentPort: { verify: async () => verdict },
    entitlementPort: { grant: async () => ({ entitlementId: "ent_1" }) },
  });
  const store = openShop(svc);
  const l = published(svc, store);
  const intent = svc.createPurchaseIntent(buyer, { listingId: l.id, idempotencyKey: "key-0003-abcd" });
  await assert.rejects(svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" }),
    (e) => e.code === "AMOUNT_MISMATCH");
  verdict = { verified: false };
  await assert.rejects(svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" }),
    (e) => e.code === "PAYMENT_NOT_VERIFIED");
  verdict = { verified: true, amountMinor: 50000, currency: "BDT" };
  const done = await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  assert.equal(done.status, "completed");
  assert.equal(done.entitlementId, "ent_1");
  const again = await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  assert.equal(again.status, "completed"); // idempotent confirm
});

test("idempotency conflict, self-purchase, cancel rules", () => {
  const svc = mk();
  const store = openShop(svc);
  const a = published(svc, store);
  const b = published(svc, store, { titleEn: "Other", titleBn: "অন্য" });
  svc.createPurchaseIntent(buyer, { listingId: a.id, idempotencyKey: "key-0004-abcd" });
  assert.equal(code(() => svc.createPurchaseIntent(buyer,
    { listingId: b.id, idempotencyKey: "key-0004-abcd" })), "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => svc.createPurchaseIntent(seller,
    { listingId: a.id, idempotencyKey: "key-0005-abcd" })), "SELF_PURCHASE_FORBIDDEN");
  const intent = svc.createPurchaseIntent(buyer, { listingId: b.id, idempotencyKey: "key-0006-abcd" });
  assert.equal(svc.cancelPurchaseIntent(buyer, { intentId: intent.id }).status, "cancelled");
  assert.equal(code(() => svc.cancelPurchaseIntent(buyer, { intentId: intent.id })), "INVALID_STATE");
});

test("validation: physical kind/fields, float price, currency mismatch, slug rules", () => {
  const svc = mk();
  const store = openShop(svc);
  assert.equal(code(() => svc.createListing(seller, { storeId: store.id, kind: "physical",
    titleBn: "x", titleEn: "x", priceMinor: 1, assetRef: "a" })), "VALIDATION");
  assert.equal(code(() => svc.createListing(seller, { storeId: store.id, kind: "book",
    titleBn: "বই", titleEn: "Book", priceMinor: 10.5, assetRef: "a" })), "VALIDATION");
  assert.equal(code(() => svc.createListing(seller, { storeId: store.id, kind: "book",
    titleBn: "বই", titleEn: "Book", priceMinor: -1, assetRef: "a" })), "VALIDATION");
  assert.equal(code(() => svc.createListing(seller, { storeId: store.id, kind: "book",
    titleBn: "বই", titleEn: "Book", priceMinor: 100, currency: "USD", assetRef: "a" })), "VALIDATION");
  assert.equal(code(() => svc.createStore(seller,
    { slug: "amar-dokan", nameBn: "আবার", nameEn: "Again" })), "SLUG_TAKEN");
  assert.equal(code(() => svc.createStore(seller,
    { slug: "Bad Slug!", nameBn: "খারাপ", nameEn: "Bad" })), "VALIDATION");
});

test("settings update by owner; bn/en names; pagination and sort", () => {
  const svc = mk();
  const store = openShop(svc);
  const { settings } = svc.updateSettings(seller, { storeId: store.id,
    defaultLocale: "en", supportEmail: "help@example.com", refundPolicyBn: "৭ দিন" });
  assert.equal(settings.defaultLocale, "en");
  assert.equal(code(() => svc.updateSettings(seller,
    { storeId: store.id, supportEmail: "not-an-email" })), "VALIDATION");
  published(svc, store, { titleEn: "Bravo", priceMinor: 200 });
  published(svc, store, { titleEn: "Alpha", priceMinor: 100 });
  const page = svc.listListings(buyer, { storeSlug: "amar-dokan", sort: "price_asc", limit: 1, offset: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.listings[0].titleEn, "Bravo");
  assert.equal(code(() => svc.listListings(buyer, { storeSlug: "amar-dokan", limit: 0 })), "VALIDATION");
  assert.equal(code(() => svc.listListings(buyer, { storeSlug: "amar-dokan", sort: "popular" })), "VALIDATION");
});

test("pause removes from public list; republish from paused works", () => {
  const svc = mk();
  const store = openShop(svc);
  const l = published(svc, store);
  svc.pauseListing(seller, { listingId: l.id });
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan" }).total, 0);
  svc.publishListing(seller, { listingId: l.id });
  assert.equal(svc.listListings(buyer, { storeSlug: "amar-dokan" }).total, 1);
});

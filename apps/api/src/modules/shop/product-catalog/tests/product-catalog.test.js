// QA tests (steps 386-389): main flow, publish gate, price honesty,
// edge cases, screen/API agreement, bn/en.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProductCatalogService, createProductCatalogRoutes,
  screenForProduct, screenForProducts } from "../index.js";

const seller = { tenantId: "t1", userId: "seller1", role: "seller" };
const seller2 = { tenantId: "t1", userId: "seller2", role: "seller" };
const reviewer = { tenantId: "t1", userId: "rev1", role: "product_reviewer" };
const admin = { tenantId: "t1", userId: "admin1", role: "institution_admin" };
const buyer = { tenantId: "t1", userId: "buyer1", role: "buyer" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };
const SHA = "a".repeat(64);

let n = 0;
function draft(svc, over = {}) {
  n += 1;
  return svc.createProduct(seller, {
    slug: `prod-${n}`, titleBn: `পণ্য ${n}`, titleEn: `Product ${n}`,
    descriptionBn: "বিবরণ", descriptionEn: "Description",
    kind: "template", priceMinor: 50000, currency: "BDT",
    licenceTermsBn: "ব্যক্তিগত ব্যবহার", licenceTermsEn: "Personal use",
    audience: "all_ages", rightsBasis: "own_work",
    rightsStatement: "নিজের তৈরি", ...over,
  });
}
function withAsset(svc, p, over = {}) {
  return svc.addAsset(seller, p.id, {
    assetRef: `files/asset-${p.id}`, fileName: "tpl.zip",
    mimeType: "application/zip", sizeBytes: 12345,
    checksumSha256: SHA, ...over,
  });
}
function published(svc, over = {}) {
  const p = draft(svc, over);
  withAsset(svc, p);
  svc.submitForReview(seller, p.id);
  return svc.reviewProduct(reviewer, p.id, { decision: "approve" });
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};

test("main flow: create -> asset -> submit -> non-owner approve -> published", () => {
  const svc = new ProductCatalogService();
  const p = published(svc);
  assert.equal(p.status, "published");
  assert.equal(p.assetCount, 1);
  const seen = svc.getBySlug(buyer, p.slug);
  assert.equal(seen.priceMinor, 50000);
  assert.equal(seen.assetRef, undefined);
  assert.equal(seen.rightsStatement, undefined);
  assert.equal(seen.salesCount, undefined);
  assert.equal(svc.listVersions(seller, p.id).length, 1);
  assert.equal(svc.listReviews(seller, p.id)[0].decision, "approve");
});

test("publish gate: no asset / no rights / licensed without ref / no terms", () => {
  const svc = new ProductCatalogService();
  const bare = draft(svc);
  assert.equal(code(() => svc.submitForReview(seller, bare.id)), "PUBLISH_GATE_FAILED");
  const noRights = draft(svc, { rightsBasis: null, rightsStatement: null });
  withAsset(svc, noRights);
  assert.equal(code(() => svc.submitForReview(seller, noRights.id)), "PUBLISH_GATE_FAILED");
  const licensed = draft(svc, { rightsBasis: "licensed" });
  withAsset(svc, licensed);
  assert.equal(code(() => svc.submitForReview(seller, licensed.id)), "PUBLISH_GATE_FAILED");
  svc.updateProduct(seller, licensed.id, { licenceRef: "licences/lic-1" });
  assert.equal(svc.submitForReview(seller, licensed.id).status, "in_review");
  const noTerms = draft(svc, { licenceTermsBn: null, licenceTermsEn: null, audience: null });
  withAsset(svc, noTerms);
  assert.equal(code(() => svc.submitForReview(seller, noTerms.id)), "PUBLISH_GATE_FAILED");
});

test("self-review forbidden even for admin owner; reject needs reason, back to draft", () => {
  const svc = new ProductCatalogService();
  const own = svc.createProduct(admin, {
    slug: "admin-prod", titleBn: "প্রশাসকের পণ্য", titleEn: "Admin Product",
    descriptionBn: "বি", descriptionEn: "D", kind: "document",
    priceMinor: 100, licenceTermsBn: "শ", licenceTermsEn: "T",
    audience: "all_ages", rightsBasis: "own_work", rightsStatement: "নিজের",
  });
  svc.addAsset(admin, own.id, { assetRef: "files/admin-1", fileName: "a.pdf",
    mimeType: "application/pdf", sizeBytes: 10, checksumSha256: SHA });
  svc.submitForReview(admin, own.id);
  assert.equal(code(() => svc.reviewProduct(admin, own.id, { decision: "approve" })),
    "SELF_REVIEW_FORBIDDEN");
  const p = draft(svc); withAsset(svc, p); svc.submitForReview(seller, p.id);
  assert.equal(code(() => svc.reviewProduct(reviewer, p.id, { decision: "reject" })),
    "REASON_REQUIRED");
  assert.equal(svc.reviewProduct(reviewer, p.id,
    { decision: "reject", reason: "অধিকার অস্পষ্ট" }).status, "draft");
  assert.equal(code(() => svc.reviewProduct(buyer, p.id, { decision: "approve" })),
    "FORBIDDEN");
});

test("price: zero needs isFree, negative/float rejected, history append-only", () => {
  const svc = new ProductCatalogService();
  assert.equal(code(() => draft(svc, { priceMinor: 0 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { priceMinor: -1 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { priceMinor: 10.5 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { priceMinor: 100, isFree: true })), "VALIDATION");
  const free = published(svc, { priceMinor: 0, isFree: true });
  assert.equal(svc.quote(buyer, free.id).isFree, true);
  const p = published(svc);
  svc.setPrice(seller, p.id, { priceMinor: 40000 });
  assert.equal(svc.quote(buyer, p.id).priceMinor, 40000);
  const history = svc.listPrices(seller, p.id);
  assert.deepEqual(history.map((h) => h.priceMinor), [50000, 40000]);
  assert.equal(code(() => svc.setPrice(seller, p.id,
    { priceMinor: 1, compareAtMinor: 99999 })), "VALIDATION");
});

test("duplicate slug, same-owner duplicate title, other seller same title ok", () => {
  const svc = new ProductCatalogService();
  const p = draft(svc);
  assert.equal(code(() => draft(svc, { slug: p.slug, titleBn: "অন্য", titleEn: "Other" })),
    "DUPLICATE_SLUG");
  assert.equal(code(() => draft(svc, { titleBn: p.titleBn, titleEn: "Different" })),
    "DUPLICATE_TITLE");
  const other = svc.createProduct(seller2, {
    slug: "other-seller-prod", titleBn: p.titleBn, titleEn: p.titleEn,
    kind: "file", priceMinor: 100,
  });
  assert.equal(other.status, "draft");
});

test("assets: too large 413, URL ref, bad mime/checksum, duplicate ref, remove", () => {
  const svc = new ProductCatalogService({ maxAssetBytes: 1000 });
  const p = draft(svc);
  assert.equal(code(() => withAsset(svc, p, { sizeBytes: 1001 })), "ASSET_TOO_LARGE");
  assert.equal(svc.getProduct(seller, p.id).assetCount, 0); // no partial write
  assert.equal(code(() => withAsset(svc, p, { assetRef: "https://x.example/f.zip", sizeBytes: 10 })),
    "VALIDATION");
  assert.equal(code(() => withAsset(svc, p, { mimeType: "application/x-msdownload", sizeBytes: 10 })),
    "VALIDATION");
  assert.equal(code(() => withAsset(svc, p, { checksumSha256: "xyz", sizeBytes: 10 })), "VALIDATION");
  const a = withAsset(svc, p, { sizeBytes: 10 });
  const q = draft(svc);
  assert.equal(code(() => svc.addAsset(seller, q.id, {
    assetRef: `files/asset-${p.id}`, fileName: "x.zip",
    mimeType: "application/zip", sizeBytes: 5, checksumSha256: SHA,
  })), "DUPLICATE_ASSET");
  assert.equal(svc.removeAsset(seller, p.id, a.id).assetCount, 0);
});

test("digital only: physical kind and shipping fields rejected", () => {
  const svc = new ProductCatalogService();
  assert.equal(code(() => draft(svc, { kind: "physical" })), "VALIDATION");
  assert.equal(code(() => draft(svc, { shippingAddress: "ঢাকা" })),
    "PHYSICAL_GOODS_FORBIDDEN");
  assert.equal(code(() => draft(svc, { salesCount: 9999 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { discountPercent: 90 })), "VALIDATION");
  assert.equal(code(() => draft(svc, { rating: 5 })), "VALIDATION");
});

test("lifecycle: frozen published, pause/resume, archive, suspend needs re-review, edition", () => {
  const svc = new ProductCatalogService();
  const p = published(svc);
  assert.equal(code(() => svc.updateProduct(seller, p.id, { titleEn: "New" })),
    "PRODUCT_LOCKED");
  assert.equal(svc.pauseProduct(seller, p.id).status, "paused");
  assert.equal(code(() => svc.quote(buyer, p.id)), "NOT_FOUND");
  assert.equal(svc.resumeProduct(seller, p.id).status, "published");
  assert.equal(code(() => svc.suspendProduct(seller, p.id, { reason: "x" })), "FORBIDDEN");
  assert.equal(svc.suspendProduct(ops, p.id, { reason: "অভিযোগ" }).status, "suspended");
  assert.equal(code(() => svc.resumeProduct(seller, p.id)), "INVALID_TRANSITION");
  svc.submitForReview(seller, p.id);
  assert.equal(svc.reviewProduct(reviewer, p.id, { decision: "approve" }).status,
    "published");
  const ed = svc.createEdition(seller, p.id, { slug: `${p.slug}-v2` });
  assert.equal(ed.editionNo, 2);
  assert.equal(ed.assetCount, 0);
  svc.updateProduct(seller, ed.id, { descriptionEn: "Second edition" });
  assert.equal(code(() => svc.archiveProduct(seller, p.id, {})), "REASON_REQUIRED");
  assert.equal(svc.archiveProduct(seller, p.id, { reason: "বন্ধ" }).status, "archived");
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
});

test("idempotent create replays, conflicting payload rejected", () => {
  const svc = new ProductCatalogService();
  const input = { slug: "idem-prod", titleBn: "আইডেম", titleEn: "Idem",
    kind: "file", priceMinor: 100, idempotencyKey: "k1" };
  const first = svc.createProduct(seller, input);
  const again = svc.createProduct(seller, input);
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(code(() => svc.createProduct(seller,
    { ...input, priceMinor: 200 })), "IDEMPOTENCY_CONFLICT");
});

test("audience: adults_only hidden from child in view, list and quote", () => {
  const svc = new ProductCatalogService();
  const p = published(svc, { audience: "adults_only", minAge: 18 });
  const child = { tenantId: "t1", userId: "kid1", role: "buyer", isChild: true, ageYears: 12 };
  assert.equal(code(() => svc.getBySlug(child, p.slug)), "AUDIENCE_NOT_SUITABLE");
  assert.equal(code(() => svc.quote(child, p.id)), "AUDIENCE_NOT_SUITABLE");
  assert.equal(svc.listProducts(child).length, 0);
  assert.equal(svc.listProducts(buyer).length, 1);
});

test("routes: spec paths, spoofed fields dropped, quote ignores caller price", async () => {
  const svc = new ProductCatalogService();
  const handle = createProductCatalogRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/store/products",
    actor: seller, body: { slug: "route-prod", titleBn: "রুট পণ্য",
      titleEn: "Route Product", descriptionBn: "বি", descriptionEn: "D",
      kind: "template", priceMinor: 70000, licenceTermsBn: "শ",
      licenceTermsEn: "T", audience: "all_ages", rightsBasis: "own_work",
      rightsStatement: "নিজের", role: "owner", tenantId: "evil",
      status: "published", ownerId: "evil" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft"); // spoofed status dropped
  const id = created.body.data.id;
  const asset = await handle({ method: "POST",
    path: `/api/store/products/${id}/assets`, actor: seller,
    body: { assetRef: "files/route-1", fileName: "r.zip",
      mimeType: "application/zip", sizeBytes: 10, checksumSha256: SHA } });
  assert.equal(asset.status, 201);
  assert.equal(JSON.stringify(asset.body).includes("files/route-1"), false);
  const submitted = await handle({ method: "POST",
    path: `/api/store/products/${id}/publish`, actor: seller, body: {} });
  assert.equal(submitted.body.data.status, "in_review");
  await handle({ method: "POST", path: `/api/store/products/${id}/review`,
    actor: reviewer, body: { decision: "approve" } });
  const seen = await handle({ method: "GET",
    path: "/api/store/products/route-prod", actor: buyer });
  assert.equal(seen.body.data.priceMinor, 70000);
  const quote = await handle({ method: "POST",
    path: `/api/store/products/${id}/quote`, actor: buyer,
    body: { priceMinor: 1 } });
  assert.equal(quote.body.data.priceMinor, 70000); // server price wins
  const put = await handle({ method: "PUT",
    path: `/api/store/products/${id}`, actor: seller,
    body: { titleEn: "Hacked" } });
  assert.equal(put.status, 409); // published is frozen
  const fake = await handle({ method: "POST", path: "/api/store/products",
    actor: seller, body: { slug: "fake-prod", titleBn: "ভুয়া",
      titleEn: "Fake", kind: "file", priceMinor: 100, salesCount: 5000 } });
  assert.equal(fake.status, 422);
  const wrong = await handle({ method: "DELETE",
    path: "/api/store/products", actor: seller });
  assert.equal(wrong.status, 405);
  const missing = await handle({ method: "GET",
    path: "/api/store/products/nope", actor: buyer });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.message.bn);
  assert.ok(missing.body.error.message.en);
});

test("screen bn/en matches API price, empty state, no discount/sales text", async () => {
  const svc = new ProductCatalogService();
  assert.ok(screenForProducts([], "bn").includes("এখনো কোনো পণ্য নেই"));
  assert.ok(screenForProducts([], "en").includes("No products yet"));
  const p = published(svc, { titleEn: "<script>x</script>" });
  const view = svc.getBySlug(buyer, p.slug);
  const bn = screenForProduct(view, "bn");
  const en = screenForProduct(view, "en");
  assert.ok(bn.includes("প্রকাশিত"));
  assert.ok(bn.includes("50000 BDT"));
  assert.ok(en.includes("Published"));
  assert.ok(en.includes("&lt;script&gt;")); // escaped
  assert.equal(/discount|ছাড়|sales|বিক্রি/i.test(bn + en), false);
  const handle = createProductCatalogRoutes(svc);
  const list = await handle({ method: "GET", path: "/api/store/products",
    actor: buyer, query: { format: "screen", locale: "en" } });
  assert.ok(list.body.html.includes("50000 BDT"));
});

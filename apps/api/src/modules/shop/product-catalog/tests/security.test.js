// Security tests (step 390): tenant isolation, copy attempt, direct
// file-link leak, price tampering, unpublished pull, delivery ports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProductCatalogService, createProductCatalogRoutes } from "../index.js";

const seller = { tenantId: "t1", userId: "seller1", role: "seller" };
const seller2 = { tenantId: "t1", userId: "seller2", role: "seller" };
const reviewer = { tenantId: "t1", userId: "rev1", role: "product_reviewer" };
const buyer = { tenantId: "t1", userId: "buyer1", role: "buyer" };
const otherTenant = { tenantId: "t2", userId: "seller1", role: "seller" };
const otherTenantBuyer = { tenantId: "t2", userId: "buyer1", role: "buyer" };
const SHA = "b".repeat(64);

let n = 0;
function make(svc, { publish = true } = {}) {
  n += 1;
  const p = svc.createProduct(seller, {
    slug: `sec-${n}`, titleBn: `নিরাপদ ${n}`, titleEn: `Secure ${n}`,
    descriptionBn: "বি", descriptionEn: "D", kind: "file",
    priceMinor: 90000, licenceTermsBn: "শ", licenceTermsEn: "T",
    audience: "all_ages", rightsBasis: "own_work",
    rightsStatement: "গোপন অধিকার বিবৃতি",
  });
  const asset = svc.addAsset(seller, p.id, {
    assetRef: `files/secret-${n}`, fileName: "s.zip",
    mimeType: "application/zip", sizeBytes: 10, checksumSha256: SHA,
  });
  if (publish) {
    assert.equal(code(() => svc.getProduct(reviewer, p.id)), "NOT_FOUND"); // draft
  svc.submitForReview(seller, p.id);
    svc.reviewProduct(reviewer, p.id, { decision: "approve" });
  }
  return { p, asset };
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
const acode = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};

test("tenant isolation: cross-tenant read/update/review/quote all NOT_FOUND", () => {
  const svc = new ProductCatalogService();
  const { p } = make(svc);
  assert.equal(code(() => svc.getBySlug(otherTenantBuyer, p.slug)), "NOT_FOUND");
  assert.equal(code(() => svc.getProduct(otherTenant, p.id)), "NOT_FOUND");
  assert.equal(code(() => svc.updateProduct(otherTenant, p.id, { titleEn: "X" })),
    "NOT_FOUND");
  assert.equal(code(() => svc.quote(otherTenantBuyer, p.id)), "NOT_FOUND");
  assert.equal(svc.listProducts(otherTenantBuyer).length, 0);
  // Same slug in another tenant is a different product, allowed.
  const twin = svc.createProduct(otherTenant, {
    slug: p.slug, titleBn: "যমজ", titleEn: "Twin", kind: "file", priceMinor: 1,
  });
  assert.notEqual(twin.id, p.id);
});

test("unpublished pull: draft/in-review invisible to buyer and other seller", () => {
  const svc = new ProductCatalogService();
  const { p } = make(svc, { publish: false });
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
  assert.equal(code(() => svc.getProduct(seller2, p.id)), "NOT_FOUND");
  assert.equal(code(() => svc.quote(buyer, p.id)), "NOT_FOUND");
  assert.equal(code(() => svc.getProduct(reviewer, p.id)), "NOT_FOUND"); // draft
  svc.submitForReview(seller, p.id);
  assert.equal(code(() => svc.getBySlug(buyer, p.slug)), "NOT_FOUND");
  assert.equal(svc.listProducts(buyer).length, 0);
  // Reviewer sees it only for review; rights statement not in buyer view.
  assert.equal(svc.getProduct(reviewer, p.id).status, "in_review");
});

test("copy attempt: another seller cannot attach the same asset or edit product", () => {
  const svc = new ProductCatalogService();
  const { p } = make(svc, { publish: false });
  const copy = svc.createProduct(seller2, {
    slug: "copy-prod", titleBn: "নকল", titleEn: "Copy",
    kind: "file", priceMinor: 1,
  });
  assert.equal(code(() => svc.addAsset(seller2, copy.id, {
    assetRef: `files/secret-${n}`, fileName: "s.zip",
    mimeType: "application/zip", sizeBytes: 10, checksumSha256: SHA,
  })), "DUPLICATE_ASSET");
  assert.equal(code(() => svc.updateProduct(seller2, p.id, { titleEn: "Mine" })),
    "NOT_FOUND");
  assert.equal(code(() => svc.setPrice(seller2, p.id, { priceMinor: 1 })), "NOT_FOUND");
  assert.equal(code(() => svc.archiveProduct(seller2, p.id, { reason: "x" })),
    "NOT_FOUND");
});

test("no leak: assetRef and rights statement absent from every public payload", async () => {
  const svc = new ProductCatalogService();
  const { p } = make(svc);
  const handle = createProductCatalogRoutes(svc);
  for (const actor of [buyer, seller, reviewer]) {
    const res = await handle({ method: "GET",
      path: `/api/store/products/${p.slug}`, actor });
    const text = JSON.stringify(res.body);
    assert.equal(text.includes("files/secret-"), false, actor.role);
  }
  const buyerText = JSON.stringify(svc.getBySlug(buyer, p.slug));
  assert.equal(buyerText.includes("গোপন অধিকার"), false);
  assert.equal(buyerText.includes("ownerId"), false);
  const listText = JSON.stringify(svc.listProducts(buyer));
  assert.equal(listText.includes("files/secret-"), false);
});

test("price tampering: quote and setPrice cannot be driven by buyer payload", async () => {
  const svc = new ProductCatalogService();
  const { p } = make(svc);
  const handle = createProductCatalogRoutes(svc);
  const quote = await handle({ method: "POST",
    path: `/api/store/products/${p.id}/quote`, actor: buyer,
    body: { priceMinor: 1, currency: "USD", isFree: true } });
  assert.equal(quote.body.data.priceMinor, 90000);
  assert.equal(quote.body.data.currency, "BDT");
  const set = await handle({ method: "POST",
    path: `/api/store/products/${p.id}/price`, actor: buyer,
    body: { priceMinor: 1 } });
  assert.equal(set.status, 404); // not manager: existence not leaked
  assert.equal(svc.quote(buyer, p.id).priceMinor, 90000);
});

test("delivery: unbound ports 503, no entitlement 403, bound ports deliver https only", async () => {
  const bare = new ProductCatalogService();
  const a = make(bare);
  assert.equal(await acode(() =>
    bare.requestAssetDelivery(buyer, a.p.id, a.asset.id)),
    "ENTITLEMENT_UNAVAILABLE");
  assert.equal(await acode(() =>
    bare.requestAssetDelivery(seller, a.p.id, a.asset.id)),
    "FILE_DELIVERY_BLOCKED");

  const noAccess = new ProductCatalogService({
    entitlements: { hasAccess: async () => false },
    fileDelivery: { deliver: async () => ({ url: "https://cdn.example/x" }) },
  });
  const b = make(noAccess);
  assert.equal(await acode(() =>
    noAccess.requestAssetDelivery(buyer, b.p.id, b.asset.id)), "NO_ACCESS");

  let seenRef = null;
  const bound = new ProductCatalogService({
    entitlements: { hasAccess: async () => true },
    fileDelivery: { deliver: async (req) => {
      seenRef = req.assetRef;
      return { url: "https://cdn.example/signed" };
    } },
  });
  const c = make(bound);
  const delivered = await bound.requestAssetDelivery(buyer, c.p.id, c.asset.id);
  assert.equal(delivered.url, "https://cdn.example/signed");
  assert.ok(seenRef.startsWith("files/secret-")); // port gets ref, buyer does not
  assert.equal(JSON.stringify(delivered).includes("files/secret-"), false);

  const badPort = new ProductCatalogService({
    entitlements: { hasAccess: async () => true },
    fileDelivery: { deliver: async () => ({ url: "http://insecure.example/x" }) },
  });
  const d = make(badPort);
  assert.equal(await acode(() =>
    badPort.requestAssetDelivery(buyer, d.p.id, d.asset.id)),
    "FILE_DELIVERY_BLOCKED");
});

test("delivery of draft product to buyer is NOT_FOUND even with ports bound", async () => {
  const svc = new ProductCatalogService({
    entitlements: { hasAccess: async () => true },
    fileDelivery: { deliver: async () => ({ url: "https://cdn.example/x" }) },
  });
  const { p, asset } = make(svc, { publish: false });
  assert.equal(await acode(() =>
    svc.requestAssetDelivery(buyer, p.id, asset.id)), "NOT_FOUND");
  assert.equal(await acode(() =>
    svc.requestAssetDelivery(otherTenantBuyer, p.id, asset.id)), "NOT_FOUND");
});

test("audit failure rolls back the whole mutation", () => {
  let failAudit = false;
  const svc = new ProductCatalogService({
    auditSink: () => { if (failAudit) throw new Error("down"); },
  });
  const { p } = make(svc, { publish: false });
  failAudit = true;
  assert.equal(code(() => svc.submitForReview(seller, p.id)), "AUDIT_UNAVAILABLE");
  assert.equal(svc.getProduct(seller, p.id).status, "draft"); // unchanged
});

test("unauthenticated and buyer-role creation rejected; version conflict", () => {
  const svc = new ProductCatalogService();
  assert.equal(code(() => svc.listProducts(null)), "UNAUTHENTICATED");
  assert.equal(code(() => svc.createProduct(buyer, {
    slug: "buyer-prod", titleBn: "ক্রেতা", titleEn: "Buyer",
    kind: "file", priceMinor: 1,
  })), "FORBIDDEN");
  const { p } = make(svc, { publish: false });
  assert.equal(code(() => svc.updateProduct(seller, p.id,
    { titleEn: "Stale", expectedVersion: 999 })), "VERSION_CONFLICT");
});

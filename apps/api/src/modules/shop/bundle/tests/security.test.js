// ধাপ ৪৮০: Security যাচাই — tenant বিচ্ছিন্নতা, মূল্য-ছদ্মরূপ, ফাঁস রোধ।
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BundleService } from "../service.js";

const seller = { tenantId: "t1", accountId: "seller1" };
const buyer = { tenantId: "t1", accountId: "buyer1" };
const otherTenant = { tenantId: "t2", accountId: "seller1" };
const reviewer = { tenantId: "t1", accountId: "rev1" };
const can = (id, code) => id === "rev1" && [
  "shop.audit.read", "shop.bundle.entitlement.moderate",
  "shop.bundle.dispute.resolve"].includes(code);
const rows = [
  { componentId: "c1", ownerId: "seller1", kind: "course",
    titleBn: "কোর্স", titleEn: "Course", priceMinor: 60000 },
  { componentId: "c2", ownerId: "seller1", kind: "book",
    titleBn: "ইবুক", titleEn: "Ebook", priceMinor: 40000 },
];
const catalogPort = { getComponent: async ({ tenantId, componentId }) => {
  const r = rows.find((x) => x.componentId === componentId);
  return r ? { tenantId, status: "published", currency: "BDT", ...r } : null;
} };
const mk = (opts = {}) => new BundleService({ can, catalogPort, ...opts });
const code = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };
async function draft(svc) {
  return svc.createBundle(seller, { slug: "gopon-pack", titleBn: "গোপন প্যাক",
    titleEn: "Secret Pack", bundlePriceMinor: 80000, componentIds: ["c1", "c2"] });
}

test("খসড়া বান্ডল প্রকাশ্যে ফাঁস হয় না; অন্য tenant-এ অস্তিত্বও নয়", async () => {
  const svc = mk();
  await draft(svc);
  assert.equal(await code(() => svc.getBundleBySlug(buyer, { slug: "gopon-pack" })),
    "NOT_FOUND");
  assert.equal(await code(() => svc.getBundleBySlug(otherTenant, { slug: "gopon-pack" })),
    "NOT_FOUND");
  assert.deepEqual(svc.listPublishedBundles(buyer), []);
  assert.deepEqual(svc.listPublishedBundles(otherTenant), []);
  assert.equal(svc.getBundleBySlug(seller, { slug: "gopon-pack" }).status, "draft");
});

test("প্রকাশিত বান্ডল অন্য tenant-এ দেখা, কেনা বা বদলানো যায় না", async () => {
  const svc = mk();
  const b = await draft(svc);
  await svc.publishBundle(seller, { bundleId: b.id });
  assert.equal(await code(() => svc.getBundleBySlug(otherTenant, { slug: "gopon-pack" })),
    "NOT_FOUND");
  assert.equal(await code(() => svc.createPurchaseIntent(otherTenant,
    { slug: "gopon-pack", idempotencyKey: "k1" })), "NOT_FOUND");
  assert.equal(await code(() => svc.pauseBundle(otherTenant, { bundleId: b.id })),
    "NOT_FOUND");
  assert.equal(await code(() => svc.reviseBundle(buyer,
    { bundleId: b.id, bundlePriceMinor: 1, componentIds: ["c1", "c2"] })),
    "NOT_FOUND");
});

test("client-এর সাশ্রয়/ভাগ/অংশ-মূল্যের দাবি জোরে বাতিল", async () => {
  const svc = mk();
  for (const claim of [{ savingsMinor: 99999 }, { allocations: [1, 79999] },
      { componentPriceMinor: 1 }, { totalMinor: 1 }, { compareAtMinor: 999999 }]) {
    assert.equal(await code(() => svc.createBundle(seller, {
      slug: "chhoddo", titleBn: "ছদ্ম", titleEn: "Fake",
      bundlePriceMinor: 80000, componentIds: ["c1", "c2"], ...claim })),
      "PRICE_CLAIM_FORBIDDEN", JSON.stringify(claim));
  }
});

test("শারীরিক পণ্যের ক্ষেত্র ও ধরন বাতিল", async () => {
  const svc = mk();
  assert.equal(await code(() => svc.createBundle(seller, {
    slug: "shorir", titleBn: "শারীরিক", titleEn: "Physical",
    bundlePriceMinor: 80000, componentIds: ["c1", "c2"], weightGrams: 500 })),
    "PHYSICAL_GOODS_FORBIDDEN");
  const physicalCatalog = { getComponent: async ({ componentId }) => ({
    tenantId: "t1", status: "published", currency: "BDT", ownerId: "seller1",
    kind: "physical", titleBn: "চেয়ার", titleEn: "Chair", priceMinor: 1000,
    componentId }) };
  const svc2 = mk({ catalogPort: physicalCatalog });
  assert.equal(await code(() => svc2.createBundle(seller, {
    slug: "chair-pack", titleBn: "চেয়ার প্যাক", titleEn: "Chair Pack",
    bundlePriceMinor: 1000, componentIds: ["x1", "x2"] })),
    "PHYSICAL_GOODS_FORBIDDEN");
});

test("অন্য tenant-এর অংশ catalog ফেরত দিলেও বান্ডলে যায় না", async () => {
  const leaky = { getComponent: async ({ componentId }) => ({
    tenantId: "t2", status: "published", currency: "BDT", ownerId: "seller1",
    kind: "course", titleBn: "অন্যের", titleEn: "Other", priceMinor: 1000,
    componentId }) };
  const svc = mk({ catalogPort: leaky });
  assert.equal(await code(() => svc.createBundle(seller, {
    slug: "leak-pack", titleBn: "ফাঁস", titleEn: "Leak",
    bundlePriceMinor: 1000, componentIds: ["a1", "a2"] })),
    "COMPONENT_NOT_FOUND");
});

test("ক্রেতার দৃশ্যে বিক্রেতার পরিচয়-ক্ষেত্র থাকে না, মূল্য-ভাগ থাকে", async () => {
  const svc = mk();
  const b = await draft(svc);
  await svc.publishBundle(seller, { bundleId: b.id });
  const view = svc.getBundleBySlug(buyer, { slug: "gopon-pack" });
  assert.ok(view.items.every((x) => x.ownerId === undefined));
  assert.ok(view.items.every((x) => x.priceMinor > 0 && x.allocationMinor > 0));
  assert.equal(view.savingsMinor, 20000);
});

test("ফেরতের পর ওই অংশের প্রবেশ থাকে না; বাকি অংশের প্রবেশ থাকে", async () => {
  const svc = mk({
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => ({ entitlementRef: `e-${componentId}` }) },
    refundPort: { refund: async () => ({ refunded: true }) } });
  const b = await draft(svc);
  await svc.publishBundle(seller, { bundleId: b.id });
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "gopon-pack", idempotencyKey: "k1" });
  await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  await svc.refundComponent(buyer,
    { intentId: intent.id, componentId: "c1", reason: "ফেরত" });
  const lib = svc.getLibrary(buyer);
  assert.deepEqual(lib.map((e) => [e.componentId, e.accessActive]),
    [["c1", false], ["c2", true]]);
});

test("অন্যের ক্রয়-ইচ্ছা, লাইব্রেরি ও খাতা পড়া যায় না", async () => {
  const svc = mk({
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => ({ entitlementRef: `e-${componentId}` }) } });
  const b = await draft(svc);
  await svc.publishBundle(seller, { bundleId: b.id });
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "gopon-pack", idempotencyKey: "k1" });
  const stranger = { tenantId: "t1", accountId: "stranger" };
  assert.equal(await code(() => svc.getPurchaseIntent(stranger,
    { intentId: intent.id })), "NOT_FOUND");
  assert.equal(await code(() => svc.cancelPurchaseIntent(stranger,
    { intentId: intent.id })), "NOT_FOUND");
  assert.deepEqual(svc.getLibrary(stranger), []);
  assert.equal(await code(() => svc.listLedger(stranger, { sellerId: "seller1" })),
    "FORBIDDEN");
  assert.deepEqual(svc.listLedger(stranger), []);
});

test("প্রবেশ স্থগিত শুধু reviewer-এর; একটি অংশ স্থগিতে বাকি সক্রিয়", async () => {
  const svc = mk({
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => ({ entitlementRef: `e-${componentId}` }) } });
  const b = await draft(svc);
  await svc.publishBundle(seller, { bundleId: b.id });
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "gopon-pack", idempotencyKey: "k1" });
  await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  const [first] = svc.getLibrary(buyer);
  assert.equal(await code(() => svc.suspendEntitlement(seller,
    { entitlementId: first.id, reason: "নিজে" })), "FORBIDDEN");
  svc.suspendEntitlement(reviewer, { entitlementId: first.id, reason: "অভিযোগ" });
  assert.deepEqual(svc.getLibrary(buyer).map((e) => e.status),
    ["suspended", "active"]);
  svc.reinstateEntitlement(reviewer, { entitlementId: first.id });
  assert.deepEqual(svc.getLibrary(buyer).map((e) => e.status),
    ["active", "active"]);
});

test("idempotency চাবি ভিন্ন তথ্যে আবার ব্যবহারে সংঘাত", async () => {
  const svc = mk();
  const b = await draft(svc);
  await svc.publishBundle(seller, { bundleId: b.id });
  const b2 = await svc.createBundle(seller, { slug: "ditiyo-pack",
    titleBn: "দ্বিতীয়", titleEn: "Second", bundlePriceMinor: 70000,
    componentIds: ["c1", "c2"] });
  await svc.publishBundle(seller, { bundleId: b2.id });
  await svc.createPurchaseIntent(buyer, { slug: "gopon-pack", idempotencyKey: "same" });
  assert.equal(await code(() => svc.createPurchaseIntent(buyer,
    { slug: "ditiyo-pack", idempotencyKey: "same" })), "IDEMPOTENCY_CONFLICT");
});

test("migration: tenant_id, forced RLS, সৎ মূল্যের CHECK, বিক্রির ক্ষেত্র নেই", () => {
  const sql = readFileSync(new URL("../migrations/0001_bundle.sql", import.meta.url), "utf8")
    .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  for (const t of ["bundles", "bundle_items", "bundle_purchase_intents",
      "bundle_entitlements", "bundle_ledger_entries", "bundle_audit"])
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
  assert.ok(sql.includes("FORCE ROW LEVEL SECURITY"));
  assert.ok(sql.includes("bundle_price_minor <= component_sum_minor"));
  assert.ok(sql.includes("UNIQUE (tenant_id, intent_id, component_id)"));
  assert.ok(!/sales_count|revenue_minor|rating|customer_count/.test(sql));
  assert.ok(!/weight|shipping|stock/.test(sql));
});

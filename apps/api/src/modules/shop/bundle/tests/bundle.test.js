// ধাপ ৪৭৭–৪৭৯: মূল প্রবাহ ও প্রান্তিক অবস্থা।
import { test } from "node:test";
import assert from "node:assert/strict";
import { BundleService, allocate } from "../service.js";

const seller = { tenantId: "t1", accountId: "seller1" };
const coSeller = { tenantId: "t1", accountId: "seller2" };
const buyer = { tenantId: "t1", accountId: "buyer1" };
const reviewer = { tenantId: "t1", accountId: "rev1" };
const can = (id, code) => id === "rev1" && [
  "shop.audit.read", "shop.bundle.entitlement.moderate",
  "shop.bundle.dispute.resolve"].includes(code);

function catalog(rows) {
  const map = new Map(rows.map((r) => [r.componentId, {
    tenantId: "t1", status: "published", currency: "BDT", ...r }]));
  return { map, port: { getComponent: async ({ componentId }) =>
    map.get(componentId) ?? null } };
}
const baseRows = () => [
  { componentId: "c1", ownerId: "seller1", kind: "course",
    titleBn: "বাংলা কোর্স", titleEn: "Bangla Course", priceMinor: 60000 },
  { componentId: "c2", ownerId: "seller1", kind: "book",
    titleBn: "বাংলা ইবুক", titleEn: "Bangla Ebook", priceMinor: 40000 },
];
const mk = (opts = {}) => new BundleService({ can, ...opts });
async function publishedBundle(svc, extra = {}) {
  const b = await svc.createBundle(seller, {
    slug: "bangla-pack", titleBn: "বাংলা প্যাক", titleEn: "Bangla Pack",
    bundlePriceMinor: 80000, componentIds: ["c1", "c2"], ...extra });
  return svc.publishBundle(seller, { bundleId: b.id });
}
const code = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

test("সাশ্রয় আসল অংশ-মূল্যের যোগফল থেকে server হিসাব করে, ভাগের যোগফল হুবহু বান্ডল মূল্য", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port });
  const b = await publishedBundle(svc);
  assert.equal(b.componentSumMinor, 100000);
  assert.equal(b.savingsMinor, 20000);
  assert.deepEqual(b.items.map((x) => x.allocationMinor), [48000, 32000]);
  assert.equal(b.items.reduce((a, x) => a + x.allocationMinor, 0), 80000);
  assert.equal(b.version, 1);
});

test("ভাগ বণ্টন largest-remainder: অবশিষ্ট পয়সা হারায় না, যোগফল হুবহু", () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(999, [333, 333, 334]), [333, 333, 333]);
  assert.deepEqual(allocate(0, [500, 500]), [0, 0]);
  assert.deepEqual(allocate(500, [0, 0]), [0, 0]);
});

test("বান্ডল মূল্য যোগফলের বেশি হলে বাতিল; সমান হলে সাশ্রয় শূন্য", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port });
  assert.equal(await code(() => svc.createBundle(seller, {
    slug: "beshi", titleBn: "বেশি", titleEn: "Too Much",
    bundlePriceMinor: 100001, componentIds: ["c1", "c2"] })),
    "BUNDLE_PRICE_EXCEEDS_COMPONENTS");
  const b = await svc.createBundle(seller, {
    slug: "soman", titleBn: "সমান", titleEn: "Equal",
    bundlePriceMinor: 100000, componentIds: ["c1", "c2"] });
  assert.equal(b.savingsMinor, 0);
});

test("catalog বাঁধা না থাকলে বান্ডল হয় না — অনুমান-মূল্য নয়", async () => {
  const svc = mk();
  assert.equal(await code(() => svc.createBundle(seller, {
    slug: "no-cat", titleBn: "নেই", titleEn: "None",
    bundlePriceMinor: 100, componentIds: ["c1", "c2"] })),
    "CATALOG_PORT_UNBOUND");
});

test("অপ্রকাশিত, দ্বৈত, একক ও ভিন্ন-মুদ্রার অংশ বাতিল", async () => {
  const rows = [...baseRows(),
    { componentId: "c3", ownerId: "seller1", kind: "book", status: "draft",
      titleBn: "খসড়া", titleEn: "Draft", priceMinor: 1000 },
    { componentId: "c4", ownerId: "seller1", kind: "book", currency: "USD",
      titleBn: "ডলার", titleEn: "Dollar", priceMinor: 1000 }];
  const { port } = catalog(rows);
  const svc = mk({ catalogPort: port });
  const attempt = (componentIds) => code(() => svc.createBundle(seller, {
    slug: `x-${componentIds.join("-")}`, titleBn: "পরীক্ষা", titleEn: "Test",
    bundlePriceMinor: 100, componentIds }));
  assert.equal(await attempt(["c1", "c3"]), "COMPONENT_NOT_PUBLISHED");
  assert.equal(await attempt(["c1", "c1"]), "DUPLICATE_COMPONENT");
  assert.equal(await attempt(["c1"]), "VALIDATION");
  assert.equal(await attempt(["c1", "c4"]), "CURRENCY_MISMATCH");
  assert.equal(await attempt(["c1", "nope"]), "COMPONENT_NOT_FOUND");
});

test("অন্যের পণ্যে সম্মতি ছাড়া বান্ডল নয়; সম্মতি থাকলে ভাগ সহ-বিক্রেতার নামে", async () => {
  const rows = [baseRows()[0],
    { componentId: "c9", ownerId: "seller2", kind: "course",
      titleBn: "সহ কোর্স", titleEn: "Co Course", priceMinor: 40000 }];
  const { port } = catalog(rows);
  const noConsent = mk({ catalogPort: port });
  assert.equal(await code(() => noConsent.createBundle(seller, {
    slug: "co-pack", titleBn: "যৌথ", titleEn: "Co",
    bundlePriceMinor: 80000, componentIds: ["c1", "c9"] })),
    "CO_SELLER_CONSENT_REQUIRED");
  const svc = mk({ catalogPort: port,
    consentPort: { hasConsent: async () => true },
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => ({ entitlementRef: `ent-${componentId}` }) } });
  const b = await svc.createBundle(seller, {
    slug: "co-pack", titleBn: "যৌথ", titleEn: "Co",
    bundlePriceMinor: 80000, componentIds: ["c1", "c9"] });
  await svc.publishBundle(seller, { bundleId: b.id });
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "co-pack", idempotencyKey: "k1" });
  await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  assert.deepEqual(svc.listLedger(coSeller).map((l) => l.amountMinor), [32000]);
  assert.deepEqual(svc.listLedger(seller).map((l) => l.amountMinor), [48000]);
});

test("entitlement port বাঁধা না থাকলে ক্রয় অপেক্ষমাণ, কিছুই মঞ্জুর নয়", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port,
    paymentPort: { verify: async () => { throw new Error("must not be called"); } } });
  await publishedBundle(svc);
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  assert.equal(intent.status, "pending_payment");
  assert.equal(intent.ownedCheck, "pending");
  assert.equal(await code(() => svc.confirmPurchaseIntent(buyer,
    { intentId: intent.id, paymentRef: "p1" })), "ENTITLEMENT_PORT_UNBOUND");
  assert.equal(svc.getPurchaseIntent(buyer, { intentId: intent.id }).status,
    "pending_payment");
  assert.deepEqual(svc.getLibrary(buyer), []);
});

test("পূর্ণ প্রবাহ: ক্রয়ে সব অংশ আলাদা প্রবেশ, খাতায় আলাদা লাইন, দ্বৈত confirm-এ দ্বৈত নয়", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port,
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => ({ entitlementRef: `ent-${componentId}` }) } });
  await publishedBundle(svc);
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  const again = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  assert.equal(again.id, intent.id);
  const done = await svc.confirmPurchaseIntent(buyer,
    { intentId: intent.id, paymentRef: "p1" });
  assert.equal(done.status, "entitled");
  assert.deepEqual(svc.getLibrary(buyer).map((e) => [e.componentId, e.status]),
    [["c1", "active"], ["c2", "active"]]);
  assert.deepEqual(svc.listLedger(seller).map((l) => l.amountMinor), [48000, 32000]);
  await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  assert.equal(svc.listLedger(seller).length, 2);
  assert.equal(svc.getLibrary(buyer).length, 2);
});

test("ইতিমধ্যে কেনা অংশ: দ্বৈত মূল্য নয়, দ্বৈত প্রবেশ নয়; সব কেনা থাকলে বাতিল", async () => {
  const { port } = catalog(baseRows());
  const owned = new Set(["c2"]);
  const svc = mk({ catalogPort: port,
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: {
      hasEntitlement: async ({ componentId }) => owned.has(componentId),
      grant: async ({ componentId }) => ({ entitlementRef: `ent-${componentId}` }) } });
  await publishedBundle(svc);
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  assert.equal(intent.totalMinor, 48000); // c2-এর ভাগ 32000 বাদ
  await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  assert.deepEqual(svc.getLibrary(buyer).map((e) => [e.componentId, e.status]),
    [["c1", "active"], ["c2", "already_owned"]]);
  assert.deepEqual(svc.listLedger(seller).map((l) => l.amountMinor), [48000]);
  owned.add("c1");
  assert.equal(await code(() => svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k2" })), "ALREADY_OWNED_ALL");
});

test("একটি অংশের মঞ্জুরি ব্যর্থ হলে বাকি সক্রিয়, পুনঃconfirm শুধু ব্যর্থটি", async () => {
  const { port } = catalog(baseRows());
  let failC2 = true;
  const svc = mk({ catalogPort: port,
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => {
        if (componentId === "c2" && failC2) throw new Error("down");
        return { entitlementRef: `ent-${componentId}` }; } } });
  await publishedBundle(svc);
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  const partial = await svc.confirmPurchaseIntent(buyer,
    { intentId: intent.id, paymentRef: "p1" });
  assert.equal(partial.status, "partially_entitled");
  assert.deepEqual(svc.getLibrary(buyer).map((e) => e.status),
    ["active", "grant_failed"]);
  failC2 = false;
  const done = await svc.confirmPurchaseIntent(buyer, { intentId: intent.id });
  assert.equal(done.status, "entitled");
  assert.equal(svc.listLedger(seller).length, 2);
});

test("আংশিক ফেরত ভাগ অনুযায়ী; port না থাকলে অপেক্ষমাণ ও ওই অংশ স্থগিত, বাকি সক্রিয়", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port,
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => ({ entitlementRef: `ent-${componentId}` }) } });
  await publishedBundle(svc);
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  const pending = await svc.refundComponent(buyer,
    { intentId: intent.id, componentId: "c2", reason: "ভুল কেনা" });
  assert.equal(pending.refundState, "pending");
  assert.equal(pending.amountMinor, 32000);
  assert.deepEqual(svc.getLibrary(buyer).map((e) => [e.componentId, e.status]),
    [["c1", "active"], ["c2", "refund_pending"]]);
  svc.refundPort = { refund: async () => ({ refunded: true, refundRef: "r1" }) };
  const done = await svc.refundComponent(buyer,
    { intentId: intent.id, componentId: "c2", reason: "ভুল কেনা" });
  assert.equal(done.refundState, "refunded");
  assert.deepEqual(svc.getLibrary(buyer).map((e) => e.status),
    ["active", "refunded"]);
  assert.deepEqual(svc.listLedger(seller).map((l) => l.amountMinor),
    [48000, 32000, -32000]);
});

test("একটি অংশের বিরোধে শুধু ওই অংশের আয় আটকায়; reviewer মেটালে ছাড়", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port,
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => ({ entitlementRef: `ent-${componentId}` }) } });
  await publishedBundle(svc);
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  svc.raiseComponentDispute(buyer,
    { intentId: intent.id, componentId: "c1", reason: "বিষয়বস্তু মেলেনি" });
  assert.deepEqual(svc.listLedger(seller).map((l) => [l.componentId, l.state]),
    [["c1", "held"], ["c2", "releasable"]]);
  assert.equal(await code(() => svc.resolveComponentDispute(buyer,
    { intentId: intent.id, componentId: "c1" })), "FORBIDDEN");
  svc.resolveComponentDispute(reviewer, { intentId: intent.id, componentId: "c1" });
  assert.equal(svc.listLedger(seller)[0].state, "releasable");
});

test("অংশের মূল্য বদলালে প্রকাশিত সংস্করণ বদলায় না; সংশোধনী প্রকাশে নতুন সংস্করণ", async () => {
  const { map, port } = catalog(baseRows());
  const svc = mk({ catalogPort: port });
  const b = await publishedBundle(svc);
  map.get("c1").priceMinor = 90000;
  const view = svc.getBundleBySlug(buyer, { slug: "bangla-pack" });
  assert.equal(view.componentSumMinor, 100000);
  assert.equal(view.savingsMinor, 20000);
  await svc.reviseBundle(seller,
    { bundleId: b.id, bundlePriceMinor: 100000, componentIds: ["c1", "c2"] });
  const stillOld = svc.getBundleBySlug(buyer, { slug: "bangla-pack" });
  assert.equal(stillOld.version, 1);
  assert.equal(stillOld.hasPendingRevision, true);
  const v2 = await svc.publishBundle(seller, { bundleId: b.id });
  assert.equal(v2.version, 2);
  assert.equal(v2.componentSumMinor, 130000);
  assert.equal(v2.savingsMinor, 30000);
});

test("অংশ প্রত্যাহারে নতুন ক্রয় বন্ধ, বিজ্ঞপ্তি অপেক্ষমাণ, আগের প্রবেশ অটুট", async () => {
  const { map, port } = catalog(baseRows());
  const svc = mk({ catalogPort: port,
    paymentPort: { verify: async ({ intent }) =>
      ({ verified: true, amountMinor: intent.totalMinor, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async ({ componentId }) => ({ entitlementRef: `ent-${componentId}` }) } });
  const b = await publishedBundle(svc);
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  await svc.confirmPurchaseIntent(buyer, { intentId: intent.id, paymentRef: "p1" });
  map.get("c2").status = "archived";
  const view = await svc.refreshAvailability(seller, { bundleId: b.id });
  assert.deepEqual(view.unavailableComponentIds, ["c2"]);
  assert.equal(await code(() => svc.createPurchaseIntent(
    { tenantId: "t1", accountId: "buyer2" },
    { slug: "bangla-pack", idempotencyKey: "k9" })), "COMPONENT_UNAVAILABLE");
  assert.deepEqual(svc.getLibrary(buyer).map((e) => e.status),
    ["active", "active"]);
  const outbox = svc.listOutbox(reviewer);
  assert.ok(outbox.length >= 2);
  assert.ok(outbox.every((o) => o.state === "pending"));
});

test("কুপন ছাড় বান্ডল মূল্যের ওপর, যোগফলের ওপর নয়; বৈধতা দাবি নয়", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port });
  await publishedBundle(svc);
  const q = svc.quoteWithCoupon(buyer,
    { slug: "bangla-pack", couponDiscountMinor: 8000 });
  assert.equal(q.bundleSavingsMinor, 20000);
  assert.equal(q.payableMinor, 72000);
  assert.equal(q.couponValidated, false);
  assert.equal(await code(() => svc.quoteWithCoupon(buyer,
    { slug: "bangla-pack", couponDiscountMinor: 80001 })), "VALIDATION");
});

test("পরিশোধের পরিমাণ না মিললে মঞ্জুরি নয়; নিজের বান্ডল নিজে কেনা নয়", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port,
    paymentPort: { verify: async () =>
      ({ verified: true, amountMinor: 1, currency: "BDT" }) },
    entitlementPort: { hasEntitlement: async () => false,
      grant: async () => ({ entitlementRef: "x" }) } });
  await publishedBundle(svc);
  assert.equal(await code(() => svc.createPurchaseIntent(seller,
    { slug: "bangla-pack", idempotencyKey: "ks" })), "SELF_PURCHASE_FORBIDDEN");
  const intent = await svc.createPurchaseIntent(buyer,
    { slug: "bangla-pack", idempotencyKey: "k1" });
  assert.equal(await code(() => svc.confirmPurchaseIntent(buyer,
    { intentId: intent.id, paymentRef: "p1" })), "AMOUNT_MISMATCH");
  assert.deepEqual(svc.getLibrary(buyer), []);
});

test("audit বাংলা ও ইংরেজি বার্তাসহ; অন্যের audit বন্ধ", async () => {
  const { port } = catalog(baseRows());
  const svc = mk({ catalogPort: port });
  await publishedBundle(svc);
  const audit = svc.listAudit(reviewer);
  assert.ok(audit.length >= 2);
  assert.ok(audit.every((a) => a.messageBn && a.messageEn));
  assert.equal(await code(() => svc.listAudit(buyer)), "FORBIDDEN");
});

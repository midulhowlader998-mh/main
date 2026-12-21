// ধাপ ৪৭৮: পর্দা ও API মিলন — বাংলা/ইংরেজি, মোবাইল কাঠামো, সৎ অবস্থা।
import { test } from "node:test";
import assert from "node:assert/strict";
import { BundleService } from "../service.js";
import { createBundleRoutes, BUNDLE_ROUTES } from "../routes.js";
import { screenForBundle, screenForLibrary } from "../screen.js";

const seller = { tenantId: "t1", accountId: "seller1" };
const buyer = { tenantId: "t1", accountId: "buyer1" };
const rows = [
  { componentId: "c1", ownerId: "seller1", kind: "course",
    titleBn: "বাংলা <কোর্স>", titleEn: "Bangla Course", priceMinor: 60000 },
  { componentId: "c2", ownerId: "seller1", kind: "book",
    titleBn: "বাংলা ইবুক", titleEn: "Bangla Ebook", priceMinor: 40000 },
];
const catalogPort = { getComponent: async ({ componentId }) => {
  const r = rows.find((x) => x.componentId === componentId);
  return r ? { tenantId: "t1", status: "published", currency: "BDT", ...r } : null;
} };
function setup() {
  const svc = new BundleService({ catalogPort });
  return { svc, handle: createBundleRoutes(svc) };
}
async function publishViaRoute(handle) {
  const created = await handle({ method: "POST", path: "/api/bundles",
    actor: seller, body: { slug: "bangla-pack", titleBn: "বাংলা প্যাক",
      titleEn: "Bangla Pack", bundlePriceMinor: 80000,
      componentIds: ["c1", "c2"] } });
  assert.equal(created.status, 201);
  const pub = await handle({ method: "POST",
    path: `/api/bundles/${created.body.data.id}/publish`, actor: seller, body: {} });
  assert.equal(pub.status, 200);
  return created.body.data;
}

test("route: তৈরি, প্রকাশ, বিবরণ — session-এর actor জেতে, body-র ছদ্ম মালিক উপেক্ষিত", async () => {
  const { handle } = setup();
  const created = await handle({ method: "POST", path: "/api/bundles",
    actor: seller, body: { slug: "bangla-pack", titleBn: "বাংলা প্যাক",
      titleEn: "Bangla Pack", bundlePriceMinor: 80000,
      componentIds: ["c1", "c2"], ownerId: "hacker", tenantId: "t9" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.isOwner, true);
  await handle({ method: "POST",
    path: `/api/bundles/${created.body.data.id}/publish`, actor: seller, body: {} });
  const view = await handle({ method: "GET", path: "/api/bundles/bangla-pack",
    actor: buyer });
  assert.equal(view.status, 200);
  assert.equal(view.body.data.savingsMinor, 20000);
  const strangerTenant = await handle({ method: "GET",
    path: "/api/bundles/bangla-pack",
    actor: { tenantId: "t9", accountId: "hacker" } });
  assert.equal(strangerTenant.status, 404);
});

test("route: সাশ্রয়ের দাবি পাঠালে 400, বাংলা ও ইংরেজি বার্তাসহ", async () => {
  const { handle } = setup();
  const res = await handle({ method: "POST", path: "/api/bundles",
    actor: seller, body: { slug: "fake-pack", titleBn: "ভুয়া", titleEn: "Fake",
      bundlePriceMinor: 80000, componentIds: ["c1", "c2"], savingsMinor: 50000 } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "PRICE_CLAIM_FORBIDDEN");
  assert.ok(res.body.error.messageBn.includes("server"));
  assert.ok(res.body.error.messageEn.includes("server"));
});

test("route: entitlement বাঁধা না থাকলে confirm 503, ইচ্ছা অপেক্ষমাণ", async () => {
  const { handle } = setup();
  await publishViaRoute(handle);
  const intent = await handle({ method: "POST",
    path: "/api/bundles/purchase-intents", actor: buyer,
    body: { slug: "bangla-pack", idempotencyKey: "k1" } });
  assert.equal(intent.status, 201);
  assert.equal(intent.body.data.status, "pending_payment");
  const confirm = await handle({ method: "POST",
    path: `/api/bundles/purchase-intents/${intent.body.data.id}/confirm`,
    actor: buyer, body: { paymentRef: "p1" } });
  assert.equal(confirm.status, 503);
  assert.equal(confirm.body.error.code, "ENTITLEMENT_PORT_UNBOUND");
});

test("পর্দা বাংলা: অংশ, আলাদা মূল্য, সৎ সাশ্রয়; ক্ষতিকর লেখা escaped", async () => {
  const { svc, handle } = setup();
  await publishViaRoute(handle);
  const res = await handle({ method: "GET", path: "/api/bundles/bangla-pack/screen",
    actor: buyer, query: { locale: "bn" } });
  assert.equal(res.status, 200);
  const html = res.body.html;
  assert.ok(html.includes('lang="bn"'));
  assert.ok(html.includes("বান্ডলের অংশ (2)"));
  assert.ok(html.includes("আলাদা মূল্য"));
  assert.ok(html.includes("সাশ্রয়: BDT 200.00"));
  assert.ok(html.includes("বাংলা &lt;কোর্স&gt;"));
  assert.ok(!html.includes("<কোর্স>"));
  assert.ok(html.includes("min-height:44px"));
  assert.ok(!/বিক্রি হয়েছে|ক্রেতা \d|রেটিং/.test(html));
  const view = svc.getBundleBySlug(buyer, { slug: "bangla-pack" });
  assert.ok(screenForBundle(view, "en").includes("You save: BDT 200.00"));
});

test("পর্দা: সাশ্রয় শূন্য হলে দাবি নেই; বিরতি ও লাইব্রেরির খালি অবস্থা সৎ", async () => {
  const { svc } = setup();
  const b = await svc.createBundle(seller, { slug: "soman-pack",
    titleBn: "সমান প্যাক", titleEn: "Equal Pack", bundlePriceMinor: 100000,
    componentIds: ["c1", "c2"] });
  await svc.publishBundle(seller, { bundleId: b.id });
  let html = screenForBundle(svc.getBundleBySlug(buyer, { slug: "soman-pack" }), "bn");
  assert.ok(html.includes("সাশ্রয়ের দাবি নেই"));
  assert.ok(!html.includes("সাশ্রয়:"));
  svc.pauseBundle(seller, { bundleId: b.id });
  html = screenForBundle(svc.getBundleBySlug(buyer, { slug: "soman-pack" }), "en");
  assert.ok(html.includes("paused"));
  assert.ok(screenForLibrary([], "bn").includes("লাইব্রেরিতে এখনো কিছু নেই"));
  assert.ok(screenForLibrary([], "en").includes("Your library is empty"));
});

test("route তালিকা ও অজানা পথ 404 বাংলা/ইংরেজি বার্তাসহ", async () => {
  const { handle } = setup();
  assert.ok(BUNDLE_ROUTES.includes("POST /api/bundles"));
  assert.ok(BUNDLE_ROUTES.includes("GET /api/bundles/{slug}"));
  const res = await handle({ method: "GET", path: "/api/bundles/nope/deep",
    actor: buyer });
  assert.equal(res.status, 404);
  assert.ok(res.body.error.messageBn);
  assert.ok(res.body.error.messageEn);
});

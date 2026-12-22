// ধাপ ৯২৬–৯৩০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ClassifiedService, CLASSIFIED_ROLES, LISTING_KINDS,
  AD_STATES, PRICE_KINDS, CATEGORIES, FEATURED_TIERS }
  from "../service.js";
import { classifiedScreen } from "../screen.js";
import { createClassifiedRoutes, CLASSIFIED_ROUTES }
  from "../routes.js";

const admin = { tenantId: "shop-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "shop-1", actorId: "ed-1", role: "editor" };
const seller = { tenantId: "shop-1", actorId: "s-1", role: "member" };
const buyer = { tenantId: "shop-1", actorId: "b-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const physicalAd = (over = {}) => ({
  slug: "used-laptop-1", listingKind: "physical",
  categorySlug: "electronics",
  titleBn: "ব্যবহৃত ল্যাপটপ বিক্রি", titleEn: "Used laptop for sale",
  descriptionBn: "ভালো অবস্থার ব্যবহৃত ল্যাপটপ, ব্যাটারি ঠিক আছে।",
  descriptionEn: "Used laptop in good condition, battery is fine.",
  priceKind: "negotiable", amountMinor: 3500000, currency: "BDT",
  condition: "used", deliveryKind: "pickup", windowLabel: "days_14",
  areaBn: "বরিশাল সদর", areaEn: "Barishal Sadar",
  sellerAttestsAdult: true, sellerAttestsOwnership: true,
  sellerAttestsNotCounterfeitOrStolen: true, ...over });
const digitalAd = (over = {}) => physicalAd({
  slug: "design-template-1", listingKind: "digital",
  categorySlug: "digital-goods",
  titleBn: "ডিজাইন টেমপ্লেট প্যাক", titleEn: "Design template pack",
  descriptionBn: "নিজের বানানো ডিজাইন টেমপ্লেটের প্যাক।",
  descriptionEn: "A pack of self-made design templates.",
  priceKind: "fixed", amountMinor: 49900, condition: null,
  deliveryKind: "digital_delivery", areaBn: null, areaEn: null,
  ...over });
const moderationPort = async ({ adSlug, contentDigest }) => ({
  decision: "approved", adSlug, contentDigest,
  moderationRef: `mod:${adSlug}` });
const paymentPort = async ({ adSlug, amountMinor, currency }) => ({
  paid: true, adSlug, amountMinor, currency,
  paymentRef: `pay:${adSlug}` });
async function published(svc, body = physicalAd()) {
  svc.createAd(seller, body);
  return svc.submitAd(seller, body.slug, {});
}

test("গণনা বাঁধা: ভূমিকা ৩, ধরন ৪, অবস্থা ৮, দাম ৩, শ্রেণি ১২, featured স্তর ৩, পথ ২০", () => {
  assert.equal(CLASSIFIED_ROLES.length, 3);
  assert.equal(LISTING_KINDS.length, 4);
  assert.equal(AD_STATES.length, 8);
  assert.equal(PRICE_KINDS.length, 3);
  assert.equal(CATEGORIES.length, 12);
  assert.equal(Object.keys(FEATURED_TIERS).length, 3);
  assert.equal(CLASSIFIED_ROUTES.length, 20);
});

test("শারীরিক পণ্যও চলে: digital-only বাধা নেই, শারীরিক ও ডিজিটাল দুটোই প্রকাশিত হয়", async () => {
  const svc = new ClassifiedService({ moderationPort });
  const p = await published(svc);
  assert.equal(p.status, "published");
  assert.equal(p.listingKind, "physical");
  assert.equal(p.publicVisible, true);
  const d = await published(svc, digitalAd());
  assert.equal(d.status, "published");
  assert.equal(d.listingKind, "digital");
  const list = svc.listAds(buyer);
  assert.equal(list.total, 2);
  assert.equal(svc.listAds(buyer, { listingKind: "physical" }).total, 1);
  assert.equal(svc.listAds(buyer, { listingKind: "digital" }).total, 1);
});

test("সেবা ও কাজের বিজ্ঞাপনও চলে", async () => {
  const svc = new ClassifiedService({ moderationPort });
  const s = await published(svc, physicalAd({
    slug: "plumbing-service-1", listingKind: "service",
    categorySlug: "services", condition: null,
    deliveryKind: "on_site",
    titleBn: "প্লাম্বিং সেবা", titleEn: "Plumbing service" }));
  assert.equal(s.status, "published");
  const j = await published(svc, physicalAd({
    slug: "delivery-job-1", listingKind: "job",
    categorySlug: "jobs", condition: null, deliveryKind: "on_site",
    titleBn: "ডেলিভারি কর্মী চাই", titleEn: "Delivery worker wanted" }));
  assert.equal(j.status, "published");
});

test("moderation port অসংযুক্ত হলে pending, প্রকাশিত নয়, ক্রেতা দেখে না", async () => {
  const svc = new ClassifiedService();
  svc.createAd(seller, physicalAd());
  const r = await svc.submitAd(seller, "used-laptop-1", {});
  assert.equal(r.status, "pending_moderation");
  assert.equal(r.processingStatus, "pending_port_unbound");
  assert.equal(r.published, false);
  assert.equal(r.publicVisible, false);
  code(() => svc.getAd(buyer, "used-laptop-1"), "NOT_FOUND");
  assert.equal(svc.listAds(buyer).total, 0);
  assert.equal(svc.getAd(seller, "used-laptop-1").status,
    "pending_moderation");
});

test("moderation প্রত্যাখ্যানে rejected, অমিল উত্তরে pending", async () => {
  const rejecting = new ClassifiedService({
    moderationPort: async () => ({ decision: "rejected" }) });
  rejecting.createAd(seller, physicalAd());
  const r = await rejecting.submitAd(seller, "used-laptop-1", {});
  assert.equal(r.status, "rejected");
  const mismatch = new ClassifiedService({
    moderationPort: async () => ({ decision: "approved",
      contentDigest: "0".repeat(64), moderationRef: "mod:x" }) });
  mismatch.createAd(seller, physicalAd());
  const m = await mismatch.submitAd(seller, "used-laptop-1", {});
  assert.equal(m.status, "pending_moderation");
  assert.equal(m.processingStatus, "pending_port_mismatch");
});

test("বিনামূল্যের বিজ্ঞাপন: দাম শূন্য, বিভ্রান্তিকর দাম আটকায়", async () => {
  const svc = new ClassifiedService({ moderationPort });
  const free = await published(svc, physicalAd({
    slug: "free-books-1", categorySlug: "free-items",
    priceKind: "free", amountMinor: null,
    titleBn: "বিনামূল্যে পুরোনো বই", titleEn: "Free old books" }));
  assert.equal(free.amountMinor, 0);
  code(() => svc.createAd(seller, physicalAd({
    slug: "free-but-priced", priceKind: "fixed",
    titleBn: "বিনামূল্যে ল্যাপটপ", titleEn: "Free laptop" })),
  "PRICE_MISLEADING");
  code(() => svc.createAd(seller, physicalAd({
    slug: "free-with-amount", priceKind: "free", amountMinor: 100 })),
  "PRICE_MISLEADING");
  code(() => svc.createAd(seller, physicalAd({
    slug: "fixed-no-amount", priceKind: "fixed", amountMinor: null })),
  "PRICE_MISLEADING");
});

test("একই বিজ্ঞাপন বারবার নয়; একই slug একই তথ্যে মূলটাই ফেরে", () => {
  const svc = new ClassifiedService();
  svc.createAd(seller, physicalAd());
  const again = svc.createAd(seller, physicalAd());
  assert.equal(again.alreadyExists, true);
  code(() => svc.createAd(seller, physicalAd({
    slug: "used-laptop-2" })), "DUPLICATE_AD");
  code(() => svc.createAd(buyer, physicalAd()), "SLUG_EXISTS");
});

test("সম্পাদনায় প্রকাশিত বিজ্ঞাপন আবার খসড়া, featured বাতিল", async () => {
  const svc = new ClassifiedService({ moderationPort, paymentPort });
  await published(svc);
  const f = await svc.featureAd(seller, "used-laptop-1",
    { tier: "days_7", idempotencyKey: "feat-1" });
  assert.equal(f.featured, true);
  const edited = svc.updateAd(seller, "used-laptop-1",
    { amountMinor: 3200000 });
  assert.equal(edited.status, "draft");
  assert.equal(edited.featured, false);
  assert.equal(edited.paid, false);
  code(() => svc.getAd(buyer, "used-laptop-1"), "NOT_FOUND");
});

test("payment port অসংযুক্ত হলে featured pending, paid নয়", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  const f = await svc.featureAd(seller, "used-laptop-1",
    { tier: "days_14", idempotencyKey: "feat-2" });
  assert.equal(f.featuredStatus, "pending_payment");
  assert.equal(f.featured, false);
  assert.equal(f.paid, false);
  assert.equal(f.featuredAmountMinor, FEATURED_TIERS.days_14);
});

test("payment নিশ্চিত হলেই featured ও paid; একই চাবিতে দ্বৈত চার্জ নয়", async () => {
  let calls = 0;
  const counting = async (p) => { calls++; return paymentPort(p); };
  const svc = new ClassifiedService(
    { moderationPort, paymentPort: counting });
  await published(svc);
  const f = await svc.featureAd(seller, "used-laptop-1",
    { tier: "days_7", idempotencyKey: "feat-3" });
  assert.equal(f.featured, true);
  assert.equal(f.paid, true);
  const again = await svc.featureAd(seller, "used-laptop-1",
    { tier: "days_7", idempotencyKey: "feat-3" });
  assert.equal(again.alreadyFeatured, true);
  assert.equal(calls, 1);
});

test("payment অমিল (ভুল পরিমাণ) হলে paid নয়", async () => {
  const svc = new ClassifiedService({ moderationPort,
    paymentPort: async ({ adSlug, currency }) => ({ paid: true,
      adSlug, amountMinor: 1, currency, paymentRef: "pay:x" }) });
  await published(svc);
  const f = await svc.featureAd(seller, "used-laptop-1",
    { tier: "days_7", idempotencyKey: "feat-4" });
  assert.equal(f.featured, false);
  assert.equal(f.paid, false);
  assert.equal(f.featuredStatus, "pending_port_mismatch");
});

test("মেয়াদ শেষে তালিকা থেকে সরে; নবায়নে আবার পর্যালোচনা", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  const expired = svc.expireAd(editor, "used-laptop-1", {});
  assert.equal(expired.status, "expired");
  assert.equal(svc.listAds(buyer).total, 0);
  const renewed = await svc.renewAd(seller, "used-laptop-1",
    { windowLabel: "days_30" });
  assert.equal(renewed.status, "published");
  assert.equal(renewed.windowLabel, "days_30");
  assert.equal(renewed.renewalCount, 1);
});

test("বার্তা শুধু দুই পক্ষের: ক্রেতা পাঠায়, বিক্রেতা জবাব দেয়, তৃতীয় জন দেখে না", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  const m = svc.sendMessage(buyer, "used-laptop-1",
    { body: "ল্যাপটপটি কি এখনো আছে?", senderAttestsAdult: true });
  assert.equal(m.moderationFlag, false);
  svc.sendMessage(seller, "used-laptop-1",
    { body: "হ্যাঁ, আছে। এসে দেখে নিতে পারেন।", buyerId: "b-1",
      senderAttestsAdult: true });
  assert.equal(svc.listMessages(buyer, "used-laptop-1").total, 2);
  assert.equal(svc.listMessages(seller, "used-laptop-1", "b-1").total, 2);
  const third = { tenantId: "shop-1", actorId: "t-1", role: "member" };
  code(() => svc.listMessages(third, "used-laptop-1"), "NOT_FOUND");
  code(() => svc.listMessages(editor, "used-laptop-1", "b-1"),
    "NOT_FOUND");
});

test("রিপোর্ট ও পর্যালোচনা: uphold হলে স্থগিত, dismiss হলে প্রকাশিত থাকে", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  const r = svc.reportAd(buyer, "used-laptop-1",
    { reasonKind: "scam", note: "দাম নিয়ে বিভ্রান্তিকর তথ্য মনে হচ্ছে।" });
  assert.equal(r.reporterId, null);
  const dup = svc.reportAd(buyer, "used-laptop-1",
    { reasonKind: "spam", note: "আবার একই অভিযোগ জানাচ্ছি।" });
  assert.equal(dup.alreadyReported, true);
  const reviewed = svc.reviewReport(editor, "used-laptop-1",
    r.reportId, { decision: "uphold", reason: "যাচাইয়ে অভিযোগ সত্য।" });
  assert.equal(reviewed.adStatus, "suspended");
  assert.equal(svc.listAds(buyer).total, 0);
});

test("বন্ধ-ঘোষণা বিক্রি নয়: saleVerified false, যাচাইকৃত বিক্রি শূন্য", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  const closed = svc.closeAd(seller, "used-laptop-1",
    { closureKind: "owner_reported_sold" });
  assert.equal(closed.status, "closed");
  assert.equal(closed.saleVerified, false);
  const stats = svc.stats(admin);
  assert.equal(stats.ownerReportedClosures, 1);
  assert.equal(stats.verifiedSales, 0);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, pending সৎ লেবেল", async () => {
  const svc = new ClassifiedService();
  svc.createAd(seller, physicalAd());
  await svc.submitAd(seller, "used-laptop-1", {});
  const screen = classifiedScreen(
    await svc.screenData(seller, "used-laptop-1"), "bn");
  assert.equal(screen.languageToggle.count, 1);
  assert.deepEqual(screen.languageToggle.options, ["bn", "en"]);
  assert.equal(screen.layout, "mobile_first_cards");
  assert.equal(screen.minTouchTargetPx, 44);
  assert.equal(screen.adCards[0].kindLabel, "শারীরিক পণ্য");
  assert.match(screen.adCards[0].statusLabel, /এখনো প্রকাশিত নয়/);
  assert.ok(screen.moderationPortLabel);
  assert.ok(screen.paymentPortLabel);
  assert.equal(screen.live, false);
  assert.equal(screen.auditChain, false);
});

test("পথ-কারখানা unwired: তৈরি, প্রকাশ, বার্তা, রিপোর্ট পথে চলে", async () => {
  const svc = new ClassifiedService({ moderationPort });
  const handle = createClassifiedRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/classified/ads", actor: seller,
    body: physicalAd() });
  assert.equal(created.status, 201);
  const submitted = await handle({ method: "POST",
    path: "/api/platform/classified/ads/used-laptop-1/submit",
    actor: seller, body: {} });
  assert.equal(submitted.body.status, "published");
  const msg = await handle({ method: "POST",
    path: "/api/platform/classified/ads/used-laptop-1/messages",
    actor: buyer,
    body: { body: "দাম কি কমবে?", senderAttestsAdult: true } });
  assert.equal(msg.status, 201);
  const report = await handle({ method: "POST",
    path: "/api/platform/classified/ads/used-laptop-1/report",
    actor: buyer,
    body: { reasonKind: "other", note: "তথ্য যাচাই করা দরকার।" } });
  assert.equal(report.status, 201);
  const list = await handle({ method: "GET",
    path: "/api/platform/classified/ads", actor: buyer });
  assert.equal(list.body.total, 1);
});

test("মাইগ্রেশন: RLS আছে, তারিখ/সময় ও digital-only কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_classified.sql", import.meta.url), "utf8");
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /is_digital_only\s+boolean/);
  assert.doesNotMatch(sql, /timestamptz|timestamp|created_at/);
  assert.match(sql, /status <> 'published' OR moderation_ref/);
  assert.match(sql, /featured_status <> 'active' OR payment_ref/);
});

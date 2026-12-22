import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DirectoryService, DIRECTORY_ROUTES, directoryScreen,
  createDirectoryRoutes, errorMessages } from "../index.js";

const manager = { tenantId: "t1", actorId: "mgr1", role: "directory_manager" };
const manager2 = { tenantId: "t2", actorId: "mgr2", role: "directory_manager" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer", developerSlug: "rahim-dev" };
const owner = { tenantId: "t9", actorId: "site1", role: "site_owner" };
const visitor = { role: "visitor" };
const base = (over = {}) => ({
  slug: "green-school-theme", kind: "theme",
  titleBn: "সবুজ স্কুল থিম", titleEn: "Green School Theme",
  summaryBn: "স্কুলের জন্য থিম", summaryEn: "A theme for schools",
  categories: ["education"], tags: ["school", "green"],
  visibility: "public", reviewState: "approved", publishState: "published",
  approvalRef: "review-decision-1", version: "1.2.0",
  compatibility: { platformMin: "1.0.0" },
  price: { type: "free" },
  developer: { slug: "rahim-dev", displayName: "Rahim", actorId: "dev1" },
  ...over });
const seeded = (opts = {}) => {
  const s = new DirectoryService(opts);
  s.syncListing(manager, base());
  s.syncListing(manager, base({ slug: "pay-plugin", kind: "plugin",
    titleBn: "পেমেন্ট প্লাগইন", titleEn: "Pay Plugin", summaryBn: "টাকা নেওয়ার ব্যবস্থা", summaryEn: "Take payments",
    categories: ["commerce"], tags: ["payment"],
    price: { type: "paid", amountMinor: 49900, currency: "BDT" } }));
  s.syncListing(manager2, base({ slug: "exam-app", kind: "app",
    titleBn: "পরীক্ষা অ্যাপ", titleEn: "Exam App", summaryBn: "পরীক্ষার প্রস্তুতি", summaryEn: "Exam preparation",
    categories: ["education"], tags: ["exam"],
    developer: { slug: "karim-dev", displayName: "Karim", actorId: "dev9" } }));
  return s;
};

test("প্রকাশ্য তালিকা: শুধু অনুমোদিত+প্রকাশিত, বাকি সব বাইরে", async () => {
  const s = seeded();
  const hidden = [
    base({ slug: "private-one", visibility: "private" }),
    base({ slug: "draft-one", reviewState: "draft", publishState: "unpublished", approvalRef: null }),
    base({ slug: "rejected-one", reviewState: "rejected", publishState: "unpublished", approvalRef: null }),
    base({ slug: "yanked-one", publishState: "yanked" }),
    base({ slug: "unpublished-one", publishState: "unpublished" }),
  ];
  for (const h of hidden) s.syncListing(manager, h);
  const list = await s.listListings(visitor, {});
  assert.equal(list.total, 3);
  assert.deepEqual(list.listings.map((l) => l.slug).sort(),
    ["exam-app", "green-school-theme", "pay-plugin"]);
  for (const h of hidden)
    await assert.rejects(() => s.getListing(visitor, h.slug),
      (e) => e.code === "NOT_FOUND", h.slug);
  assert.equal(s.categories().total, 3);
});

test("অনুমোদন-বাঁধন: প্রমাণ ছাড়া approved/published নয়, ডেভেলপার sync নয়", () => {
  const s = new DirectoryService();
  assert.throws(() => s.syncListing(manager, base({ approvalRef: null })),
    (e) => e.code === "APPROVAL_REQUIRED");
  assert.throws(() => s.syncListing(manager, base({
    reviewState: "draft", approvalRef: null, publishState: "published" })),
    (e) => e.code === "APPROVAL_REQUIRED");
  assert.throws(() => s.syncListing(dev, base()), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.syncListing(owner, base()), (e) => e.code === "FORBIDDEN");
});

test("বিভাগ/ট্যাগ/খোঁজ/ছাঁকনি/ক্রম আসল তথ্য থেকে", async () => {
  const s = seeded();
  const cats = s.categories();
  assert.deepEqual(cats.categories,
    [{ name: "education", count: 2 }, { name: "commerce", count: 1 }]);
  assert.deepEqual(cats.prices, { free: 2, paid: 1 });
  assert.equal((await s.listListings(visitor, { category: "education" })).total, 2);
  assert.equal((await s.listListings(visitor, { tag: "payment" })).total, 1);
  assert.equal((await s.listListings(visitor, { kind: "app" })).total, 1);
  assert.equal((await s.listListings(visitor, { price: "paid" })).total, 1);
  assert.equal((await s.listListings(visitor, { q: "স্কুল" })).total, 1);
  assert.equal((await s.listListings(visitor, { q: "EXAM" })).total, 1);
  assert.equal((await s.listListings(visitor, { q: "নেই" })).total, 0);
  const byPrice = await s.listListings(visitor, { sort: "price_desc" });
  assert.equal(byPrice.listings[0].slug, "pay-plugin");
  const page = await s.listListings(visitor, { sort: "name", limit: 2, offset: 2 });
  assert.equal(page.total, 3); assert.equal(page.listings.length, 1);
  await assert.rejects(() => s.listListings(visitor, { sort: "paid_rank" }),
    (e) => e.code === "VALIDATION");
  await assert.rejects(() => s.listListings(visitor, { limit: 500 }),
    (e) => e.code === "VALIDATION");
});

test("মূল্য সৎ: free বিনামূল্যে, paid অধিকার port ছাড়া pending, ভুয়া owned নয়", async () => {
  const s = seeded();
  const paid = await s.getListing(owner, "pay-plugin");
  assert.deepEqual(paid.price, { type: "paid", amountMinor: 49900, currency: "BDT" });
  assert.equal(paid.entitlement.state, "pending");
  assert.equal((await s.getListing(visitor, "pay-plugin")).entitlement.state, "sign_in");
  assert.equal((await s.getListing(owner, "green-school-theme")).entitlement.state, "free");
  const bound = seeded({ entitlementChecker: async ({ slug }) => ({ owned: slug === "pay-plugin" }) });
  assert.equal((await bound.getListing(owner, "pay-plugin")).entitlement.state, "owned");
  const broken = seeded({ entitlementChecker: async () => { throw new Error("down"); } });
  assert.equal((await broken.getListing(owner, "pay-plugin")).entitlement.state, "pending");
  const garbage = seeded({ entitlementChecker: async () => ({ owned: "yes" }) });
  assert.equal((await garbage.getListing(owner, "pay-plugin")).entitlement.state, "pending");
});

test("রেটিং: install port ছাড়া সৎ খালি, ভুয়া সংখ্যা/ডাউনলোড নেই", async () => {
  const s = seeded();
  const item = await s.getListing(visitor, "green-school-theme");
  assert.deepEqual(item.rating,
    { state: "unavailable", average: null, count: null, distribution: null });
  assert.ok(!("downloads" in item) && !("installCount" in item));
  await assert.rejects(() => s.submitReview(owner, "green-school-theme", { stars: 5 }),
    (e) => e.code === "INSTALL_UNBOUND" && e.status === 503);
  assert.deepEqual(s.listReviews("green-school-theme"),
    { slug: "green-school-theme", rating: item.rating, reviews: [], total: null });
});

test("পর্যালোচনা শুধু যাচাইকৃত বসানো থেকে, হিসাব আসল", async () => {
  const s = seeded({ installVerifier: async ({ actorId }) =>
    ({ verifiedInstall: actorId !== "stranger" }) });
  const item = await s.getListing(visitor, "green-school-theme");
  assert.deepEqual(item.rating, { state: "empty", average: null, count: 0,
    distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
  await assert.rejects(() => s.submitReview(
    { tenantId: "t9", actorId: "stranger", role: "site_owner" },
    "green-school-theme", { stars: 5 }), (e) => e.code === "REVIEW_NOT_VERIFIED");
  await assert.rejects(() => s.submitReview(dev, "green-school-theme", { stars: 5 }),
    (e) => e.code === "SELF_REVIEW");
  await s.submitReview(owner, "green-school-theme", { stars: 5, text: "ভালো" });
  const second = { tenantId: "t8", actorId: "site2", role: "site_owner" };
  const r2 = await s.submitReview(second, "green-school-theme", { stars: 3 });
  assert.equal(r2.rating.count, 2); assert.equal(r2.rating.average, 4);
  const again = await s.submitReview(owner, "green-school-theme", { stars: 1 });
  assert.equal(again.duplicate, true); assert.equal(again.rating.count, 2);
  assert.equal(again.rating.average, 2);
  const reviews = s.listReviews("green-school-theme");
  assert.equal(reviews.total, 2);
  assert.ok(!JSON.stringify(reviews).includes("site1"));
  const sorted = await s.listListings(visitor, { sort: "rating" });
  assert.equal(sorted.listings[0].slug, "green-school-theme");
});

test("ডেভেলপার প্রোফাইল স্লাগে, ব্যক্তিগত তথ্য ছাড়া", async () => {
  const s = seeded();
  s.syncListing(manager, base({ slug: "secret-theme", visibility: "private" }));
  const profile = await s.developerProfile(visitor, "rahim-dev");
  assert.equal(profile.total, 2);
  assert.equal(profile.developer.url, "/directory/developers/rahim-dev");
  assert.ok(!JSON.stringify(profile).includes("secret-theme"));
  assert.ok(!JSON.stringify(profile).includes("dev1"));
  await assert.rejects(() => s.developerProfile(visitor, "nobody-dev"),
    (e) => e.code === "NOT_FOUND");
});

test("রিপোর্ট প্রবাহ: জমা, দ্বৈত, পরিচালকের সারি, মীমাংসা", () => {
  const s = seeded();
  const r = s.reportListing(owner, "pay-plugin", { reason: "misleading", details: "দাবি মেলে না" });
  assert.equal(r.status, "open");
  const dup = s.reportListing(owner, "pay-plugin", { reason: "misleading" });
  assert.equal(dup.duplicate, true); assert.equal(dup.reportRef, r.reportRef);
  assert.equal(s.myReports(owner).total, 1);
  assert.equal(s.listReports(manager).total, 1);
  assert.equal(s.listReports(manager2).total, 0);
  const done = s.resolveReport(manager, r.reportRef, { status: "reviewed", note: "দেখা হয়েছে" });
  assert.equal(done.status, "reviewed");
  assert.throws(() => s.resolveReport(manager, r.reportRef, { status: "dismissed" }),
    (e) => e.code === "INVALID_STATE");
  assert.throws(() => s.reportListing(visitor, "pay-plugin", { reason: "spam" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.reportListing(owner, "pay-plugin", { reason: "রাগ" }),
    (e) => e.code === "VALIDATION");
});

test("প্রত্যাহার: তালিকা ও সরাসরি ঠিকানা থেকে সরে, ইতিহাস থাকে", async () => {
  const s = seeded();
  s.syncListing(manager, base({ price: { type: "paid", amountMinor: 1000, currency: "BDT" },
    version: "1.3.0" }));
  const detail = await s.getListing(visitor, "green-school-theme");
  assert.equal(detail.price.type, "paid"); assert.equal(detail.version, "1.3.0");
  assert.ok(detail.history.some((h) => h.event === "price"));
  assert.ok(detail.history.some((h) => h.event === "version"));
  assert.equal(s.withdrawListing(manager, "green-school-theme", "নিরাপত্তা সমস্যা").withdrawn, true);
  assert.equal((await s.listListings(visitor, {})).total, 2);
  await assert.rejects(() => s.getListing(visitor, "green-school-theme"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.getPrivate(dev, "green-school-theme").withdrawReason, "নিরাপত্তা সমস্যা");
  assert.equal(s.withdrawListing(manager, "green-school-theme", "আবার").duplicate, true);
});

test("দ্বৈত sync একই ফল, ইতিহাস দ্বিগুণ নয়", () => {
  const s = new DirectoryService();
  s.syncListing(manager, base({ idempotencyKey: "sync-1" }));
  const dup = s.syncListing(manager, base({ idempotencyKey: "sync-1" }));
  assert.equal(dup.duplicate, true);
  assert.equal(s.stats(admin).listings, 1);
});

test("পর্দা: মোবাইল-প্রথম, এক ভাষা-বদল, সৎ খালি, pending দেখায়", async () => {
  const empty = directoryScreen({ listings: [] }, "bn");
  assert.equal(empty.layout, "mobile-first");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.emptyLabel.includes("কোনো অনুমোদিত"));
  const s = seeded();
  const list = await s.listListings(owner, {});
  const screen = directoryScreen({ listings: list.listings, total: list.total }, "en");
  const paid = screen.cards.find((c) => c.slug === "pay-plugin");
  assert.equal(paid.entitlementLabel, "Ownership check pending");
  assert.equal(paid.ratingLabel, "Ratings are not available yet");
  assert.equal(paid.url, "/directory/pay-plugin");
  assert.equal(paid.developer.url, "/directory/developers/rahim-dev");
});

test("পথ-কারখানা: স্লাগ ঠিকানা, বাংলা-ইংরেজি ত্রুটি, গণনা", async () => {
  const s = seeded();
  const handle = createDirectoryRoutes(s);
  assert.equal(DIRECTORY_ROUTES.length, 17);
  const list = await handle({ method: "GET", path: "/api/developer/directory",
    actor: visitor, query: { locale: "bn" } });
  assert.equal(list.status, 200); assert.equal(list.body.total, 3);
  assert.equal(list.body.screen.languageToggle.count, 1);
  const detail = await handle({ method: "GET",
    path: "/api/developer/directory/pay-plugin", actor: owner });
  assert.equal(detail.body.listing.entitlement.state, "pending");
  const missing = await handle({ method: "GET",
    path: "/api/developer/directory/nope-nope", actor: visitor });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn && missing.body.error.messages.en);
  const cats = await handle({ method: "GET",
    path: "/api/developer/directory/categories", actor: visitor });
  assert.equal(cats.body.total, 3);
  assert.ok(errorMessages("INSTALL_UNBOUND").bn.length > 0);
});

test("মাইগ্রেশন পাঠে: RLS জোরপূর্বক, ডাউনলোড কলাম নেই, down আছে", () => {
  const sql = readFileSync(new URL("../migrations/0001_directory.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_directory.down.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 8);
  assert.ok(sql.includes("publish_state <> 'published' OR review_state = 'approved'"));
  assert.ok(!/download|install_count/.test(sql.replace(/--.*$/gm, "")));
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 8);
  const s = seeded();
  assert.deepEqual([s.stats(admin).customers, s.stats(admin).revenue, s.stats(admin).pilot],
    [0, 0, 0]);
});

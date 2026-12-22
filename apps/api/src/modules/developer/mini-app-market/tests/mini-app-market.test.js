import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MiniAppMarketService, MINI_APP_MARKET_ROUTES, miniAppMarketScreen,
  miniAppConsentScreen, createMiniAppMarketRoutes, errorMessages }
  from "../index.js";

const manager = { tenantId: "t1", actorId: "mgr1", role: "market_manager", ageBand: "adult" };
const manager2 = { tenantId: "t2", actorId: "mgr2", role: "market_manager", ageBand: "adult" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin", ageBand: "adult" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer",
  developerSlug: "rahim-dev", ageBand: "adult" };
const member = { tenantId: "t9", actorId: "user1", role: "member", ageBand: "adult" };
const teen = { tenantId: "t9", actorId: "teen1", role: "member", ageBand: "teen" };
const child = { tenantId: "t9", actorId: "kid1", role: "member", ageBand: "child" };
const unknown = { tenantId: "t9", actorId: "who1", role: "member" };
const visitor = { role: "visitor" };
const base = (over = {}) => ({
  slug: "school-notes", titleBn: "স্কুল নোট", titleEn: "School Notes",
  summaryBn: "পড়ার নোট রাখার অ্যাপ", summaryEn: "Keep study notes",
  categories: ["education"], tags: ["notes", "school"],
  visibility: "public", reviewState: "approved", publishState: "published",
  approvalRef: "review-decision-1", version: "1.2.0", ageRating: "everyone",
  permissions: ["profile.read", "storage.private"],
  price: { type: "free" },
  developer: { slug: "rahim-dev", displayName: "Rahim", actorId: "dev1" },
  ...over });
const seeded = (opts = {}) => {
  const s = new MiniAppMarketService(opts);
  s.syncListing(manager, base());
  s.syncListing(manager, base({ slug: "pay-helper", titleBn: "টাকার হিসাব",
    titleEn: "Pay Helper", summaryBn: "হিসাব রাখুন", summaryEn: "Track money",
    categories: ["finance"], tags: ["money"], ageRating: "adult",
    permissions: ["profile.read", "payments.request", "location.read"],
    price: { type: "paid", amountMinor: 49900, currency: "BDT" } }));
  s.syncListing(manager2, base({ slug: "exam-quiz", titleBn: "পরীক্ষার কুইজ",
    titleEn: "Exam Quiz", summaryBn: "কুইজ খেলুন", summaryEn: "Play quizzes",
    categories: ["education"], tags: ["exam"], ageRating: "teen",
    permissions: ["profile.read", "notifications.send", "network.external"],
    developer: { slug: "karim-dev", displayName: "Karim", actorId: "dev9" } }));
  return s;
};

test("বাজারের তালিকা: শুধু অনুমোদিত+প্রকাশিত, বাকি সব বাইরে", async () => {
  const s = seeded();
  const hidden = [
    base({ slug: "private-one", visibility: "private" }),
    base({ slug: "draft-one", reviewState: "draft", publishState: "unpublished", approvalRef: null }),
    base({ slug: "rejected-one", reviewState: "rejected", publishState: "unpublished", approvalRef: null }),
    base({ slug: "yanked-one", publishState: "yanked" }),
    base({ slug: "unpublished-one", publishState: "unpublished" }),
  ];
  for (const h of hidden) s.syncListing(manager, h);
  const list = await s.listListings(member, {});
  assert.equal(list.total, 3);
  assert.deepEqual(list.listings.map((l) => l.slug).sort(),
    ["exam-quiz", "pay-helper", "school-notes"]);
  for (const h of hidden)
    await assert.rejects(() => s.getListing(member, h.slug),
      (e) => e.code === "NOT_FOUND", h.slug);
  assert.equal(s.categories(member).total, 3);
});

test("শিশু-নিরাপত্তা: অজানা বয়স ও শিশু শুধু everyone, teen সীমা পর্যন্ত", async () => {
  const s = seeded();
  for (const who of [visitor, unknown, child]) {
    const list = await s.listListings(who, {});
    assert.deepEqual(list.listings.map((l) => l.slug), ["school-notes"]);
    assert.equal(s.categories(who).total, 1);
    await assert.rejects(() => s.getListing(who, "pay-helper"),
      (e) => e.code === "NOT_FOUND");
    await assert.rejects(() => s.getListing(who, "exam-quiz"),
      (e) => e.code === "NOT_FOUND");
  }
  const teenList = await s.listListings(teen, {});
  assert.deepEqual(teenList.listings.map((l) => l.slug).sort(),
    ["exam-quiz", "school-notes"]);
  assert.equal((await s.listListings(member, {})).total, 3);
  // খোঁজ/ছাঁকনি দিয়েও বয়স-অনুপযুক্ত বের হয় না
  assert.equal((await s.listListings(child, { q: "Pay" })).total, 0);
  assert.equal((await s.listListings(unknown, { ageRating: "adult" })).total, 0);
  assert.equal((await s.listListings(child, { permission: "payments.request" })).total, 0);
});

test("অনুমোদন-বাঁধন ও বয়স-অনুমতি সীমা: প্রমাণ ছাড়া প্রকাশ নয়", () => {
  const s = new MiniAppMarketService();
  assert.throws(() => s.syncListing(manager, base({ approvalRef: null })),
    (e) => e.code === "APPROVAL_REQUIRED");
  assert.throws(() => s.syncListing(manager, base({
    reviewState: "draft", approvalRef: null, publishState: "published" })),
    (e) => e.code === "APPROVAL_REQUIRED");
  assert.throws(() => s.syncListing(dev, base()), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.syncListing(member, base()), (e) => e.code === "FORBIDDEN");
  // everyone তালিকায় সংবেদনশীল/মাঝারি অনুমতি নয়; teen-এ payments নয়
  assert.throws(() => s.syncListing(manager,
    base({ permissions: ["location.read"] })), (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager,
    base({ permissions: ["network.external"] })), (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({ ageRating: "teen",
    permissions: ["payments.request"] })), (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager,
    base({ permissions: ["root.access"] })), (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({ ageRating: "all" })),
    (e) => e.code === "VALIDATION");
});

test("বিভাগ/ট্যাগ/খোঁজ/ছাঁকনি/ক্রম আসল তথ্য থেকে", async () => {
  const s = seeded();
  const cats = s.categories(member);
  assert.deepEqual(cats.categories,
    [{ name: "education", count: 2 }, { name: "finance", count: 1 }]);
  assert.deepEqual(cats.prices, { free: 2, paid: 1 });
  assert.equal((await s.listListings(member, { category: "education" })).total, 2);
  assert.equal((await s.listListings(member, { tag: "money" })).total, 1);
  assert.equal((await s.listListings(member, { price: "paid" })).total, 1);
  assert.equal((await s.listListings(member, { ageRating: "teen" })).total, 1);
  assert.equal((await s.listListings(member,
    { permission: "location.read" })).total, 1);
  assert.equal((await s.listListings(member, { q: "স্কুল" })).total, 1);
  assert.equal((await s.listListings(member, { q: "QUIZ" })).total, 1);
  assert.deepEqual((await s.listListings(member, { sort: "price_desc" }))
    .listings.map((l) => l.slug)[0], "pay-helper");
  await assert.rejects(() => s.listListings(member, { sort: "paid_first" }),
    (e) => e.code === "VALIDATION");
  const page = await s.listListings(member, { limit: 2, offset: 2 });
  assert.equal(page.total, 3); assert.equal(page.listings.length, 1);
});

test("মূল্য সৎ: অধিকার port অসংযুক্ত/ব্যর্থ হলে pending, ভুয়া owned নয়", async () => {
  const s = seeded();
  const paid = await s.getListing(member, "pay-helper");
  assert.deepEqual(paid.price, { type: "paid", amountMinor: 49900, currency: "BDT" });
  assert.equal(paid.entitlement.state, "pending");
  assert.equal(paid.installState, "entitlement_pending");
  assert.equal((await s.getListing(visitor, "school-notes")).entitlement.state, "free");
  const broken = seeded({ entitlementChecker: async () => { throw new Error("x"); } });
  assert.equal((await broken.getListing(member, "pay-helper")).entitlement.state, "pending");
  const owned = seeded({ entitlementChecker: async () => ({ owned: true }) });
  assert.equal((await owned.getListing(member, "pay-helper")).entitlement.state, "owned");
  const notOwned = seeded({ entitlementChecker: async () => ({ owned: false }) });
  assert.equal((await notOwned.getListing(member, "pay-helper")).entitlement.state,
    "not_owned");
});

test("সম্মতি-সারাংশ: অনুমতি, সংবেদনশীল সতর্কতা ও সৎ ইনস্টল-অবস্থা", async () => {
  const s = seeded();
  const summary = await s.consentSummary(member, "pay-helper");
  assert.equal(summary.consentRequired, true);
  assert.deepEqual(summary.sensitivePermissions,
    ["payments.request", "location.read"]);
  assert.equal(summary.permissions.length, 3);
  assert.ok(summary.permissions.every((p) => p.labelBn && p.labelEn));
  assert.equal(summary.installState, "entitlement_pending");
  const free = await s.consentSummary(member, "school-notes");
  assert.equal(free.installState, "unavailable"); // install port অসংযুক্ত
  assert.deepEqual(free.sensitivePermissions, []);
  await assert.rejects(() => s.consentSummary(visitor, "school-notes"),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.consentSummary(child, "pay-helper"),
    (e) => e.code === "NOT_FOUND");
});

test("ইনস্টল: সম্মতি ও হুবহু অনুমতি ছাড়া নয়, port অসংযুক্ত হলে সৎ ৫০৩", async () => {
  const s = seeded();
  await assert.rejects(() => s.install(member, "school-notes", {}),
    (e) => e.code === "CONSENT_REQUIRED" && e.status === 409);
  await assert.rejects(() => s.install(member, "school-notes",
    { consent: true, acknowledgedPermissions: ["profile.read"] }),
    (e) => e.code === "PERMISSION_MISMATCH");
  await assert.rejects(() => s.install(member, "school-notes",
    { consent: true, acknowledgedPermissions:
      ["profile.read", "storage.private", "location.read"] }),
    (e) => e.code === "PERMISSION_MISMATCH");
  await assert.rejects(() => s.install(member, "school-notes",
    { consent: true, acknowledgedPermissions: ["storage.private", "profile.read"] }),
    (e) => e.code === "INSTALL_UNBOUND" && e.status === 503);
  // ভুয়া ইনস্টল-রেকর্ড তৈরি হয়নি
  assert.equal(s.myInstalls(member).total, 0);
  assert.equal((await s.getListing(member, "school-notes")).installState, "unavailable");
  // paid: অধিকার pending হলে port থাকলেও ইনস্টল নয়
  const withPort = seeded({ installPort: async () => ({ installed: true }) });
  await assert.rejects(() => withPort.install(member, "pay-helper",
    { consent: true, acknowledgedPermissions:
      ["profile.read", "payments.request", "location.read"] }),
    (e) => e.code === "ENTITLEMENT_PENDING");
  assert.equal(withPort.myInstalls(member).total, 0);
});

test("ইনস্টল: আসল port সফল হলেই installed, দ্বৈত ইনস্টল একই রেকর্ড", async () => {
  let calls = 0;
  const s = seeded({ installPort: async (req) => {
    calls += 1;
    assert.equal(req.slug, "school-notes");
    assert.deepEqual(req.permissions.sort(), ["profile.read", "storage.private"]);
    return { installed: true };
  } });
  const first = await s.install(member, "school-notes",
    { consent: true, acknowledgedPermissions: ["profile.read", "storage.private"] });
  assert.equal(first.installed, true); assert.equal(first.duplicate, false);
  const again = await s.install(member, "school-notes", {});
  assert.equal(again.duplicate, true); assert.equal(again.installRef, first.installRef);
  assert.equal(calls, 1);
  assert.equal(s.myInstalls(member).total, 1);
  assert.equal((await s.getListing(member, "school-notes")).installState, "installed");
  // অন্য ভাড়াটে/ব্যবহারকারীর ইনস্টল দেখা যায় না
  assert.equal(s.myInstalls({ ...member, actorId: "user2" }).total, 0);
  assert.equal(s.myInstalls({ ...member, tenantId: "t8" }).total, 0);
  // port ব্যর্থ/অবোধ্য হলে ভুয়া installed নয়
  const failing = seeded({ installPort: async () => ({ installed: false }) });
  await assert.rejects(() => failing.install(member, "school-notes",
    { consent: true, acknowledgedPermissions: ["profile.read", "storage.private"] }),
    (e) => e.code === "INSTALL_UNBOUND");
  assert.equal(failing.myInstalls(member).total, 0);
});

test("রেটিং: যাচাই port ছাড়া unavailable ও সংখ্যা null, ডাউনলোড সংখ্যা নেই", async () => {
  const s = seeded();
  const listing = await s.getListing(member, "school-notes");
  assert.deepEqual(listing.rating,
    { state: "unavailable", average: null, count: null, distribution: null });
  for (const key of ["downloads", "downloadCount", "installs", "installCount"])
    assert.ok(!(key in listing), key);
  assert.deepEqual(s.listReviews(member, "school-notes"),
    { slug: "school-notes", rating: listing.rating, reviews: [], total: null });
  await assert.rejects(() => s.submitReview(member, "school-notes", { stars: 5 }),
    (e) => e.code === "INSTALL_UNBOUND" && e.status === 503);
});

test("পর্যালোচনা: শুধু যাচাইকৃত ইনস্টল, নিজেরটায় নয়, একজনের একটি", async () => {
  const s = seeded({ installVerifier: async ({ actorId }) =>
    ({ verifiedInstall: actorId === "user1" || actorId === "dev1" }) });
  assert.equal((await s.getListing(member, "school-notes")).rating.state, "empty");
  await assert.rejects(
    () => s.submitReview({ ...member, actorId: "user2" }, "school-notes", { stars: 5 }),
    (e) => e.code === "REVIEW_NOT_VERIFIED");
  await assert.rejects(() => s.submitReview(
    { tenantId: "t1", actorId: "dev1", role: "developer", ageBand: "adult" },
    "school-notes", { stars: 5 }), (e) => e.code === "SELF_REVIEW");
  const r1 = await s.submitReview(member, "school-notes", { stars: 4, text: "ভালো" });
  assert.equal(r1.rating.average, 4); assert.equal(r1.rating.count, 1);
  const r2 = await s.submitReview(member, "school-notes", { stars: 2 });
  assert.equal(r2.duplicate, true); assert.equal(r2.rating.count, 1);
  assert.equal(r2.rating.average, 2);
  const reviews = s.listReviews(member, "school-notes");
  assert.equal(reviews.total, 1);
  assert.ok(!JSON.stringify(reviews).includes("user1"));
});

test("ডেভেলপার প্রোফাইল স্লাগে, বয়স-ছাঁকা, ব্যক্তিগত তথ্য ছাড়া", async () => {
  const s = seeded();
  const profile = await s.developerProfile(member, "rahim-dev");
  assert.equal(profile.total, 2);
  assert.equal(profile.developer.url, "/mini-app-market/developers/rahim-dev");
  assert.ok(!JSON.stringify(profile).includes("dev1"));
  // শিশুর কাছে প্রাপ্তবয়স্ক তালিকা প্রোফাইলেও নেই
  assert.equal((await s.developerProfile(child, "rahim-dev")).total, 1);
  await assert.rejects(() => s.developerProfile(member, "nobody-dev"),
    (e) => e.code === "NOT_FOUND");
});

test("রিপোর্ট: জমা, দ্বৈত একই প্রাপ্তি, পরিচালকের সারি ও মীমাংসা", async () => {
  const s = seeded();
  const r = s.reportListing(member, "pay-helper", { reason: "misleading" });
  assert.equal(r.status, "open");
  const dup = s.reportListing(member, "pay-helper", { reason: "misleading" });
  assert.equal(dup.duplicate, true); assert.equal(dup.reportRef, r.reportRef);
  assert.equal(s.myReports(member).total, 1);
  assert.equal(s.listReports(manager).total, 1);
  assert.equal(s.listReports(manager2).total, 0);
  const done = s.resolveReport(manager, r.reportRef, { status: "actioned" });
  assert.equal(done.status, "actioned");
  assert.throws(() => s.resolveReport(manager, r.reportRef, { status: "dismissed" }),
    (e) => e.code === "INVALID_STATE");
  assert.throws(() => s.reportListing(member, "school-notes", { reason: "bad" }),
    (e) => e.code === "VALIDATION");
  // শিশু-নিরাপত্তা রিপোর্টের কারণ আছে
  assert.equal(s.reportListing(child, "school-notes",
    { reason: "child_safety" }).status, "open");
});

test("প্রত্যাহার ও হালনাগাদ: ইতিহাস, পুরোনো লিংক বন্ধ, দ্বৈত একই ফল", async () => {
  const s = seeded();
  s.syncListing(manager, base({ version: "1.3.0",
    price: { type: "paid", amountMinor: 10000, currency: "BDT" } }));
  const updated = await s.getListing(member, "school-notes");
  assert.equal(updated.version, "1.3.0");
  assert.ok(updated.history.some((h) => h.event === "version"));
  assert.ok(updated.history.some((h) => h.event === "price"));
  const dup = s.syncListing(manager, base({ version: "1.3.0",
    price: { type: "paid", amountMinor: 10000, currency: "BDT" },
    idempotencyKey: "k1" }));
  const dup2 = s.syncListing(manager, base({ version: "9.9.9", idempotencyKey: "k1" }));
  assert.equal(dup.duplicate, false); assert.equal(dup2.duplicate, true);
  assert.equal((await s.getListing(member, "school-notes")).version, "1.3.0");
  assert.equal(s.withdrawListing(manager, "school-notes", "ক্ষতিকর").withdrawn, true);
  await assert.rejects(() => s.getListing(member, "school-notes"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.getPrivate(dev, "school-notes").withdrawReason, "ক্ষতিকর");
  assert.equal(s.withdrawListing(manager, "school-notes", "আবার").duplicate, true);
});

test("পর্দা: মোবাইল-প্রথম, এক ভাষা-বদল, সৎ খালি ও সম্মতি-পর্দা", async () => {
  const s = seeded();
  const empty = miniAppMarketScreen({ listings: [], total: 0 }, "bn");
  assert.equal(empty.layout, "mobile-first");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.emptyLabel.includes("নেই"));
  const list = await s.listListings(member, {});
  const screen = miniAppMarketScreen(
    { listings: list.listings, facets: list.facets, total: list.total }, "en");
  const payCard = screen.cards.find((c) => c.slug === "pay-helper");
  assert.equal(payCard.url, "/mini-app-market/pay-helper");
  assert.equal(payCard.entitlementLabel, "Ownership check pending");
  assert.equal(payCard.ratingLabel, "Ratings are not available yet");
  assert.equal(payCard.ageLabel, "Age 18 and up");
  assert.ok(payCard.installLabel.includes("not installed"));
  const summary = await s.consentSummary(member, "pay-helper");
  const consent = miniAppConsentScreen(summary, "bn");
  assert.equal(consent.languageToggle.count, 1);
  assert.equal(consent.consentChecked, false);
  assert.ok(consent.sensitiveWarning);
  assert.equal(consent.permissions.length, 3);
  assert.ok(consent.permissions.some((p) => p.sensitive));
});

test("পথ-কারখানা: তালিকা, সম্মতি, ইনস্টলের সৎ ৫০৩ ও ত্রুটি দুই ভাষায়", async () => {
  const s = seeded();
  const handle = createMiniAppMarketRoutes(s);
  const list = await handle({ method: "GET",
    path: "/api/developer/mini-app-market", actor: child, query: {} });
  assert.equal(list.status, 200); assert.equal(list.body.total, 1);
  assert.equal(list.body.screen.cards.length, 1);
  const consent = await handle({ method: "GET",
    path: "/api/developer/mini-app-market/school-notes/install",
    actor: member, query: { locale: "en" } });
  assert.equal(consent.status, 200);
  assert.equal(consent.body.screen.locale, "en");
  const install = await handle({ method: "POST",
    path: "/api/developer/mini-app-market/school-notes/install", actor: member,
    body: { consent: true, acknowledgedPermissions: ["profile.read", "storage.private"] } });
  assert.equal(install.status, 503);
  assert.equal(install.body.error.code, "INSTALL_UNBOUND");
  assert.ok(install.body.error.messages.bn && install.body.error.messages.en);
  const missing = await handle({ method: "GET",
    path: "/api/developer/mini-app-market/pay-helper", actor: child, query: {} });
  assert.equal(missing.status, 404);
  assert.equal(MINI_APP_MARKET_ROUTES.length, 20);
  assert.ok(errorMessages("CONSENT_REQUIRED").bn);
});

test("মাইগ্রেশন পাঠে যাচাই ও পরিসংখ্যানে শূন্য", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_mini_app_market.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_mini_app_market.down.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 10);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 10);
  assert.equal((down.match(/^DROP TABLE/gm) ?? []).length, 10);
  assert.ok(!/download_count|install_count/.test(sql));
  assert.ok(sql.includes("verified_install boolean NOT NULL CHECK (verified_install)"));
  assert.ok(sql.includes("mini_app_market_permission_guard"));
  const s = seeded();
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0); assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.entitlementBound, false);
  assert.equal(stats.installBound, false);
  assert.equal(stats.installVerifyBound, false);
});

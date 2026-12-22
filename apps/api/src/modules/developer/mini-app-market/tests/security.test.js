import { test } from "node:test";
import assert from "node:assert/strict";
import { MiniAppMarketService, createMiniAppMarketRoutes } from "../index.js";

const manager = { tenantId: "t1", actorId: "mgr1", role: "market_manager", ageBand: "adult" };
const manager2 = { tenantId: "t2", actorId: "mgr2", role: "market_manager", ageBand: "adult" };
const admin2 = { tenantId: "t2", actorId: "root2", role: "super_admin", ageBand: "adult" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer",
  developerSlug: "rahim-dev", ageBand: "adult" };
const devOther = { tenantId: "t1", actorId: "dev2", role: "developer",
  developerSlug: "other-dev", ageBand: "adult" };
const member = { tenantId: "t9", actorId: "user1", role: "member", ageBand: "adult" };
const child = { tenantId: "t9", actorId: "kid1", role: "member", ageBand: "child" };
const base = (over = {}) => ({
  slug: "school-notes", titleBn: "স্কুল নোট", titleEn: "School Notes",
  summaryBn: "পড়ার নোট", summaryEn: "Study notes",
  categories: ["education"], tags: ["notes"],
  visibility: "public", reviewState: "approved", publishState: "published",
  approvalRef: "review-decision-1", version: "1.2.0", ageRating: "everyone",
  permissions: ["profile.read"],
  price: { type: "free" },
  developer: { slug: "rahim-dev", displayName: "Rahim", actorId: "dev1" },
  ...over });
const seeded = (opts = {}) => {
  const s = new MiniAppMarketService(opts);
  s.syncListing(manager, base());
  s.syncListing(manager, base({ slug: "adult-app", titleBn: "প্রাপ্তবয়স্ক অ্যাপ",
    titleEn: "Adult App", summaryBn: "শুধু প্রাপ্তবয়স্ক", summaryEn: "Adults only",
    categories: ["finance"], tags: ["adult"], ageRating: "adult",
    permissions: ["payments.request", "contacts.read"] }));
  s.syncListing(manager, base({ slug: "secret-draft", reviewState: "draft",
    publishState: "unpublished", approvalRef: null }));
  return s;
};

test("খোঁজ/ছাঁকনি/বিভাগ/ক্রম দিয়ে private, খসড়া বা প্রাপ্তবয়স্ক বের হয় না", async () => {
  const s = seeded();
  for (const who of [child, { role: "visitor" }, { ...member, ageBand: undefined }]) {
    for (const query of [{}, { q: "Adult" }, { q: "secret" },
      { category: "finance" }, { tag: "adult" }, { sort: "rating" },
      { sort: "newest" }, { permission: "contacts.read" }]) {
      const list = await s.listListings(who, query);
      assert.ok(!list.listings.some((l) => l.slug === "adult-app"), JSON.stringify(query));
      assert.ok(!list.listings.some((l) => l.slug === "secret-draft"));
    }
    assert.equal(s.categories(who).total, 1);
    assert.ok(!JSON.stringify(s.categories(who)).includes("finance"));
  }
});

test("বয়স দেহে বসিয়ে প্রাপ্তবয়স্ক হওয়া যায় না", async () => {
  const s = seeded();
  const handle = createMiniAppMarketRoutes(s);
  const res = await handle({ method: "GET",
    path: "/api/developer/mini-app-market/adult-app",
    actor: child, query: { ageBand: "adult" } });
  assert.equal(res.status, 404);
  await assert.rejects(() => s.install(child, "adult-app",
    { consent: true, acknowledgedPermissions: ["payments.request", "contacts.read"],
      ageBand: "adult" }), (e) => e.code === "FORBIDDEN_FIELD");
  await assert.rejects(() => s.consentSummary(
    { ...child, ageBand: "grown-up" }, "adult-app"),
    (e) => e.code === "NOT_FOUND");
});

test("ব্যক্তিগত দৃশ্যে অন্য ডেভেলপার/ভাড়াটে/পরিচালক: একই পাওয়া যায়নি", () => {
  const s = seeded();
  for (const who of [devOther, manager2, admin2,
    { tenantId: "t2", actorId: "dev1", role: "developer", developerSlug: "rahim-dev" }])
    assert.throws(() => s.getPrivate(who, "secret-draft"),
      (e) => e.code === "NOT_FOUND");
  assert.equal(s.getPrivate(dev, "secret-draft").slug, "secret-draft");
  assert.equal(s.listPrivate(devOther).total, 0);
  assert.throws(() => s.listPrivate(member), (e) => e.code === "FORBIDDEN");
  const audit = s.auditTrail(manager);
  assert.ok(!JSON.stringify(audit).includes('"tenantId":"t2"'));
});

test("প্রকাশ্য উত্তরে ভাড়াটে, মালিক, অনুমোদন-প্রমাণ বা রিপোর্ট নেই", async () => {
  const s = seeded();
  s.reportListing(member, "school-notes", { reason: "spam", details: "গোপন বিবরণ" });
  const listing = await s.getListing(member, "school-notes");
  const json = JSON.stringify(listing);
  for (const leak of ["t1", "dev1", "review-decision-1", "গোপন বিবরণ", "approvalRef"])
    assert.ok(!json.includes(leak), leak);
  assert.equal(s.getPrivate(manager, "school-notes").approvalRef, "review-decision-1");
  assert.ok(!("approvalRef" in s.getPrivate(dev, "school-notes")));
});

test("দেহে ভাড়াটে, ভূমিকা, ভুয়া রেটিং/ডাউনলোড/owned/installed বসানো যায় না", async () => {
  const s = seeded();
  for (const field of ["tenantId", "role", "ageBand", "rating", "downloads",
    "installCount", "owned", "verifiedInstall", "installed"])
    assert.throws(() => s.syncListing(manager, base({ slug: "new-app", [field]: 1 })),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  await assert.rejects(() => s.install(member, "school-notes",
    { consent: true, acknowledgedPermissions: ["profile.read"], installed: true }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal(s.myInstalls(member).total, 0);
});

test("সম্মতি এড়ানো যায় না: আংশিক, বাড়তি, দ্বৈত বা ভুল অনুমতি প্রত্যাখ্যাত", async () => {
  const s = seeded({ installPort: async () => ({ installed: true }) });
  for (const ack of [[], ["profile.read", "profile.read"],
    ["profile.read", "location.read"], ["location.read"], "profile.read"])
    await assert.rejects(() => s.install(member, "school-notes",
      { consent: true, acknowledgedPermissions: ack }),
      (e) => e.code === "PERMISSION_MISMATCH", JSON.stringify(ack));
  await assert.rejects(() => s.install(member, "school-notes",
    { consent: "yes", acknowledgedPermissions: ["profile.read"] }),
    (e) => e.code === "CONSENT_REQUIRED");
  assert.equal(s.myInstalls(member).total, 0);
});

test("সংরক্ষিত/খারাপ স্লাগ, অন্য ভাড়াটের স্লাগ দখল ও প্রত্যাহার প্রত্যাখ্যাত", () => {
  const s = seeded();
  for (const slug of ["categories", "my-installs", "Bad Slug", "ab", "-x-"])
    assert.throws(() => s.syncListing(manager, base({ slug })),
      (e) => e.code === "VALIDATION", slug);
  assert.throws(() => s.syncListing(manager2, base()),
    (e) => e.code === "SLUG_CONFLICT");
  assert.throws(() => s.withdrawListing(manager2, "school-notes", "কারণ"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.withdrawListing(dev, "school-notes", "কারণ"),
    (e) => e.code === "FORBIDDEN");
});

test("শিরোনামে স্ক্রিপ্ট, অনিরাপদ মাধ্যম, ঋণাত্মক মূল্য ইনপুটেই প্রত্যাখ্যাত", () => {
  const s = new MiniAppMarketService();
  assert.throws(() => s.syncListing(manager,
    base({ titleEn: "<script>alert(1)</script>" })), (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager,
    base({ media: ["javascript:alert(1)"] })), (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({ media: ["http://x.example/a.png"] })),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({
    price: { type: "paid", amountMinor: -5, currency: "BDT" } })),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({
    price: { type: "free", amountMinor: 500 } })), (e) => e.code === "VALIDATION");
});

test("রিপোর্ট অপব্যবহার: হার-সীমা, অন্য ভাড়াটের সারি ও অন্যের অবস্থা নয়", () => {
  const s = seeded({ maxReportsPerWindow: 2 });
  s.reportListing(member, "school-notes", { reason: "spam" });
  s.reportListing(member, "school-notes", { reason: "broken" });
  assert.throws(() => s.reportListing(member, "adult-app", { reason: "spam" }),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
  assert.throws(() => s.reportListing(member, "secret-draft", { reason: "spam" }),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listReports(manager2).total, 0);
  assert.equal(s.myReports({ ...member, actorId: "user2" }).total, 0);
  const ref = s.myReports(member).reports[0].reportRef;
  assert.throws(() => s.resolveReport(manager2, ref, { status: "dismissed" }),
    (e) => e.code === "NOT_FOUND");
});

test("পর্যালোচনা লুকানো অন্য ভাড়াটের হাতে নয়; লুকালে গড় বদলায়", async () => {
  const s = seeded({ installVerifier: async () => ({ verifiedInstall: true }) });
  const r = await s.submitReview(member, "school-notes", { stars: 5 });
  assert.throws(() => s.hideReview(manager2, "school-notes", r.reviewRef),
    (e) => e.code === "NOT_FOUND");
  const hidden = s.hideReview(manager, "school-notes", r.reviewRef);
  assert.equal(hidden.rating.state, "empty");
  assert.equal(hidden.rating.count, 0);
});

test("kill-switch-এ নতুন লেখা বন্ধ, প্রত্যাহার ও প্রকাশ্য পাঠ চলে", async () => {
  const s = seeded();
  s.writesEnabled = false;
  assert.throws(() => s.syncListing(manager, base({ slug: "new-app" })),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  await assert.rejects(() => s.install(member, "school-notes",
    { consent: true, acknowledgedPermissions: ["profile.read"] }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal((await s.listListings(member, {})).total, 2);
  assert.equal(s.withdrawListing(manager, "adult-app", "ক্ষতিকর").withdrawn, true);
  assert.equal((await s.listListings(member, {})).total, 1);
});

test("পথে ভূমিকা বদলে নিজে তালিকাভুক্ত বা অন্যের পরিসংখ্যান নয়", async () => {
  const s = seeded();
  const handle = createMiniAppMarketRoutes(s);
  const sync = await handle({ method: "POST",
    path: "/api/admin/developer/mini-app-market/sync", actor: dev, body: base() });
  assert.equal(sync.status, 403);
  const stats = await handle({ method: "GET",
    path: "/api/admin/developer/mini-app-market/stats", actor: manager, query: {} });
  assert.equal(stats.status, 403);
  const priv = await handle({ method: "GET",
    path: "/api/developer/mini-app-market/private/secret-draft",
    actor: manager2, query: {} });
  assert.equal(priv.status, 404);
  const wrong = await handle({ method: "DELETE",
    path: "/api/developer/mini-app-market/school-notes", actor: member, query: {} });
  assert.equal(wrong.status, 405);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { DirectoryService, createDirectoryRoutes } from "../index.js";

const manager = { tenantId: "t1", actorId: "mgr1", role: "directory_manager" };
const manager2 = { tenantId: "t2", actorId: "mgr2", role: "directory_manager" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const crossAdmin = { tenantId: "t2", actorId: "root1", role: "super_admin" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer", developerSlug: "rahim-dev" };
const otherDev = { tenantId: "t1", actorId: "dev2", role: "developer", developerSlug: "other-dev" };
const crossDev = { tenantId: "t2", actorId: "dev1", role: "developer", developerSlug: "rahim-dev" };
const owner = { tenantId: "t9", actorId: "site1", role: "site_owner" };
const visitor = { role: "visitor" };
const base = (over = {}) => ({
  slug: "green-school-theme", kind: "theme",
  titleBn: "সবুজ থিম", titleEn: "Green Theme",
  summaryBn: "বিবরণ", summaryEn: "Summary",
  categories: ["education"], tags: ["school"],
  visibility: "public", reviewState: "approved", publishState: "published",
  approvalRef: "review-decision-1", version: "1.0.0",
  price: { type: "paid", amountMinor: 1000, currency: "BDT" },
  developer: { slug: "rahim-dev", displayName: "Rahim", actorId: "dev1" },
  ...over });
const seeded = (opts = {}) => {
  const s = new DirectoryService(opts);
  s.syncListing(manager, base());
  s.syncListing(manager, base({ slug: "secret-theme", visibility: "private" }));
  s.syncListing(manager, base({ slug: "draft-theme", reviewState: "draft",
    publishState: "unpublished", approvalRef: null }));
  return s;
};

test("ছাঁকনি/খোঁজ দিয়ে অপ্রকাশিত বের করা যায় না", async () => {
  const s = seeded();
  for (const query of [{ q: "secret" }, { q: "draft" }, { category: "education" },
    { tag: "school" }, { kind: "theme" }, { price: "paid" }, { sort: "rating" }]) {
    const list = await s.listListings(visitor, query);
    assert.ok(list.listings.every((l) => l.slug === "green-school-theme"),
      JSON.stringify(query));
  }
  assert.equal(s.categories().total, 1);
  assert.equal((await s.developerProfile(visitor, "rahim-dev")).total, 1);
});

test("ব্যক্তিগত দৃশ্যে ভাড়াটে বিচ্ছিন্নতা, অস্তিত্ব ফাঁস নয়", () => {
  const s = seeded();
  assert.equal(s.listPrivate(dev).total, 3);
  assert.equal(s.listPrivate(otherDev).total, 0);
  assert.equal(s.listPrivate(crossDev).total, 0);
  assert.equal(s.listPrivate(manager).total, 3);
  assert.equal(s.listPrivate(manager2).total, 0);
  for (const actor of [otherDev, crossDev, manager2, crossAdmin])
    assert.throws(() => s.getPrivate(actor, "secret-theme"),
      (e) => e.code === "NOT_FOUND" && e.status === 404);
  assert.throws(() => s.getPrivate(owner, "secret-theme"),
    (e) => e.code === "NOT_FOUND");
  // অস্বীকৃত চেষ্টার অডিট চাওয়া ভাড়াটের খাতায়, মালিকের খাতায় চিহ্ন নয়।
  assert.ok(s.auditTrail(manager2).audit.some((r) => r.outcome === "denied"));
  // মালিক-ভাড়াটের খাতায় শুধু একই ভাড়াটের অস্বীকৃত চেষ্টা (otherDev);
  // অন্য ভাড়াটের চেষ্টার চিহ্ন সেখানে নেই।
  assert.equal(s.auditTrail(manager).audit
    .filter((r) => r.outcome === "denied").length, 1);
});

test("প্রকাশ্য উত্তরে ভাড়াটে/মালিক/অনুমোদন-প্রমাণ/রিপোর্ট-সংখ্যা নেই", async () => {
  const s = seeded();
  s.reportListing(owner, "green-school-theme", { reason: "spam" });
  const item = await s.getListing(owner, "green-school-theme");
  const text = JSON.stringify(item);
  for (const leak of ["t1", "dev1", "review-decision-1", "report"])
    assert.ok(!text.includes(leak), leak);
  assert.equal(s.getPrivate(dev, "green-school-theme").approvalRef, undefined);
  assert.equal(s.getPrivate(manager, "green-school-theme").approvalRef,
    "review-decision-1");
});

test("দেহে ভাড়াটে/ভূমিকা/ভুয়া রেটিং-ডাউনলোড-অধিকার বসানো প্রত্যাখ্যান", async () => {
  const s = seeded({ installVerifier: async () => ({ verifiedInstall: true }) });
  for (const field of ["tenantId", "role", "rating", "downloads", "installCount",
    "owned", "entitlement", "verifiedInstall"])
    assert.throws(() => s.syncListing(manager, base({ slug: "new-one", [field]: 1 })),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  await assert.rejects(() => s.submitReview(owner, "green-school-theme",
    { stars: 5, verifiedInstall: true }), (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => s.reportListing(owner, "green-school-theme",
    { reason: "spam", tenantId: "t1" }), (e) => e.code === "FORBIDDEN_FIELD");
});

test("স্লাগ: সংরক্ষিত/খারাপ আকার/অন্য ভাড়াটের স্লাগ দখল নয়", () => {
  const s = seeded();
  for (const slug of ["categories", "private", "Bad Slug", "-bad", "ab", "a--b"])
    assert.throws(() => s.syncListing(manager, base({ slug })),
      (e) => e.code === "VALIDATION", slug);
  assert.throws(() => s.syncListing(manager2, base()),
    (e) => e.code === "SLUG_CONFLICT");
  assert.throws(() => s.withdrawListing(manager2, "green-school-theme", "কারণ"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.withdrawListing(dev, "green-school-theme", "কারণ"),
    (e) => e.code === "FORBIDDEN");
});

test("স্ক্রিপ্ট/অনিরাপদ মাধ্যম/অতিরিক্ত দাবি ইনপুটে ঢোকে না", () => {
  const s = new DirectoryService();
  assert.throws(() => s.syncListing(manager, base({ titleEn: "<script>x</script>" })),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({ media: ["http://x.example/a.png"] })),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({ media: ["javascript:alert(1)"] })),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({
    price: { type: "paid", amountMinor: -5, currency: "BDT" } })),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.syncListing(manager, base({
    price: { type: "free", amountMinor: 500 } })), (e) => e.code === "VALIDATION");
});

test("রিপোর্ট অপব্যবহার: হার-সীমা, অপ্রকাশিততে রিপোর্ট নয়, অন্যের সারি নয়", () => {
  const s = seeded({ maxReportsPerWindow: 2 });
  assert.throws(() => s.reportListing(owner, "secret-theme", { reason: "spam" }),
    (e) => e.code === "NOT_FOUND");
  s.reportListing(owner, "green-school-theme", { reason: "spam" });
  s.reportListing(owner, "green-school-theme", { reason: "broken" });
  assert.throws(() => s.reportListing(owner, "green-school-theme", { reason: "other" }),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
  const ref = s.listReports(manager).reports[0].reportRef;
  assert.throws(() => s.resolveReport(manager2, ref, { status: "dismissed" }),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.listReports(owner), (e) => e.code === "FORBIDDEN");
  assert.equal(s.myReports({ tenantId: "t9", actorId: "site2", role: "site_owner" }).total, 0);
});

test("পর্যালোচনা লুকানো শুধু তালিকার ভাড়াটের পরিচালকের, হিসাব বদলায়", async () => {
  const s = seeded({ installVerifier: async () => ({ verifiedInstall: true }) });
  const r = await s.submitReview(owner, "green-school-theme", { stars: 1, text: "খারাপ" });
  assert.throws(() => s.hideReview(manager2, "green-school-theme", r.reviewRef),
    (e) => e.code === "NOT_FOUND");
  const hidden = s.hideReview(manager, "green-school-theme", r.reviewRef);
  assert.equal(hidden.rating.count, 0);
  assert.equal(s.listReviews("green-school-theme").total, 0);
});

test("kill-switch: নতুন লেখা বন্ধ, প্রত্যাহার ও পাঠ চলে", async () => {
  const s = seeded();
  s.writesEnabled = false;
  assert.throws(() => s.syncListing(manager, base({ slug: "new-one" })),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => s.reportListing(owner, "green-school-theme", { reason: "spam" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal((await s.listListings(visitor, {})).total, 1);
  assert.equal(s.withdrawListing(manager, "green-school-theme", "ক্ষতিকর").withdrawn, true);
  assert.equal((await s.listListings(visitor, {})).total, 0);
});

test("পথে ভূমিকা বদল/অন্য ভাড়াটে: সার্ভার নিজে যাচাই করে", async () => {
  const s = seeded();
  const handle = createDirectoryRoutes(s);
  const sync = await handle({ method: "POST", path: "/api/admin/developer/directory/sync",
    actor: dev, body: base({ slug: "self-listed" }) });
  assert.equal(sync.status, 403);
  const priv = await handle({ method: "GET",
    path: "/api/developer/directory/private/secret-theme", actor: crossDev });
  assert.equal(priv.status, 404);
  const stats = await handle({ method: "GET",
    path: "/api/admin/developer/directory/stats", actor: crossAdmin });
  assert.equal(stats.body.listings, 0);
  const unknown = await handle({ method: "DELETE",
    path: "/api/developer/directory/green-school-theme", actor: admin });
  assert.equal(unknown.status, 405);
  assert.equal(s.stats(admin).publicListings, 1);
});

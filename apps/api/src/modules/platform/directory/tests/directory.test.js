import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DirectoryService, DIRECTORY_ROLES, STAFF_ROLES,
  LISTING_KINDS, CATEGORY_STATES, LISTING_STATES,
  VERIFICATION_LEVELS, REVIEW_STATES, CORRECTION_FIELDS,
  MAX_CATEGORY_DEPTH } from "../service.js";
import { DIRECTORY_ROUTES, createDirectoryRoutes } from "../routes.js";
import { directoryScreen } from "../screen.js";

const catAdmin = { tenantId: "tenant-1", actorId: "cat-1",
  role: "category_admin" };
const moderator = { tenantId: "tenant-1", actorId: "mod-1",
  role: "moderator" };
const owner = { tenantId: "tenant-1", actorId: "owner-1",
  role: "listing_owner" };
const owner2 = { tenantId: "tenant-1", actorId: "owner-2",
  role: "listing_owner" };
const viewer = { tenantId: "tenant-1", actorId: "viewer-1",
  role: "viewer" };
const staff = { tenantId: "tenant-1", actorId: "staff-1",
  role: "super_admin", staffGrant: true };

const listingBody = (over = {}) => ({
  slug: "shikkha-seba", categorySlug: "online-course",
  kind: "digital_service", titleBn: "শিক্ষা সেবা",
  titleEn: "Shikkha Seba",
  summaryBn: "অনলাইনে কোর্স ও পরীক্ষার ডিজিটাল সেবা।",
  summaryEn: "Online courses and exams as a digital service.",
  websiteUrl: "https://shikkha.example.com/",
  publicConsent: true, ...over,
});
const verificationPort = async ({ tenantId, listingSlug,
  websiteUrl, ownerId }) => ({ verified: true, tenantId,
  listingSlug, websiteUrl, ownerId, level: "domain_verified",
  evidenceRef: "evidence:domain-1", linkAlive: true });

const throws = (fn, code) => assert.throws(fn,
  (e) => e.code === code, code);

function seeded(svc = new DirectoryService()) {
  svc.createCategory(catAdmin, { slug: "education",
    nameBn: "শিক্ষা", nameEn: "Education", sortOrder: 1 });
  svc.createCategory(catAdmin, { slug: "online-course",
    nameBn: "অনলাইন কোর্স", nameEn: "Online courses",
    parentSlug: "education", sortOrder: 2 });
  return svc;
}
function published(svc = seeded(), over = {}) {
  svc.createListing(owner, listingBody(over));
  svc.reviewListing(moderator, over.slug ?? "shikkha-seba",
    { decision: "approve", reason: "তথ্য মিলেছে" });
  return svc;
}

test("চুক্তির গণনা: ভূমিকা, ধরন, অবস্থা, স্তর, পথ, গভীরতা", () => {
  assert.equal(DIRECTORY_ROLES.length, 5);
  assert.equal(STAFF_ROLES.length, 1);
  assert.equal(LISTING_KINDS.length, 4);
  assert.equal(CATEGORY_STATES.length, 2);
  assert.equal(LISTING_STATES.length, 5);
  assert.equal(VERIFICATION_LEVELS.length, 3);
  assert.equal(REVIEW_STATES.length, 3);
  assert.equal(CORRECTION_FIELDS.length, 6);
  assert.equal(DIRECTORY_ROUTES.length, 21);
  assert.equal(MAX_CATEGORY_DEPTH, 3);
  assert.ok(DIRECTORY_ROUTES.every((r) =>
    r.includes("/api/platform/directory/")
    || r.includes("/api/admin/platform/directory/")));
});

test("পুরো প্রবাহ: শ্রেণি, জমা, পর্যালোচনায় প্রকাশ, খোঁজা ও ছাঁকনি", () => {
  const svc = seeded();
  const created = svc.createListing(owner, listingBody());
  assert.equal(created.status, "pending");
  assert.equal(created.verificationLevel, "unverified");
  throws(() => svc.getListing(viewer, "shikkha-seba"), "NOT_FOUND");
  assert.equal(svc.search(viewer, {}).resultCount, 0);
  svc.reviewListing(moderator, "shikkha-seba",
    { decision: "approve", reason: "তথ্য মিলেছে" });
  const found = svc.search(viewer, { categorySlug: "education" });
  assert.equal(found.resultCount, 1);
  assert.equal(found.results[0].verificationLevel, "unverified");
  assert.equal(svc.search(viewer,
    { q: "শিক্ষা", kind: "digital_service" }).resultCount, 1);
  assert.equal(svc.search(viewer,
    { kind: "professional" }).resultCount, 0);
  const cats = svc.listCategories(viewer).categories;
  assert.deepEqual(cats.map((c) => c.slug),
    ["education", "online-course"]);
  assert.equal(cats[1].depth, 2);
  assert.equal(cats[1].publishedListingCount, 1);
});

test("দ্বৈত আইটেমে সতর্কতা; একই জমা আবার এলে একই ফল", () => {
  const svc = published();
  const again = svc.createListing(owner, listingBody());
  assert.equal(again.slug, "shikkha-seba");
  assert.equal(again.status, "published");
  throws(() => svc.createListing(owner2, listingBody({
    slug: "copy-seba", titleBn: "অন্য সেবা", titleEn: "Other Seba",
  })), "DUPLICATE_LISTING");
  throws(() => svc.createListing(owner2, listingBody({
    slug: "copy-2",
    websiteUrl: "https://other.example.com/",
  })), "DUPLICATE_LISTING");
  throws(() => svc.createListing(owner2, listingBody({
    titleBn: "ভিন্ন সেবা", titleEn: "Different Seba",
    websiteUrl: "https://different.example.com/",
  })), "LISTING_EXISTS");
});

test("সম্মতি ছাড়া প্রকাশ বা যোগাযোগ নয়; যোগাযোগ শুধু বিস্তারিতে", () => {
  const svc = seeded();
  throws(() => svc.createListing(owner,
    listingBody({ publicConsent: false })), "CONSENT_REQUIRED");
  throws(() => svc.createListing(owner, listingBody({
    contactEmail: "seba@example.com",
  })), "CONSENT_REQUIRED");
  throws(() => svc.createListing(owner, listingBody({
    summaryBn: "যোগাযোগ করুন seba@example.com ঠিকানায় এখনই।",
  })), "PERSONAL_DATA");
  const svc2 = published(seeded(), { contactConsent: true,
    contactEmail: "seba@example.com" });
  const detail = svc2.getListing(viewer, "shikkha-seba");
  assert.equal(detail.contactEmail, "seba@example.com");
  const found = svc2.search(viewer, {});
  assert.equal(found.results[0].contactEmail, null);
  assert.equal(found.results[0].ownerId, null);
});

test("ভুয়া ওয়েবসাইট লিংক: http, ব্যবহারকারীর তথ্য, IP, localhost নয়", () => {
  const svc = seeded();
  for (const websiteUrl of ["http://seba.example.com/",
    "https://user:pass@seba.example.com/",
    "https://192.168.0.1/", "https://localhost/",
    "javascript:alert(1)"])
    throws(() => svc.createListing(owner, listingBody({ websiteUrl })),
      "INVALID_URL");
});

test("যাচাই পোর্ট অসংযুক্ত হলে unverified; বাঁধা পোর্ট মিললে স্তর বসে", async () => {
  const unbound = published();
  const honest = await unbound.verifyListing(owner, "shikkha-seba");
  assert.equal(honest.verificationLevel, "unverified");
  assert.equal(honest.verificationReason, "port_unbound");
  assert.equal(honest.linkState, "unknown");
  const bound = published(seeded(
    new DirectoryService({ verificationPort })));
  const verified = await bound.verifyListing(owner, "shikkha-seba");
  assert.equal(verified.verificationLevel, "domain_verified");
  assert.equal(verified.linkState, "alive");
  assert.equal(bound.search(viewer,
    { verificationLevel: "domain_verified" }).resultCount, 1);
});

test("পোর্ট অমিল, ব্যর্থতা ও মৃত লিংকে চিহ্ন নামে; মৃত লিংক খোঁজায় নয়", async () => {
  let mode = "ok";
  const port = async (arg) => {
    if (mode === "fail") throw new Error("down");
    if (mode === "dead") return { ...arg, verified: false,
      linkAlive: false };
    return { verified: true, tenantId: arg.tenantId,
      listingSlug: arg.listingSlug, websiteUrl: arg.websiteUrl,
      ownerId: mode === "mismatch" ? "owner-9" : arg.ownerId,
      level: "identity_verified", evidenceRef: "evidence:id-1",
      linkAlive: true };
  };
  const svc = published(seeded(
    new DirectoryService({ verificationPort: port })));
  assert.equal((await svc.verifyListing(owner, "shikkha-seba"))
    .verificationLevel, "identity_verified");
  mode = "mismatch";
  assert.equal((await svc.verifyListing(owner, "shikkha-seba"))
    .verificationLevel, "unverified");
  mode = "ok";
  await svc.verifyListing(owner, "shikkha-seba");
  mode = "fail";
  const failed = await svc.verifyListing(owner, "shikkha-seba");
  assert.equal(failed.verificationLevel, "unverified");
  assert.equal(failed.verificationReason, "port_failed");
  mode = "dead";
  const dead = await svc.verifyListing(owner, "shikkha-seba");
  assert.equal(dead.linkState, "dead");
  assert.equal(svc.search(viewer, {}).resultCount, 0);
  assert.equal(svc.search(moderator, {}).resultCount, 1);
});

test("প্রকাশিত আইটেম বদলালে আবার পর্যালোচনা ও যাচাই মুছে যায়", async () => {
  const svc = published(seeded(
    new DirectoryService({ verificationPort })));
  await svc.verifyListing(owner, "shikkha-seba");
  const contactOnly = svc.updateListing(owner, "shikkha-seba",
    { contactConsent: true, contactEmail: "seba@example.com" });
  assert.equal(contactOnly.status, "published");
  assert.equal(contactOnly.verificationLevel, "domain_verified");
  const changed = svc.updateListing(owner, "shikkha-seba",
    { websiteUrl: "https://new-seba.example.com/" });
  assert.equal(changed.status, "pending");
  assert.equal(changed.verificationLevel, "unverified");
  assert.equal(svc.search(viewer, {}).resultCount, 0);
});

test("দাবি অনুমোদন ছাড়া মালিকানা বদলায় না; হস্তান্তরে সম্মতি ও যাচাই মুছে", async () => {
  const svc = published(seeded(
    new DirectoryService({ verificationPort })),
    { contactConsent: true, contactEmail: "seba@example.com" });
  await svc.verifyListing(owner, "shikkha-seba");
  throws(() => svc.claimListing(owner, "shikkha-seba",
    { evidenceRef: "evidence:own", statement: "এটি আমার নিজের সেবা।" }),
    "OWN_LISTING");
  throws(() => svc.claimListing(owner2, "shikkha-seba",
    { statement: "প্রমাণ ছাড়াই দাবি করছি এখন।" }),
    "EVIDENCE_REQUIRED");
  const claim = svc.claimListing(owner2, "shikkha-seba",
    { evidenceRef: "evidence:claim-1",
      statement: "ডোমেইন ও সেবাটি আমার প্রতিষ্ঠানের।" });
  assert.equal(claim.status, "pending");
  assert.equal(svc.getListing(moderator, "shikkha-seba").ownerId,
    "owner-1");
  const again = svc.claimListing(owner2, "shikkha-seba",
    { evidenceRef: "evidence:claim-1",
      statement: "ডোমেইন ও সেবাটি আমার প্রতিষ্ঠানের।" });
  assert.equal(again.id, claim.id);
  svc.reviewClaim(moderator, claim.id,
    { decision: "reject", reason: "প্রমাণ অপর্যাপ্ত" });
  assert.equal(svc.getListing(moderator, "shikkha-seba").ownerId,
    "owner-1");
  const claim2 = svc.claimListing(owner2, "shikkha-seba",
    { evidenceRef: "evidence:claim-2",
      statement: "নতুন প্রমাণসহ আবার দাবি করছি।" });
  svc.reviewClaim(moderator, claim2.id,
    { decision: "approve", reason: "প্রমাণ মিলেছে" });
  const moved = svc.getListing(moderator, "shikkha-seba");
  assert.equal(moved.ownerId, "owner-2");
  assert.equal(moved.status, "pending");
  assert.equal(moved.verificationLevel, "unverified");
  assert.equal(moved.contactEmail, null);
  assert.equal(moved.contactConsent, false);
});

test("সংশোধন আবেদন পর্যালোচনায় পৌঁছায়; অনুমোদনে প্রয়োগ, প্রত্যাখ্যানে অপরিবর্তিত", async () => {
  const svc = published(seeded(
    new DirectoryService({ verificationPort })));
  await svc.verifyListing(owner, "shikkha-seba");
  const correction = svc.submitCorrection(viewer, "shikkha-seba",
    { fieldName: "websiteUrl",
      suggestedValue: "https://seba-new.example.com/" });
  const again = svc.submitCorrection(viewer, "shikkha-seba",
    { fieldName: "websiteUrl",
      suggestedValue: "https://seba-new.example.com/" });
  assert.equal(again.id, correction.id);
  assert.equal(svc.listCorrections(moderator).corrections.length, 1);
  svc.reviewCorrection(moderator, correction.id,
    { decision: "reject", reason: "প্রমাণ মেলেনি" });
  assert.equal(svc.getListing(viewer, "shikkha-seba").websiteUrl,
    "https://shikkha.example.com/");
  const correction2 = svc.submitCorrection(viewer, "shikkha-seba",
    { fieldName: "websiteUrl",
      suggestedValue: "https://seba-new.example.com/" });
  svc.reviewCorrection(moderator, correction2.id,
    { decision: "approve", reason: "নতুন ঠিকানা মিলেছে" });
  const after = svc.getListing(viewer, "shikkha-seba");
  assert.equal(after.websiteUrl, "https://seba-new.example.com/");
  assert.equal(after.verificationLevel, "unverified");
  assert.equal(after.status, "published");
});

test("শ্রেণি প্রত্যাহার ব্যবহারে থাকলে নয়; গভীরতা ও দ্বৈত নাম আটকায়", () => {
  const svc = published();
  throws(() => svc.withdrawCategory(catAdmin, "online-course",
    { reason: "শ্রেণি বন্ধ করা" }), "CATEGORY_IN_USE");
  throws(() => svc.withdrawCategory(catAdmin, "education",
    { reason: "শ্রেণি বন্ধ করা" }), "CATEGORY_IN_USE");
  throws(() => svc.createCategory(catAdmin, { slug: "education-2",
    nameBn: "শিক্ষা", nameEn: "Learning" }), "DUPLICATE_CATEGORY");
  svc.createCategory(catAdmin, { slug: "course-live",
    nameBn: "লাইভ কোর্স", nameEn: "Live courses",
    parentSlug: "online-course" });
  throws(() => svc.createCategory(catAdmin, { slug: "too-deep",
    nameBn: "গভীর শ্রেণি", nameEn: "Too deep",
    parentSlug: "course-live" }), "DEPTH_LIMIT");
  svc.withdrawListing(owner, "shikkha-seba",
    { reason: "সেবা বন্ধ" });
  svc.withdrawCategory(catAdmin, "course-live",
    { reason: "শ্রেণি বন্ধ" });
  const withdrawn = svc.withdrawCategory(catAdmin, "online-course",
    { reason: "শ্রেণি বন্ধ" });
  assert.equal(withdrawn.status, "withdrawn");
  throws(() => svc.getCategory(viewer, "online-course"), "NOT_FOUND");
});

test("কিল-সুইচে নতুন লেখা বন্ধ, প্রত্যাহার ও যাচাই প্রত্যাহার চলে", async () => {
  let enabled = true;
  const svc = published(seeded(new DirectoryService({
    verificationPort,
    killSwitch: { isEnabled: (name) =>
      name === "directory" ? enabled : true },
  })));
  await svc.verifyListing(owner, "shikkha-seba");
  enabled = false;
  throws(() => svc.createCategory(catAdmin, { slug: "health",
    nameBn: "স্বাস্থ্য", nameEn: "Health" }), "MODULE_DISABLED");
  throws(() => svc.claimListing(owner2, "shikkha-seba",
    { evidenceRef: "evidence:x", statement: "দাবি করছি এই সেবাটি।" }),
    "MODULE_DISABLED");
  throws(() => svc.submitCorrection(viewer, "shikkha-seba",
    { fieldName: "titleEn", suggestedValue: "New Title" }),
    "MODULE_DISABLED");
  const revoked = svc.revokeVerification(moderator, "shikkha-seba",
    { reason: "অভিযোগ এসেছে" });
  assert.equal(revoked.verificationLevel, "unverified");
  const withdrawn = svc.withdrawListing(owner, "shikkha-seba",
    { reason: "সেবা বন্ধ" });
  assert.equal(withdrawn.status, "withdrawn");
});

test("খোঁজার শব্দে বিশেষ চিহ্ন আক্ষরিক; বন্ধ আইটেম ফলাফলে নয়", () => {
  const svc = published(seeded(), {
    titleEn: "Shikkha (Live) Seba",
  });
  assert.equal(svc.search(viewer, { q: "(Live)" }).resultCount, 1);
  assert.equal(svc.search(viewer, { q: ".*" }).resultCount, 0);
  svc.reviewListing(moderator, "shikkha-seba",
    { decision: "suspend", reason: "অভিযোগ যাচাই চলছে" });
  assert.equal(svc.search(viewer, {}).resultCount, 0);
  throws(() => svc.getListing(viewer, "shikkha-seba"), "NOT_FOUND");
});

test("পর্দা: একটিমাত্র বাংলা|EN, সৎ খালি ও অযাচাইকৃত চিহ্ন, রেটিং নেই", () => {
  const empty = directoryScreen(
    new DirectoryService().screenData(viewer), "bn");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
  assert.ok(empty.verificationPortLabel.length > 0);
  assert.equal(empty.live, false);
  const svc = published();
  const bn = directoryScreen(svc.screenData(viewer), "bn");
  assert.equal(bn.listingCards[0].verificationLabel, "অযাচাইকৃত");
  assert.ok(!("rating" in bn.listingCards[0]));
  const en = directoryScreen(svc.screenData(viewer), "en");
  assert.equal(en.headline, "General directory");
  assert.equal(en.listingCards[0].verificationLabel, "Unverified");
  assert.equal(en.languageToggle.selected, "en");
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতি ও অজানা পথ", async () => {
  const svc = new DirectoryService();
  const handle = createDirectoryRoutes(svc);
  const cat = await handle({ method: "POST",
    path: "/api/platform/directory/categories", actor: catAdmin,
    body: { slug: "education", nameBn: "শিক্ষা",
      nameEn: "Education" } });
  assert.equal(cat.status, 201);
  await handle({ method: "POST",
    path: "/api/platform/directory/categories", actor: catAdmin,
    body: { slug: "online-course", nameBn: "অনলাইন কোর্স",
      nameEn: "Online courses", parentSlug: "education" } });
  const made = await handle({ method: "POST",
    path: "/api/platform/directory/listings", actor: owner,
    body: listingBody() });
  assert.equal(made.status, 201);
  const reviewed = await handle({ method: "POST",
    path: "/api/platform/directory/listings/shikkha-seba/review",
    actor: moderator,
    body: { decision: "approve", reason: "তথ্য মিলেছে" } });
  assert.equal(reviewed.body.status, "published");
  const found = await handle({ method: "GET",
    path: "/api/platform/directory/search", actor: viewer,
    query: { q: "শিক্ষা" } });
  assert.equal(found.body.resultCount, 1);
  const screen = await handle({ method: "GET",
    path: "/api/platform/directory/screen", actor: viewer,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const wrong = await handle({ method: "DELETE",
    path: "/api/platform/directory/categories", actor: catAdmin });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/other", actor: catAdmin });
  assert.equal(unknown.status, 404);
  assert.ok(unknown.body.error.messages.bn.length > 0);
  assert.ok(unknown.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন পাঠে যাচাই: ৫ টেবিল, RLS, down, তারিখ/সময় ও রেটিং নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_directory.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_directory.down.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 5);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length,
    5);
  assert.equal((sql.match(/CREATE POLICY/g) ?? []).length, 5);
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 5);
  assert.ok(!/timestamp|timestamptz|created_at|updated_at|\bdate\b/i
    .test(sql.replace(/--.*$/gm, "")));
  assert.ok(!/\brating\b|\bfeatured\b/i
    .test(sql.replace(/--.*$/gm, "")));
  assert.ok(sql.includes("parent_slug <> slug"));
  assert.ok(sql.includes("contact_consent = true"));
  assert.ok(sql.includes("NOT applied to any live"));
});

test("পরিসংখ্যানে ০/০/০ ও auditChain false; অডিটে গোপন তথ্য নেই", async () => {
  const svc = published(seeded(
    new DirectoryService({ verificationPort })),
    { contactConsent: true, contactEmail: "seba@example.com" });
  await svc.verifyListing(owner, "shikkha-seba");
  svc.claimListing(owner2, "shikkha-seba",
    { evidenceRef: "evidence:secret-1",
      statement: "এই সেবাটি আমার প্রতিষ্ঠানের।" });
  const stats = svc.stats(staff);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.listingsByVerification.domain_verified, 1);
  assert.equal(stats.pendingClaims, 1);
  const audit = svc.auditTrail(staff);
  assert.equal(audit.auditChain, false);
  assert.ok(!JSON.stringify(audit).includes("seba@example.com"));
  assert.ok(!JSON.stringify(audit).includes("evidence:secret-1"));
});

test("শারীরিক ব্যবসা/দোকান: ওয়েবসাইট ছাড়াই তালিকা, যাচাই সৎ unverified", async () => {
  const svc = seeded();
  // Midul-এর সংশোধন: digital-only বাধা নেই — শারীরিক দোকান
  // ওয়েবসাইট ছাড়াই (websiteUrl null) জমা হয়, সম্মতির নিয়ম অক্ষত।
  const shop = svc.createListing(owner, listingBody({
    slug: "rahim-store", kind: "physical_business",
    titleBn: "রহিম স্টোর", titleEn: "Rahim Store",
    summaryBn: "ওয়ার্ড বাজারে নিত্যপণ্যের শারীরিক দোকান।",
    summaryEn: "A physical grocery shop in the ward bazaar.",
    websiteUrl: null }));
  assert.equal(shop.kind, "physical_business");
  assert.equal(shop.websiteUrl, null);
  assert.equal(shop.status, "pending");
  assert.equal(shop.verificationLevel, "unverified");
  // যোগাযোগ সম্মতি ছাড়া ফোন নয় — নিরাপত্তা নিয়ম অক্ষত।
  throws(() => svc.createListing(owner, listingBody({
    slug: "karim-store", kind: "physical_business",
    titleBn: "করিম স্টোর", titleEn: "Karim Store",
    websiteUrl: null, contactPhone: "+8801712345678" })),
    "CONSENT_REQUIRED");
  // ডিজিটাল ধরনে ওয়েবসাইট এখনো বাধ্যতামূলক।
  throws(() => svc.createListing(owner, listingBody({
    slug: "no-site-seba", websiteUrl: null })), "INVALID_URL");
  // একই শ্রেণিতে একই নামের দ্বিতীয় দোকান দ্বৈত — null
  // ওয়েবসাইট মিলিয়ে সব দোকানকে দ্বৈত ধরা হয় না, নামেই ধরা হয়।
  throws(() => svc.createListing(owner2, listingBody({
    slug: "rahim-store-2", kind: "physical_business",
    titleBn: "রহিম স্টোর", titleEn: "Rahim Store Two",
    websiteUrl: null })), "DUPLICATE_LISTING");
  const other = svc.createListing(owner2, listingBody({
    slug: "jamal-store", kind: "physical_business",
    titleBn: "জামাল স্টোর", titleEn: "Jamal Store",
    summaryBn: "স্টেশন রোডে হার্ডওয়্যারের শারীরিক দোকান।",
    summaryEn: "A physical hardware shop on Station Road.",
    websiteUrl: null }));
  assert.equal(other.status, "pending");
  svc.reviewListing(moderator, "rahim-store",
    { decision: "approve", reason: "তথ্য মিলেছে" });
  const found = svc.search(viewer,
    { q: "রহিম", kind: "physical_business" });
  assert.equal(found.resultCount, 1);
  assert.equal(found.results[0].websiteUrl, null);
  // যাচাই পোর্ট অসংযুক্ত: ওয়েবসাইটহীন দোকানও সৎ unverified।
  const verified = await svc.verifyListing(owner, "rahim-store");
  assert.equal(verified.verificationLevel, "unverified");
  assert.equal(verified.verificationReason, "port_unbound");
});

import test from "node:test";
import assert from "node:assert/strict";
import { DirectoryService } from "../service.js";
import { createDirectoryRoutes } from "../routes.js";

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
const otherTenant = (actor) => ({ ...actor, tenantId: "tenant-2" });

const listingBody = (over = {}) => ({
  slug: "shikkha-seba", categorySlug: "online-course",
  kind: "digital_service", titleBn: "শিক্ষা সেবা",
  titleEn: "Shikkha Seba",
  summaryBn: "অনলাইনে কোর্স ও পরীক্ষার ডিজিটাল সেবা।",
  summaryEn: "Online courses and exams as a digital service.",
  websiteUrl: "https://shikkha.example.com/",
  publicConsent: true, ...over,
});
const throws = (fn, code) => assert.throws(fn,
  (e) => e.code === code, code);

function seeded(svc = new DirectoryService()) {
  svc.createCategory(catAdmin, { slug: "education",
    nameBn: "শিক্ষা", nameEn: "Education" });
  svc.createCategory(catAdmin, { slug: "online-course",
    nameBn: "অনলাইন কোর্স", nameEn: "Online courses",
    parentSlug: "education" });
  return svc;
}
function published(svc = seeded()) {
  svc.createListing(owner, listingBody());
  svc.reviewListing(moderator, "shikkha-seba",
    { decision: "approve", reason: "তথ্য মিলেছে" });
  return svc;
}

test("দেহে রেটিং, যাচাই-চিহ্ন, অর্থ, মালিক বা ভূমিকা ঢোকানো যায় না", () => {
  const svc = seeded();
  for (const field of ["rating", "stars", "featured", "paid",
    "verificationLevel", "verified", "ownerId", "status", "role",
    "staffGrant", "tenantId", "linkState", "auditChain"])
    throws(() => svc.createListing(owner,
      listingBody({ [field]: true })), "FORBIDDEN_FIELD");
  throws(() => svc.createCategory(catAdmin, { slug: "health",
    nameBn: "স্বাস্থ্য", nameEn: "Health", status: "active" }),
    "FORBIDDEN_FIELD");
  assert.equal(svc.search(viewer, {}).resultCount, 0);
});

test("grant ছাড়া কর্মী denied; সদস্যের grant-এ কর্মী ক্ষমতা নয়", () => {
  const svc = published();
  const noGrant = { ...staff, staffGrant: false };
  const wrongGrant = { ...staff, staffGrant: "true" };
  for (const actor of [noGrant, wrongGrant]) {
    throws(() => svc.stats(actor), "FORBIDDEN");
    throws(() => svc.auditTrail(actor), "FORBIDDEN");
    throws(() => svc.withdrawListing(actor, "shikkha-seba",
      { reason: "বন্ধ করা" }), "FORBIDDEN");
  }
  throws(() => svc.stats({ ...viewer, staffGrant: true }),
    "FORBIDDEN");
  assert.equal(svc.stats(staff).listings, 1);
  // grant থাকলেও কর্মী আইটেম পড়েন/বানান না।
  throws(() => svc.getListing(staff, "shikkha-seba"), "FORBIDDEN");
  throws(() => svc.createListing(staff, listingBody({
    slug: "staff-seba",
    websiteUrl: "https://staff.example.com/",
  })), "FORBIDDEN");
});

test("ভূমিকার সীমা: প্রত্যেকে শুধু নিজের অনুমতির কাজ পারে", () => {
  const svc = seeded();
  svc.createListing(owner, listingBody());
  throws(() => svc.createCategory(moderator, { slug: "health",
    nameBn: "স্বাস্থ্য", nameEn: "Health" }), "FORBIDDEN");
  throws(() => svc.createListing(viewer, listingBody({
    slug: "viewer-seba",
    websiteUrl: "https://viewer.example.com/",
  })), "FORBIDDEN");
  throws(() => svc.reviewListing(owner, "shikkha-seba",
    { decision: "approve", reason: "নিজেই অনুমোদন" }), "FORBIDDEN");
  throws(() => svc.reviewListing(catAdmin, "shikkha-seba",
    { decision: "approve", reason: "শ্রেণি প্রশাসক" }), "FORBIDDEN");
  throws(() => svc.listClaims(catAdmin), "FORBIDDEN");
  throws(() => svc.listCorrections(owner), "FORBIDDEN");
  throws(() => svc.getListing({ tenantId: "tenant-1",
    actorId: "x-1", role: "admin" }, "shikkha-seba"), "FORBIDDEN");
});

test("অন্য ভাড়াটের রেকর্ড সব পথে NOT_FOUND, তালিকায় আসে না", () => {
  const svc = published();
  throws(() => svc.getCategory(otherTenant(viewer), "education"),
    "NOT_FOUND");
  throws(() => svc.getListing(otherTenant(viewer), "shikkha-seba"),
    "NOT_FOUND");
  throws(() => svc.claimListing(otherTenant(owner2), "shikkha-seba",
    { evidenceRef: "evidence:x",
      statement: "অন্য ভাড়াটে থেকে দাবি করছি।" }), "NOT_FOUND");
  throws(() => svc.submitCorrection(otherTenant(viewer),
    "shikkha-seba", { fieldName: "titleEn",
      suggestedValue: "Hacked Title" }), "NOT_FOUND");
  throws(() => svc.withdrawListing(otherTenant(moderator),
    "shikkha-seba", { reason: "বন্ধ করা" }), "NOT_FOUND");
  assert.equal(svc.search(otherTenant(viewer), {}).resultCount, 0);
  assert.equal(svc.listCategories(otherTenant(viewer))
    .categories.length, 0);
});

test("অপ্রকাশিত আইটেম অন্য মালিক ও দর্শকের কাছে ফাঁস নয়", () => {
  const svc = seeded();
  svc.createListing(owner, listingBody());
  for (const actor of [viewer, owner2, catAdmin])
    throws(() => svc.getListing(actor, "shikkha-seba"), "NOT_FOUND");
  svc.reviewListing(moderator, "shikkha-seba",
    { decision: "reject", reason: "তথ্য মেলেনি" });
  throws(() => svc.getListing(viewer, "shikkha-seba"), "NOT_FOUND");
  assert.equal(svc.getListing(owner, "shikkha-seba").status,
    "rejected");
  assert.equal(svc.search(viewer, {}).resultCount, 0);
});

test("যোগাযোগ সংগ্রহের পথ বন্ধ: খোঁজায় নয়, সম্মতি ছাড়া কোথাও নয়", () => {
  const svc = seeded();
  svc.createListing(owner, listingBody({ contactConsent: true,
    contactEmail: "seba@example.com",
    contactPhone: "+8801712345678" }));
  svc.reviewListing(moderator, "shikkha-seba",
    { decision: "approve", reason: "তথ্য মিলেছে" });
  const found = svc.search(viewer, {});
  assert.equal(found.results[0].contactEmail, null);
  assert.equal(found.results[0].contactPhone, null);
  assert.ok(!JSON.stringify(found).includes("seba@example.com"));
  const svc2 = seeded();
  svc2.createListing(owner, listingBody());
  svc2.reviewListing(moderator, "shikkha-seba",
    { decision: "approve", reason: "তথ্য মিলেছে" });
  const detail = svc2.getListing(viewer, "shikkha-seba");
  assert.equal(detail.contactEmail, null);
  assert.equal(detail.ownerId, null);
});

test("ভুয়া যাচাই-চিহ্ন নয়: পোর্টের অমিল বা প্রমাণহীন উত্তর unverified", async () => {
  const ports = [
    async (arg) => ({ verified: true, tenantId: "tenant-2",
      listingSlug: arg.listingSlug, websiteUrl: arg.websiteUrl,
      ownerId: arg.ownerId, level: "identity_verified",
      evidenceRef: "evidence:x", linkAlive: true }),
    async (arg) => ({ verified: true, tenantId: arg.tenantId,
      listingSlug: arg.listingSlug, websiteUrl: arg.websiteUrl,
      ownerId: arg.ownerId, level: "identity_verified",
      linkAlive: true }),
    async (arg) => ({ verified: true, tenantId: arg.tenantId,
      listingSlug: arg.listingSlug, websiteUrl: arg.websiteUrl,
      ownerId: arg.ownerId, level: "paid_verified",
      evidenceRef: "evidence:x", linkAlive: true }),
  ];
  for (const verificationPort of ports) {
    const svc = published(seeded(
      new DirectoryService({ verificationPort })));
    const result = await svc.verifyListing(owner, "shikkha-seba");
    assert.equal(result.verificationLevel, "unverified");
  }
});

test("অন্যের সেবা দাবি: প্রমাণ ও মডারেটর ছাড়া হস্তান্তর নয়", () => {
  const svc = published();
  const claim = svc.claimListing(owner2, "shikkha-seba",
    { evidenceRef: "evidence:claim-1",
      statement: "এই সেবাটি আমার বলে দাবি করছি।" });
  throws(() => svc.reviewClaim(owner2, claim.id,
    { decision: "approve", reason: "নিজেই অনুমোদন" }), "FORBIDDEN");
  throws(() => svc.reviewClaim(catAdmin, claim.id,
    { decision: "approve", reason: "শ্রেণি প্রশাসক" }), "FORBIDDEN");
  assert.equal(svc.getListing(moderator, "shikkha-seba").ownerId,
    "owner-1");
  // দাবির প্রমাণ শুধু দাবিকারী ও মডারেটর দেখে।
  assert.equal(svc.listClaims(moderator).claims[0].evidenceRef,
    "evidence:claim-1");
});

test("শ্রেণি বদলে প্রতিদ্বন্দ্বী লুকানো নয়; প্রশাসক আইটেম বন্ধ করতে পারে না", () => {
  const svc = published();
  throws(() => svc.withdrawCategory(catAdmin, "online-course",
    { reason: "প্রতিদ্বন্দ্বী লুকানো" }), "CATEGORY_IN_USE");
  throws(() => svc.withdrawListing(catAdmin, "shikkha-seba",
    { reason: "প্রতিদ্বন্দ্বী বন্ধ" }), "FORBIDDEN");
  assert.equal(svc.search(viewer, {}).resultCount, 1);
});

test("নাম ও প্রস্তাবে স্ক্রিপ্ট বা লিংক নয়; ফেরত কপি বদলালে মূল অক্ষত", () => {
  const svc = seeded();
  throws(() => svc.createListing(owner, listingBody({
    titleEn: "<script>alert(1)</script>",
  })), "PLAIN_TEXT_ONLY");
  throws(() => svc.createListing(owner, listingBody({
    summaryEn: "Visit www.evil.example.com for more details.",
  })), "PLAIN_TEXT_ONLY");
  const svc2 = published();
  throws(() => svc2.submitCorrection(viewer, "shikkha-seba",
    { fieldName: "websiteUrl",
      suggestedValue: "javascript:alert(1)" }), "INVALID_URL");
  throws(() => svc2.submitCorrection(viewer, "shikkha-seba",
    { fieldName: "contactEmail",
      suggestedValue: "evil@example.com" }), "VALIDATION");
  const view = svc2.getListing(viewer, "shikkha-seba");
  view.titleEn = "Hacked";
  view.verificationLevel = "identity_verified";
  const again = svc2.getListing(viewer, "shikkha-seba");
  assert.equal(again.titleEn, "Shikkha Seba");
  assert.equal(again.verificationLevel, "unverified");
});

test("পুরনো revision-এ সংঘর্ষ; পথ-স্তরে ভাড়াটে বদলের চেষ্টা ব্যর্থ", async () => {
  const svc = published();
  const current = svc.getListing(owner, "shikkha-seba");
  throws(() => svc.updateListing(owner, "shikkha-seba",
    { contactConsent: false,
      expectedRevision: current.revision + 5 }),
    "REVISION_CONFLICT");
  const handle = createDirectoryRoutes(svc);
  const forged = await handle({ method: "POST",
    path: "/api/platform/directory/listings", actor: owner2,
    body: listingBody({ slug: "forged-seba",
      websiteUrl: "https://forged.example.com/",
      tenantId: "tenant-2" }) });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(forged.body.error.messages.bn.length > 0);
  assert.ok(!JSON.stringify(forged).includes("tenant-2"));
});

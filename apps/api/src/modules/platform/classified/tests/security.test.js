// ধাপ ৯৩০ Security যাচাই: হুমকির পথ বন্ধ কিনা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { ClassifiedService } from "../service.js";
import { createClassifiedRoutes } from "../routes.js";

const admin = { tenantId: "shop-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "shop-1", actorId: "ed-1", role: "editor" };
const seller = { tenantId: "shop-1", actorId: "s-1", role: "member" };
const buyer = { tenantId: "shop-1", actorId: "b-1", role: "member" };
const otherTenant = { tenantId: "shop-2", actorId: "s-9", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const ad = (over = {}) => ({
  slug: "used-phone-1", listingKind: "physical",
  categorySlug: "electronics",
  titleBn: "ব্যবহৃত ফোন বিক্রি", titleEn: "Used phone for sale",
  descriptionBn: "ভালো অবস্থার ব্যবহৃত ফোন।",
  descriptionEn: "Used phone in good condition.",
  priceKind: "fixed", amountMinor: 1200000, currency: "BDT",
  condition: "used", deliveryKind: "pickup",
  areaBn: "বরিশাল সদর", areaEn: "Barishal Sadar",
  sellerAttestsAdult: true, sellerAttestsOwnership: true,
  sellerAttestsNotCounterfeitOrStolen: true, ...over });
const moderationPort = async ({ adSlug, contentDigest }) => ({
  decision: "approved", adSlug, contentDigest,
  moderationRef: `mod:${adSlug}` });
async function published(svc, body = ad()) {
  svc.createAd(seller, body);
  return svc.submitAd(seller, body.slug, {});
}

test("কর্মী ভূমিকা denied, staffGrant থাকলেও", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "shop-1", actorId: "x-1", role,
      staffGrant: true };
    code(() => svc.listAds(staff), "FORBIDDEN");
    code(() => svc.getAd(staff, "used-phone-1"), "FORBIDDEN");
    code(() => svc.createAd(staff, ad({ slug: "staff-ad-1" })),
      "FORBIDDEN");
  }
});

test("অন্য ভাড়াটের বিজ্ঞাপন সব পথে NOT_FOUND", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  code(() => svc.getAd(otherTenant, "used-phone-1"), "NOT_FOUND");
  code(() => svc.updateAd(otherTenant, "used-phone-1",
    { amountMinor: 1 }), "NOT_FOUND");
  code(() => svc.sendMessage(otherTenant, "used-phone-1",
    { body: "আছে কি?", senderAttestsAdult: true }), "NOT_FOUND");
  code(() => svc.reportAd(otherTenant, "used-phone-1",
    { reasonKind: "scam", note: "সন্দেহজনক বিজ্ঞাপন।" }), "NOT_FOUND");
  assert.equal(svc.listAds(otherTenant).total, 0);
});

test("অন্যের বিজ্ঞাপন সম্পাদনা/প্রত্যাহার/featured করা যায় না", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  code(() => svc.updateAd(buyer, "used-phone-1",
    { amountMinor: 1 }), "NOT_FOUND");
  code(() => svc.withdrawAd(buyer, "used-phone-1",
    { reason: "আমার নয় তবু সরাই" }), "NOT_FOUND");
  await assert.rejects(svc.featureAd(buyer, "used-phone-1",
    { tier: "days_7", idempotencyKey: "k-1" }),
  (e) => e.code === "NOT_FOUND");
  assert.equal(svc.getAd(buyer, "used-phone-1").amountMinor, 1200000);
});

test("নিষিদ্ধ পণ্য: শ্রেণি, শিরোনাম ও কোড-ভাষা সব আটকায়", () => {
  const svc = new ClassifiedService();
  code(() => svc.createAd(seller, ad({ slug: "bad-cat-1",
    categorySlug: "weapons" })), "PROHIBITED_CATEGORY");
  code(() => svc.createAd(seller, ad({ slug: "bad-title-1",
    titleEn: "Counterfeit goods for sale" })), "PROHIBITED_CONTENT");
  code(() => svc.createAd(seller, ad({ slug: "bad-code-1",
    descriptionEn: "c0unterfeit items, cheap" })),
  "PROHIBITED_CONTENT");
  code(() => svc.createAd(seller, ad({ slug: "bad-bn-1",
    titleBn: "চোরাই ফোন বিক্রি" })), "PROHIBITED_CONTENT");
});

test("যোগাযোগের তথ্য ও বাইরের লিংক বিজ্ঞাপন/বার্তায় নয়", async () => {
  const svc = new ClassifiedService({ moderationPort });
  code(() => svc.createAd(seller, ad({ slug: "contact-1",
    descriptionBn: "কল করুন 01712345678 নম্বরে।" })),
  "CONTACT_NOT_ALLOWED");
  code(() => svc.createAd(seller, ad({ slug: "link-1",
    descriptionEn: "See https://example.com for details." })),
  "PLAIN_TEXT_ONLY");
  await published(svc);
  code(() => svc.sendMessage(buyer, "used-phone-1",
    { body: "আমার নম্বর 01712345678, কল দিন।",
      senderAttestsAdult: true }), "CONTACT_NOT_ALLOWED");
  code(() => svc.sendMessage(buyer, "used-phone-1",
    { body: "এই লিংকে যান www.example.com",
      senderAttestsAdult: true }), "PLAIN_TEXT_ONLY");
});

test("বাইরে অগ্রিম টাকার কথা বার্তায় আটকায়", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  svc.sendMessage(buyer, "used-phone-1",
    { body: "ফোনটি নিতে চাই।", senderAttestsAdult: true });
  code(() => svc.sendMessage(seller, "used-phone-1",
    { body: "আগে অগ্রিম টাকা পাঠান, তারপর পাঠাব।", buyerId: "b-1",
      senderAttestsAdult: true }), "ADVANCE_PAYMENT_RISK");
  code(() => svc.sendMessage(seller, "used-phone-1",
    { body: "Please pay in advance to reserve it.", buyerId: "b-1",
      senderAttestsAdult: true }), "ADVANCE_PAYMENT_RISK");
});

test("নিষিদ্ধ ক্ষেত্র: দর্শক/বিক্রির সংখ্যা, ঠিকানা, paid দাবি দেহে নয়", () => {
  const svc = new ClassifiedService();
  for (const field of ["views", "soldCount", "phone", "address",
    "gps", "paid", "featured", "status", "sellerId", "tenantId",
    "childName", "bkashNumber", "priceLabel"]) {
    code(() => svc.createAd(seller, ad({ [field]: 1 })),
      "FORBIDDEN_FIELD");
  }
});

test("শিশু সুরক্ষা: kids শ্রেণিতে নোট আবশ্যিক, যোগাযোগ অভিভাবক-মাত্র", async () => {
  const svc = new ClassifiedService({ moderationPort });
  code(() => svc.createAd(seller, ad({ slug: "kids-toy-1",
    categorySlug: "kids-items",
    titleBn: "শিশুদের খেলনা", titleEn: "Kids toy" })),
  "CHILD_SAFETY");
  const toy = ad({ slug: "kids-toy-1", categorySlug: "kids-items",
    titleBn: "শিশুদের খেলনা", titleEn: "Kids toy",
    safeguardingNoteBn: "শুধু অভিভাবকের সঙ্গে যোগাযোগ, শিশুর তথ্য নয়।",
    safeguardingNoteEn: "Guardian contact only, no child details." });
  const pub = await published(svc, toy);
  assert.equal(pub.audienceClass, "child_directed");
  assert.equal(pub.contactMode, "guardian_only");
  code(() => svc.sendMessage(buyer, "kids-toy-1",
    { body: "খেলনাটি আছে?", senderAttestsAdult: true }),
  "CHILD_SAFETY");
  const ok = svc.sendMessage(buyer, "kids-toy-1",
    { body: "খেলনাটি আছে?", senderAttestsAdult: true,
      guardianAttested: true });
  assert.ok(ok.messageId);
  // শ্রেণি বদলে সুরক্ষা এড়ানো যায় না।
  code(() => svc.updateAd(seller, "kids-toy-1",
    { audienceClass: "general" }), "CHILD_SAFETY");
});

test("ঘোষণা ছাড়া বিজ্ঞাপন বা বার্তা নয়", async () => {
  const svc = new ClassifiedService({ moderationPort });
  code(() => svc.createAd(seller, ad({ sellerAttestsAdult: false })),
    "ATTESTATION_REQUIRED");
  code(() => svc.createAd(seller,
    ad({ sellerAttestsNotCounterfeitOrStolen: false })),
  "ATTESTATION_REQUIRED");
  await published(svc);
  code(() => svc.sendMessage(buyer, "used-phone-1",
    { body: "আছে কি?" }), "ATTESTATION_REQUIRED");
});

test("নিজের বিজ্ঞাপনে বার্তা/রিপোর্ট নয়, নিজের রিপোর্ট নিজে পর্যালোচনা নয়", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  code(() => svc.reportAd(seller, "used-phone-1",
    { reasonKind: "other", note: "নিজেরটাই রিপোর্ট করি।" }),
  "SELF_REPORT");
  const editorSeller = { tenantId: "shop-1", actorId: "s-1",
    role: "editor" };
  const r = svc.reportAd(buyer, "used-phone-1",
    { reasonKind: "scam", note: "সন্দেহজনক মনে হচ্ছে।" });
  code(() => svc.reviewReport(editorSeller, "used-phone-1",
    r.reportId, { decision: "dismiss", reason: "আমার বিজ্ঞাপন ঠিক।" }),
  "SELF_REVIEW");
  code(() => svc.suspendAd(editorSeller, "used-phone-1",
    { reason: "নিজেরটা স্থগিত করি" }), "SELF_REVIEW");
});

test("কিল-সুইচ: নতুন কাজ বন্ধ, প্রত্যাহার/স্থগিত/পর্যালোচনা চলে", async () => {
  const svc = new ClassifiedService({ moderationPort,
    killSwitch: { isEnabled: (name) => name !== "classified" } });
  code(() => svc.createAd(seller, ad()), "MODULE_DISABLED");
  const open = new ClassifiedService({ moderationPort });
  await published(open);
  const r = open.reportAd(buyer, "used-phone-1",
    { reasonKind: "scam", note: "সন্দেহজনক বিজ্ঞাপন।" });
  open.writesEnabled = false;
  code(() => open.createAd(seller, ad({ slug: "new-ad-1" })),
    "MODULE_DISABLED");
  code(() => open.sendMessage(buyer, "used-phone-1",
    { body: "আছে কি?", senderAttestsAdult: true }),
  "MODULE_DISABLED");
  const reviewed = open.reviewReport(editor, "used-phone-1",
    r.reportId, { decision: "uphold", reason: "অভিযোগ সত্য।" });
  assert.equal(reviewed.adStatus, "suspended");
  const withdrawn = open.withdrawAd(seller, "used-phone-1",
    { reason: "আর বিক্রি করব না" });
  assert.equal(withdrawn.status, "withdrawn");
});

test("অডিট অভ্যন্তরীণ, auditChain false, বার্তার মান অডিটে নেই", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  svc.sendMessage(buyer, "used-phone-1",
    { body: "গোপন দরদাম এখানে।", senderAttestsAdult: true });
  code(() => svc.auditTrail(buyer), "FORBIDDEN");
  const trail = svc.auditTrail(admin);
  assert.equal(trail.auditChain, false);
  assert.ok(trail.total >= 3);
  assert.doesNotMatch(JSON.stringify(trail), /গোপন দরদাম/);
});

test("পথে দেহ থেকে ভূমিকা/ভাড়াটে বদলানো যায় না", async () => {
  const svc = new ClassifiedService({ moderationPort });
  const handle = createClassifiedRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/platform/classified/ads", actor: seller,
    body: ad({ role: "tenant_admin", tenantId: "shop-2" }) });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(res.body.error.messages.bn);
  assert.ok(res.body.error.messages.en);
  assert.equal(res.body.screen.languageToggle.count, 1);
});

test("সন্দেহজনক বার্তা পতাকাঙ্কিত হয়, মডারেটর খোলা রিপোর্টেই পড়ে", async () => {
  const svc = new ClassifiedService({ moderationPort });
  await published(svc);
  const m = svc.sendMessage(buyer, "used-phone-1",
    { body: "Gift card দিয়ে দাম দিলে চলবে?", senderAttestsAdult: true });
  assert.equal(m.moderationFlag, true);
  code(() => svc.listMessages(editor, "used-phone-1", "b-1"),
    "NOT_FOUND");
  svc.reportAd(buyer, "used-phone-1",
    { reasonKind: "scam", note: "বার্তায় সন্দেহজনক প্রস্তাব।" });
  assert.equal(svc.listMessages(editor, "used-phone-1", "b-1").total, 1);
  assert.equal(svc.stats(admin).flaggedMessages, 1);
});

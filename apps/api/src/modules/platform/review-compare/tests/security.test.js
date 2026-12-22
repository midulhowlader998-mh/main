// ধাপ ৯৩৫ Security: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { ReviewCompareService } from "../service.js";
import { createReviewCompareRoutes } from "../routes.js";
import { ERROR_TEXT, errorMessages } from "../errors.js";

const admin = { tenantId: "shop-1", actorId: "ta-1", role: "tenant_admin" };
const moderator = { tenantId: "shop-1", actorId: "mod-1", role: "moderator" };
const seller = { tenantId: "shop-1", actorId: "se-1", role: "seller" };
const seller2 = { tenantId: "shop-1", actorId: "se-2", role: "seller" };
const member = { tenantId: "shop-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "shop-1", actorId: "m-2", role: "member" };
const otherTenant = { tenantId: "shop-2", actorId: "m-9", role: "member" };
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const item = (over = {}) => ({
  itemId: "math-course-a", titleBn: "গণিত কোর্স ক",
  titleEn: "Math course A", category: "course",
  summaryBn: "ষষ্ঠ শ্রেণির গণিতের পূর্ণ কোর্স।",
  summaryEn: "A full mathematics course for class six.",
  features: [{ key: "lessons", valueBn: "৪০টি পাঠ",
    valueEn: "40 lessons" }],
  ...over });
const review = (over = {}) => ({
  itemId: "math-course-a", rating: 5,
  body: "পাঠগুলো ধাপে ধাপে সাজানো, অনুশীলনীও যথেষ্ট ছিল।",
  incentivized: false, proofKind: "purchase",
  proofRef: "order:1001", ...over });
const purchasePort = async ({ itemId, authorId, proofKind }) => ({
  verified: true, itemId, authorId, proofKind,
  verificationRef: "verify:order-1001" });
const moderationPort = async ({ reviewId, contentHash }) => ({
  approved: true, reviewId, contentHash,
  moderationRef: `mod:${reviewId}` });
function boundService(over = {}) {
  return new ReviewCompareService(
    { purchaseVerificationPort: purchasePort, moderationPort, ...over });
}
async function publishedReview(svc, over = {}, author = member) {
  const created = await svc.createReview(author, review(over));
  return svc.approveReview(moderator, created.reviewId, {});
}

test("কর্মী ভূমিকা staffGrant থাকলেও denied; ভূমিকা দেহ থেকে আসে না", async () => {
  const svc = boundService();
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "shop-1", actorId: "s-1", role,
      staffGrant: true };
    await rejects(() => svc.listItems(staff), "FORBIDDEN");
    await rejects(() => svc.createItem(staff, item()), "FORBIDDEN");
    await rejects(async () => svc.stats(staff), "FORBIDDEN");
  }
  await svc.createItem(seller, item());
  await rejects(() => svc.createReview(member,
    review({ role: "moderator" })), "FORBIDDEN_FIELD");
  await rejects(() => svc.createReview(member,
    review({ tenantId: "shop-2" })), "FORBIDDEN_FIELD");
  await rejects(() => svc.createReview(member,
    review({ authorId: "m-2" })), "FORBIDDEN_FIELD");
  const handle = createReviewCompareRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/platform/review-compare/reviews",
    actor: { tenantId: "shop-1", actorId: "s-1", role: "staff" },
    body: review() });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "FORBIDDEN");
});

test("ভুয়া রেটিং/ভোট/যাচাই-চিহ্ন বসানোর ক্ষেত্রই নেই", async () => {
  const svc = boundService();
  for (const field of ["averageRating", "reviewCount", "helpfulCount",
    "voteCount", "verified", "proofStatus", "verificationRef",
    "moderationRef", "status", "ranking", "paidAmount"]) {
    await rejects(() => svc.createItem(seller,
      item({ [field]: 5 })), "FORBIDDEN_FIELD");
  }
  await svc.createItem(seller, item());
  for (const field of ["verified", "proofStatus", "helpfulCount",
    "status", "averageRating"]) {
    await rejects(() => svc.createReview(member,
      review({ [field]: true })), "FORBIDDEN_FIELD");
  }
  const view = await svc.getItem(member, "math-course-a");
  assert.equal(view.ratingSummary.averageRating, null);
  assert.equal(svc.stats(admin).reviews, 0);
});

test("অন্য ভাড়াটের পণ্য/রিভিউ/তুলনা সব পথে NOT_FOUND", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  await svc.createItem(seller2, item({ itemId: "math-course-b",
    titleBn: "গণিত কোর্স খ", titleEn: "Math course B" }));
  const published = await publishedReview(svc);
  const cmp = await svc.createComparison(member, {
    titleBn: "তুলনা", titleEn: "Compare",
    itemIds: ["math-course-a", "math-course-b"] });
  await rejects(() => svc.getItem(otherTenant, "math-course-a"),
    "NOT_FOUND");
  await rejects(() => svc.getReview(otherTenant, published.reviewId),
    "NOT_FOUND");
  await rejects(() => svc.voteReview(otherTenant, published.reviewId,
    { isHelpful: true }), "NOT_FOUND");
  await rejects(() => svc.reportReview(otherTenant,
    published.reviewId, { reason: "fake_review" }), "NOT_FOUND");
  await rejects(() => svc.getComparison(otherTenant, cmp.comparisonId),
    "NOT_FOUND");
  await rejects(() => svc.createReview(otherTenant, review()),
    "NOT_FOUND");
  const list = await svc.listItems(otherTenant);
  assert.equal(list.total, 0);
});

test("ভুয়া রিভিউয়ের কারখানা: নকল লেখা, দ্বৈত হিসাব, নিজের অনুমোদন আটকায়", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  const first = await svc.createReview(member, review());
  // একই লেখা অন্য হিসাবে সাজানো প্রশংসা।
  await rejects(() => svc.createReview(member2, review()),
    "DUPLICATE_CONTENT");
  // মডারেটর/প্রশাসক নিজে রিভিউ লিখে নিজে প্রকাশ করতে পারে না:
  // লেখার ভূমিকাই তাদের নেই।
  await rejects(() => svc.createReview(moderator, review({
    body: "মডারেটরের নিজের লেখা রিভিউ এখানে জমা হচ্ছে।" })),
    "FORBIDDEN");
  await rejects(() => svc.createReview(admin, review({
    body: "প্রশাসকের নিজের লেখা রিভিউ এখানে জমা হচ্ছে।" })),
    "FORBIDDEN");
  // বিক্রেতা নিজের পণ্যের রিভিউ অনুমোদনও করতে পারে না।
  await rejects(() => svc.approveReview(
    { ...seller, role: "moderator" }, first.reviewId, {}),
    "SELF_MODERATION");
  const published = await svc.approveReview(moderator,
    first.reviewId, {});
  assert.equal(published.status, "published");
  assert.equal(svc.stats(admin).published, 1);
});

test("প্রতিদ্বন্দ্বীর পরিকল্পিত নিন্দা: জানানোতে রিভিউ নামে না, ভোটে ক্রম বদলায় না", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  const good = await publishedReview(svc);
  const bad = await publishedReview(svc, {
    body: "কিছু পাঠে উদাহরণ কম, তবে সামগ্রিকভাবে চলনসই।",
    rating: 3, proofKind: "none", proofRef: undefined }, member2);
  // প্রতিদ্বন্দ্বী বিক্রেতার জানানোতেই ভালো রিভিউ আড়ালে যায় না।
  await svc.reportReview(seller2, good.reviewId,
    { reason: "fake_review" });
  const read = await svc.getReview(member2, good.reviewId);
  assert.equal(read.status, "published");
  // ভোট কারসাজি: খারাপ রিভিউতে ভোট বাড়লেও ক্রম কালানুক্রমিক।
  await svc.voteReview(member, bad.reviewId, { isHelpful: true });
  await svc.voteReview(seller, bad.reviewId, { isHelpful: true });
  await svc.voteReview(seller2, bad.reviewId, { isHelpful: true });
  const list = await svc.listReviews(member, "math-course-a");
  assert.deepEqual(list.reviews.map((r) => r.reviewId),
    [good.reviewId, bad.reviewId]);
  // নিজের জানানো নিজে খারিজ করা যায় না।
  await rejects(() => svc.dismissReports(
    { ...seller2, role: "moderator" }, good.reviewId,
    { reason: "নিজের জানানো নিজে খারিজ" }), "SELF_MODERATION");
});

test("লেখকের পরিচয় ফাঁস নয়: পরিচয়, প্রমাণ-সূত্র, জানানোর হিসাব প্রকাশ্য নয়", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  const published = await publishedReview(svc);
  await svc.reportReview(member2, published.reviewId,
    { reason: "other", details: "সন্দেহ হচ্ছে" });
  for (const viewer of [member2, seller, seller2]) {
    const view = await svc.getReview(viewer, published.reviewId);
    assert.equal(view.authorId, null);
    assert.equal(view.proofRef, null);
    assert.equal(view.openReportCount, null);
    assert.equal(JSON.stringify(view).includes("order:1001"), false);
  }
  const modView = await svc.getReview(moderator, published.reviewId);
  assert.equal(modView.authorId, "m-1");
  assert.equal(modView.openReportCount, 1);
  // রিভিউতে যোগাযোগের তথ্য বা গোপন তথ্য ঢোকে না।
  await rejects(() => svc.createReview(member2, review({
    body: "আমাকে mail@example.com ঠিকানায় লিখুন বিস্তারিত জানতে।",
    proofKind: "none", proofRef: undefined })),
    "CONTACT_NOT_ALLOWED");
  await rejects(() => svc.createReview(member2, review({
    body: "password: hunter2 লিখে রেখেছি এই রিভিউয়ের ভেতরে।",
    proofKind: "none", proofRef: undefined })),
    "SECRET_IN_CONTENT");
  await rejects(() => svc.createReview(member2, review({
    body: "<script>alert(1)</script> এই রিভিউতে স্ক্রিপ্ট আছে।",
    proofKind: "none", proofRef: undefined })), "PLAIN_TEXT_ONLY");
});

test("কিল-সুইচ: নতুন কাজ ও অনুমোদন বন্ধ, প্রত্যাহার/জানানো/অপসারণ চলে", async () => {
  let enabled = true;
  const svc = boundService({
    killSwitch: { isEnabled: (name) =>
      name === "review-compare" ? enabled : true } });
  await svc.createItem(seller, item());
  const published = await publishedReview(svc);
  const pending = await svc.createReview(member2, review({
    body: "দ্বিতীয় রিভিউ, মডারেশনের অপেক্ষায় আছে এখন।",
    rating: 4, proofKind: "none", proofRef: undefined }));
  enabled = false;
  assert.equal(svc.isFrozen(), true);
  await rejects(() => svc.createItem(seller,
    item({ itemId: "new-course" })), "MODULE_DISABLED");
  await rejects(() => svc.createReview(
    { tenantId: "shop-1", actorId: "m-3", role: "member" },
    review({ body: "বন্ধ অবস্থায় নতুন রিভিউ দেওয়ার চেষ্টা।" })),
    "MODULE_DISABLED");
  await rejects(() => svc.voteReview(member2, published.reviewId,
    { isHelpful: true }), "MODULE_DISABLED");
  await rejects(() => svc.approveReview(moderator, pending.reviewId,
    {}), "MODULE_DISABLED");
  await rejects(() => svc.replyToReview(seller, published.reviewId,
    { body: "বন্ধ অবস্থায় জবাব দেওয়ার চেষ্টা করছি।" }),
    "MODULE_DISABLED");
  // সুরক্ষার কাজ বন্ধ অবস্থাতেও চলে।
  const report = await svc.reportReview(member2, published.reviewId,
    { reason: "child_safety" });
  assert.equal(report.reviewStatus, "under_review");
  const removed = await svc.removeReview(moderator,
    published.reviewId, { reason: "শিশু সুরক্ষা কারণে অপসারণ" });
  assert.equal(removed.status, "removed");
  const withdrawn = await svc.withdrawReview(member2,
    pending.reviewId, { reason: "নিজের রিভিউ প্রত্যাহার" });
  assert.equal(withdrawn.status, "withdrawn");
  // সুইচ নিজে ব্যর্থ হলে বন্ধ ধরা হয় (fail-closed)।
  const broken = boundService({
    killSwitch: { isEnabled: () => { throw new Error("down"); } } });
  assert.equal(broken.isFrozen(), true);
});

test("অডিট অভ্যন্তরীণ, auditChain false, পরিসংখ্যানে ০/০/০, ত্রুটি দুই ভাষায়", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  await publishedReview(svc);
  await rejects(async () => svc.auditTrail(member), "FORBIDDEN");
  const audit = svc.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  assert.ok(audit.total >= 2);
  assert.equal(JSON.stringify(audit).includes("order:1001"), false);
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  for (const [codeName, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, codeName);
    assert.ok(text.en.length > 0, codeName);
    assert.deepEqual(errorMessages(codeName), text);
  }
});

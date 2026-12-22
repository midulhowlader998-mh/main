// ধাপ ৯৩১–৯৩৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ReviewCompareService, REVIEW_ROLES, AUDIENCE_CLASSES,
  ITEM_STATES, REVIEW_STATES, REPLY_STATES, REPORT_STATES,
  PROOF_KINDS, PROOF_STATUSES, REPORT_REASONS } from "../service.js";
import { reviewCompareScreen } from "../screen.js";
import { createReviewCompareRoutes, REVIEW_COMPARE_ROUTES }
  from "../routes.js";

const admin = { tenantId: "shop-1", actorId: "ta-1", role: "tenant_admin" };
const moderator = { tenantId: "shop-1", actorId: "mod-1", role: "moderator" };
const seller = { tenantId: "shop-1", actorId: "se-1", role: "seller" };
const seller2 = { tenantId: "shop-1", actorId: "se-2", role: "seller" };
const member = { tenantId: "shop-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "shop-1", actorId: "m-2", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const item = (over = {}) => ({
  itemId: "math-course-a", titleBn: "গণিত কোর্স ক",
  titleEn: "Math course A", category: "course",
  summaryBn: "ষষ্ঠ শ্রেণির গণিতের পূর্ণ কোর্স।",
  summaryEn: "A full mathematics course for class six.",
  features: [
    { key: "lessons", valueBn: "৪০টি পাঠ", valueEn: "40 lessons" },
    { key: "certificate", valueBn: "আছে", valueEn: "Yes" }],
  ...over });
const itemB = (over = {}) => item({
  itemId: "math-course-b", titleBn: "গণিত কোর্স খ",
  titleEn: "Math course B",
  features: [{ key: "lessons", valueBn: "২৫টি পাঠ",
    valueEn: "25 lessons" }],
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
const entitlementPort = async ({ itemId }) => ({
  entitled: true, itemId, entitlementRef: `ent:${itemId}` });
function boundService(over = {}) {
  return new ReviewCompareService(
    { purchaseVerificationPort: purchasePort, moderationPort, ...over });
}
async function publishedReview(svc, over = {}, author = member) {
  const created = await svc.createReview(author, review(over));
  return svc.approveReview(moderator, created.reviewId, {});
}

test("গণনা বাঁধা: ভূমিকা ৪, শ্রেণি ৪, অবস্থা ২+৭+৫+৩, প্রমাণ ৩+৩, কারণ ৬, পথ ২৬", () => {
  assert.equal(REVIEW_ROLES.length, 4);
  assert.equal(AUDIENCE_CLASSES.length, 4);
  assert.equal(ITEM_STATES.length, 2);
  assert.equal(REVIEW_STATES.length, 7);
  assert.equal(REPLY_STATES.length, 5);
  assert.equal(REPORT_STATES.length, 3);
  assert.equal(PROOF_KINDS.length, 3);
  assert.equal(PROOF_STATUSES.length, 3);
  assert.equal(REPORT_REASONS.length, 6);
  assert.equal(REVIEW_COMPARE_ROUTES.length, 26);
  assert.equal(new Set(REVIEW_COMPARE_ROUTES).size, 26);
  assert.ok(REVIEW_COMPARE_ROUTES.every((r) =>
    r.includes("/api/platform/review-compare/")));
});

test("পুরো প্রবাহ: পণ্য, যাচাইকৃত প্রমাণসহ রিভিউ, মডারেশনে প্রকাশ, ভোট, বিক্রেতার জবাব", async () => {
  const svc = boundService();
  const created = await svc.createItem(seller, item());
  assert.equal(created.status, "active");
  // রিভিউ শূন্য হলে গড় null, ভুয়া ০ নয়।
  assert.equal(created.ratingSummary.publishedReviewCount, 0);
  assert.equal(created.ratingSummary.averageRating, null);
  const draft = await svc.createReview(member, review());
  assert.equal(draft.status, "pending_moderation");
  assert.equal(draft.visible, false);
  assert.equal(draft.proofStatus, "verified");
  // পাঠক ও বিক্রেতার কাছে অপ্রকাশিত রিভিউ অস্তিত্বহীন।
  await rejects(() => svc.getReview(member2, draft.reviewId),
    "NOT_FOUND");
  await rejects(() => svc.getReview(seller, draft.reviewId),
    "NOT_FOUND");
  const published = await svc.approveReview(moderator,
    draft.reviewId, {});
  assert.equal(published.status, "published");
  assert.equal(published.visible, true);
  // লেখকের পরিচয় ও প্রমাণ-সূত্র পাঠকের কাছে যায় না।
  const read = await svc.getReview(member2, draft.reviewId);
  assert.equal(read.authorId, null);
  assert.equal(read.proofRef, null);
  assert.equal(read.proofStatus, "verified");
  const voted = await svc.voteReview(member2, draft.reviewId,
    { isHelpful: true });
  assert.equal(voted.helpfulCount, 1);
  const replied = await svc.replyToReview(seller, draft.reviewId,
    { body: "ধন্যবাদ, আপনার মতামত আমাদের কাজে লাগবে।" });
  assert.equal(replied.reply.status, "pending_moderation");
  assert.equal(replied.reply.visible, false);
  const replyOk = await svc.approveReply(moderator, draft.reviewId, {});
  assert.equal(replyOk.reply.status, "published");
  assert.match(replyOk.reply.body, /ধন্যবাদ/);
  const view = await svc.getItem(member2, "math-course-a");
  assert.equal(view.ratingSummary.averageRating, 5);
  assert.equal(view.ratingSummary.verifiedProofCount, 1);
});

test("ক্রয়-যাচাই পোর্ট অসংযুক্ত হলে প্রমাণ unverified, যাচাইকৃত দাবি নয়", async () => {
  const svc = new ReviewCompareService({ moderationPort });
  await svc.createItem(seller, item());
  const created = await svc.createReview(member, review());
  assert.equal(created.proofStatus, "unverified");
  assert.equal(created.proofStatusReason, "pending_port_unbound");
  const published = await svc.approveReview(moderator,
    created.reviewId, {});
  assert.equal(published.proofStatus, "unverified");
  const stats = svc.stats(admin);
  assert.equal(stats.proofClaimed, 1);
  assert.equal(stats.proofVerified, 0);
  assert.equal(stats.verifiedProofRatio, 0);
  const screen = reviewCompareScreen(
    await svc.screenData(member, "math-course-a"), "bn");
  assert.equal(screen.purchasePortBound, false);
  assert.match(screen.purchasePortLabel, /unverified/);
  assert.equal(screen.reviewCards[0].proofStatus, "unverified");
  assert.match(screen.reviewCards[0].proofLabel, /যাচাই হয়নি/);
});

test("পোর্ট অস্বীকার/অমিল/ব্যর্থ হলেও unverified; প্রমাণ ছাড়া দাবি নয়", async () => {
  for (const port of [
    async () => ({ verified: false }),
    async () => ({ verified: true, itemId: "other-item",
      verificationRef: "verify:x" }),
    async () => { throw new Error("down"); },
  ]) {
    const svc = new ReviewCompareService(
      { purchaseVerificationPort: port, moderationPort });
    await svc.createItem(seller, item());
    const created = await svc.createReview(member, review());
    assert.equal(created.proofStatus, "unverified");
  }
  const svc = boundService();
  await svc.createItem(seller, item());
  await rejects(() => svc.createReview(member,
    review({ proofRef: undefined })), "PROOF_REF_REQUIRED");
  const noClaim = await svc.createReview(member,
    review({ proofKind: "none", proofRef: undefined }));
  assert.equal(noClaim.proofStatus, "not_claimed");
});

test("মডারেশন পোর্ট অসংযুক্ত হলে অনুমোদিত রিভিউও moderation_pending, দৃশ্যমান নয়", async () => {
  const svc = new ReviewCompareService(
    { purchaseVerificationPort: purchasePort });
  await svc.createItem(seller, item());
  const created = await svc.createReview(member, review());
  const approved = await svc.approveReview(moderator,
    created.reviewId, {});
  assert.equal(approved.status, "moderation_pending");
  assert.equal(approved.visible, false);
  const list = await svc.listReviews(member2, "math-course-a");
  assert.equal(list.total, 0);
  assert.equal(list.ratingSummary.averageRating, null);
  const screen = reviewCompareScreen(
    await svc.screenData(member2, "math-course-a"), "en");
  assert.equal(screen.moderationPortBound, false);
  assert.match(screen.moderationPortLabel, /not visible/);
});

test("অর্থের বিনিময়ে রিভিউ ঘোষণা ছাড়া নয়; ঘোষণাসহ পর্দায় স্পষ্ট", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  await rejects(() => svc.createReview(member,
    review({ incentivized: undefined })),
    "INCENTIVE_DISCLOSURE_REQUIRED");
  await rejects(() => svc.createReview(member,
    review({ incentivized: true })),
    "INCENTIVE_DISCLOSURE_REQUIRED");
  await rejects(() => svc.createReview(member,
    review({ disclosureBn: "টাকা পেয়েছি এই রিভিউয়ের জন্য।",
      disclosureEn: "I was paid for this review." })),
    "INCENTIVE_DISCLOSURE_REQUIRED");
  const paid = await publishedReview(svc, {
    incentivized: true,
    disclosureBn: "বিক্রেতার কাছ থেকে সুবিধা পেয়ে লিখেছি।",
    disclosureEn: "Written after receiving a benefit." });
  assert.equal(paid.incentivized, true);
  const screen = reviewCompareScreen(
    await svc.screenData(member2, "math-course-a"), "bn");
  assert.match(screen.reviewCards[0].incentivizedLabel, /ঘোষিত/);
  assert.match(screen.reviewCards[0].disclosure, /সুবিধা/);
  const view = await svc.getItem(member2, "math-course-a");
  assert.equal(view.ratingSummary.incentivizedCount, 1);
});

test("মান-নম্বর ছাড়া শুধু লেখা নয়; বিক্রেতা নিজের পণ্যের রিভিউ নয়", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  await rejects(() => svc.createReview(member,
    review({ rating: undefined })), "RATING_REQUIRED");
  await rejects(() => svc.createReview(member, review({ rating: 0 })),
    "RATING_REQUIRED");
  await rejects(() => svc.createReview(member, review({ rating: 6 })),
    "RATING_REQUIRED");
  await rejects(() => svc.createReview(member, review({ rating: 4.5 })),
    "RATING_REQUIRED");
  await rejects(() => svc.createReview(seller, review()),
    "SELF_REVIEW");
  // অন্য বিক্রেতা রিভিউ দিতে পারে, নিজেরটায় নয়।
  const other = await svc.createReview(seller2, review());
  assert.equal(other.status, "pending_moderation");
});

test("দ্বৈত রিভিউ আটকায়, হুবহু দ্বৈত জমায় একই ফল, নকল লেখা নয়", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  await svc.createItem(seller2, itemB());
  const first = await svc.createReview(member,
    review({ idempotencyKey: "submit-1" }));
  const again = await svc.createReview(member,
    review({ idempotencyKey: "submit-1" }));
  assert.equal(again.duplicate, true);
  assert.equal(again.reviewId, first.reviewId);
  await rejects(() => svc.createReview(member,
    review({ idempotencyKey: "submit-1", rating: 3 })),
    "IDEMPOTENCY_CONFLICT");
  await rejects(() => svc.createReview(member, review({ rating: 3 })),
    "DUPLICATE_REVIEW");
  // হুবহু একই লেখা অন্য লেখক বা অন্য পণ্যে সাজানো রিভিউ।
  await rejects(() => svc.createReview(member2, review()),
    "DUPLICATE_CONTENT");
  await rejects(() => svc.createReview(member,
    review({ itemId: "math-course-b" })), "DUPLICATE_CONTENT");
  const stats = svc.stats(admin);
  assert.equal(stats.reviews, 1);
});

test("তুলনা ছক: একই শ্রেণি, বৈশিষ্ট্য পণ্য থেকে, না থাকলে সৎ null, গড় আসল রিভিউ থেকে", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  await svc.createItem(seller2, itemB());
  await svc.createItem(seller, item({ itemId: "ebook-x",
    category: "ebook", titleBn: "ইবুক", titleEn: "Ebook" }));
  await publishedReview(svc);
  await rejects(() => svc.createComparison(member, {
    titleBn: "তুলনা", titleEn: "Compare",
    itemIds: ["math-course-a", "ebook-x"] }), "CATEGORY_MISMATCH");
  await rejects(() => svc.createComparison(member, {
    titleBn: "তুলনা", titleEn: "Compare",
    itemIds: ["math-course-a"] }), "VALIDATION");
  await rejects(() => svc.createComparison(member, {
    titleBn: "তুলনা", titleEn: "Compare",
    itemIds: ["math-course-a", "math-course-a"] }), "VALIDATION");
  // তুলনায় মিথ্যা বৈশিষ্ট্য ঢোকানোর ক্ষেত্রই নেই।
  await rejects(() => svc.createComparison(member, {
    titleBn: "তুলনা", titleEn: "Compare",
    itemIds: ["math-course-a", "math-course-b"],
    features: [{ key: "lessons", valueBn: "৯৯৯", valueEn: "999" }] }),
    "FORBIDDEN_FIELD");
  const cmp = await svc.createComparison(member, {
    titleBn: "কোর্স তুলনা", titleEn: "Course comparison",
    itemIds: ["math-course-a", "math-course-b"] });
  assert.equal(cmp.columns[0].ratingSummary.averageRating, 5);
  assert.equal(cmp.columns[1].ratingSummary.averageRating, null);
  const lessons = cmp.rows.find((r) => r.key === "lessons");
  assert.equal(lessons.values[0].valueEn, "40 lessons");
  assert.equal(lessons.values[1].valueEn, "25 lessons");
  const certificate = cmp.rows.find((r) => r.key === "certificate");
  assert.equal(certificate.values[1], null);
  // তুলনা মালিকের নিজের; অন্যের কাছে অস্তিত্বহীন।
  await rejects(() => svc.getComparison(member2, cmp.comparisonId),
    "NOT_FOUND");
  const screen = reviewCompareScreen(
    await svc.screenData(member, "math-course-a", cmp.comparisonId),
    "bn");
  assert.equal(screen.comparison.rows.length, 2);
  assert.match(screen.comparison.rows[1].values[1], /তথ্য নেই/);
});

test("সহায়ক ভোট: নিজের রিভিউতে নয়, একজনের এক ভোট, বদলানো যায়, ক্রম বদলায় না", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  const first = await publishedReview(svc);
  const second = await publishedReview(svc, {
    body: "ভিডিওর মান ভালো, তবে কিছু পাঠে শব্দ কম ছিল।",
    rating: 4, proofKind: "none", proofRef: undefined }, member2);
  await rejects(() => svc.voteReview(member, first.reviewId,
    { isHelpful: true }), "SELF_VOTE");
  await svc.voteReview(member2, first.reviewId, { isHelpful: true });
  const dup = await svc.voteReview(member2, first.reviewId,
    { isHelpful: true });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.helpfulCount, 1);
  const changed = await svc.voteReview(member2, first.reviewId,
    { isHelpful: false });
  assert.equal(changed.helpfulCount, 0);
  assert.equal(changed.notHelpfulCount, 1);
  await svc.voteReview(member, second.reviewId, { isHelpful: true });
  await svc.voteReview(seller, second.reviewId, { isHelpful: true });
  const list = await svc.listReviews(member, "math-course-a");
  assert.deepEqual(list.reviews.map((r) => r.reviewId),
    [first.reviewId, second.reviewId]);
  assert.equal(list.ratingSummary.averageRating, 4.5);
});

test("জানানো: সাধারণ কারণে রিভিউ নামে না, নিরাপত্তা-কারণে আড়ালে, অপসারণ মডারেটরের", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  const published = await publishedReview(svc);
  const report = await svc.reportReview(seller2, published.reviewId,
    { reason: "fake_review" });
  assert.equal(report.status, "open");
  assert.equal(report.reviewStatus, "published");
  const dup = await svc.reportReview(seller2, published.reviewId,
    { reason: "fake_review" });
  assert.equal(dup.duplicate, true);
  const safety = await svc.reportReview(member2, published.reviewId,
    { reason: "personal_info" });
  assert.equal(safety.reviewStatus, "under_review");
  const list = await svc.listReviews(member2, "math-course-a");
  assert.equal(list.total, 0);
  const dismissed = await svc.dismissReports(moderator,
    published.reviewId, { reason: "যাচাইয়ে ব্যক্তিগত তথ্য মেলেনি" });
  assert.equal(dismissed.status, "published");
  assert.equal(dismissed.dismissed, 2);
  await svc.reportReview(member2, published.reviewId,
    { reason: "undisclosed_incentive" });
  const removed = await svc.removeReview(moderator,
    published.reviewId, { reason: "ঘোষণা ছাড়া অর্থের রিভিউ প্রমাণিত" });
  assert.equal(removed.status, "removed");
  assert.equal(svc.stats(admin).openReports, 0);
  // অপসারিত লেখক আবার রিভিউ দিয়ে এড়াতে পারে না।
  await rejects(() => svc.createReview(member, review({
    body: "আবার নতুন করে লিখছি এই কোর্স সম্পর্কে মতামত।" })),
    "INVALID_STATE");
});

test("বিক্রেতা রিভিউ মুছতে পারে না; প্রত্যাহার করা পণ্যের রিভিউ থেকে যায়", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  const published = await publishedReview(svc);
  await rejects(() => svc.removeReview(seller, published.reviewId,
    { reason: "খারাপ রিভিউ সরাও" }), "SELLER_CANNOT_REMOVE");
  await rejects(() => svc.withdrawReview(seller, published.reviewId,
    { reason: "সরিয়ে দাও" }), "SELLER_CANNOT_REMOVE");
  const withdrawnItem = await svc.withdrawItem(seller,
    "math-course-a", { reason: "কোর্স বন্ধ" });
  assert.equal(withdrawnItem.status, "withdrawn");
  const list = await svc.listReviews(member2, "math-course-a");
  assert.equal(list.total, 1);
  assert.equal(list.reviews[0].itemStatus, "withdrawn");
  await rejects(() => svc.createReview(member2, review({
    body: "বন্ধ কোর্সে নতুন রিভিউ দেওয়ার চেষ্টা করছি।" })),
    "INVALID_STATE");
});

test("শিশু সুরক্ষা: শিশু-নির্দেশিত পণ্যে রিভিউ নেই, নোট আবশ্যিক, প্রাপ্তবয়স্ক আটকে থাকে", async () => {
  const svc = boundService();
  await rejects(() => svc.createItem(seller, item({
    itemId: "kids-course", audienceClass: "child_directed" })),
    "CHILD_SAFETY");
  const kids = await svc.createItem(seller, item({
    itemId: "kids-course", audienceClass: "child_directed",
    safeguardingNoteBn: "শিশুদের জন্য নিরাপদ, যোগাযোগের পথ নেই।",
    safeguardingNoteEn: "Safe for children, no contact path." }));
  assert.equal(kids.reviewsEnabled, false);
  await rejects(() => svc.createReview(member,
    review({ itemId: "kids-course" })), "REVIEWS_DISABLED");
  await rejects(() => svc.createItem(seller, item({
    itemId: "teen-course", audienceClass: "teen" })), "CHILD_SAFETY");
  await svc.createItem(seller, item({ itemId: "adult-course",
    audienceClass: "adult_only" }));
  const withheld = await svc.getItem(member, "adult-course");
  assert.equal(withheld.bodyWithheld, true);
  assert.equal(withheld.titleBn, null);
  assert.equal(withheld.ratingSummary, null);
  await rejects(() => svc.createReview(member,
    review({ itemId: "adult-course" })), "FORBIDDEN");
  const entitledSvc = boundService({ entitlementPort });
  await entitledSvc.createItem(seller, item({
    itemId: "adult-course", audienceClass: "adult_only" }));
  const seen = await entitledSvc.getItem(member, "adult-course");
  assert.equal(seen.bodyWithheld, false);
});

test("রিভিউ সম্পাদনায় আবার মডারেশন, ভোট মুছে যায়, সংস্করণ-সংঘর্ষ ধরা পড়ে", async () => {
  const svc = boundService();
  await svc.createItem(seller, item());
  const published = await publishedReview(svc);
  await svc.voteReview(member2, published.reviewId,
    { isHelpful: true });
  await rejects(() => svc.updateReview(member, published.reviewId, {
    rating: 3, body: "আপডেটের পর মান কমেছে, পাঠ অসম্পূর্ণ লাগছে।",
    incentivized: false, proofKind: "none",
    expectedRevision: 99 }), "REVISION_CONFLICT");
  const edited = await svc.updateReview(member, published.reviewId, {
    rating: 3, body: "আপডেটের পর মান কমেছে, পাঠ অসম্পূর্ণ লাগছে।",
    incentivized: false, proofKind: "none" });
  assert.equal(edited.status, "pending_moderation");
  assert.equal(edited.helpfulCount, 0);
  const list = await svc.listReviews(member2, "math-course-a");
  assert.equal(list.total, 0);
});

test("পর্দা: একটিমাত্র বাংলা|EN, খালি অবস্থা সৎ, ঘোষণা ও প্রমাণের লেবেল", async () => {
  const svc = new ReviewCompareService();
  const empty = reviewCompareScreen(await svc.screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.deepEqual(empty.languageToggle.options, ["bn", "en"]);
  assert.equal(empty.auditChain, false);
  assert.equal(empty.live, false);
  assert.equal(empty.minTouchTargetPx, 44);
  await svc.createItem(seller, item());
  const screen = reviewCompareScreen(
    await svc.screenData(member, "math-course-a"), "en");
  assert.equal(screen.itemCards[0].averageRating, null);
  assert.match(screen.itemCards[0].noReviewsLabel, /No published/);
});

test("পথ-কারখানা: খণ্ডের API নাম-স্থানে, ভুল পদ্ধতিতে ৪০৫, ত্রুটিতে বাংলা+ইংরেজি", async () => {
  const svc = boundService();
  const handle = createReviewCompareRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/review-compare/items", actor: seller,
    body: item() });
  assert.equal(created.status, 201);
  const posted = await handle({ method: "POST",
    path: "/api/platform/review-compare/reviews", actor: member,
    body: review() });
  assert.equal(posted.status, 201);
  const reviewId = posted.body.reviewId;
  const approved = await handle({ method: "POST",
    path: `/api/platform/review-compare/reviews/${reviewId}/approve`,
    actor: moderator, body: {} });
  assert.equal(approved.body.status, "published");
  const voted = await handle({ method: "POST",
    path: `/api/platform/review-compare/reviews/${reviewId}/vote`,
    actor: member2, body: { isHelpful: true } });
  assert.equal(voted.body.helpfulCount, 1);
  const listed = await handle({ method: "GET",
    path: "/api/platform/review-compare/items/math-course-a/reviews",
    actor: member2 });
  assert.equal(listed.body.total, 1);
  const deleted = await handle({ method: "DELETE",
    path: `/api/platform/review-compare/reviews/${reviewId}`,
    actor: seller, body: {} });
  assert.equal(deleted.status, 405);
  const missing = await handle({ method: "GET",
    path: "/api/platform/review-compare/items/nope-item",
    actor: member });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 0);
  assert.ok(missing.body.error.messages.en.length > 0);
  assert.equal(missing.body.screen.languageToggle.count, 1);
});

test("মাইগ্রেশন: RLS, ঘোষণা ও যাচাই-চিহ্নের বাঁধা, তারিখ/সময় নেই, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_review_compare.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_review_compare.down.sql", import.meta.url),
    "utf8");
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /current_setting\('app\.tenant_id', true\)/);
  assert.match(sql, /rating integer NOT NULL CHECK \(rating BETWEEN 1 AND 5\)/);
  assert.match(sql, /incentivized = false/);
  assert.match(sql, /proof_status = 'verified'/);
  assert.match(sql, /moderated_by <> author_id/);
  assert.match(sql, /platform_reviews_one_active/);
  assert.doesNotMatch(sql,
    /timestamptz|timestamp|created_at|updated_at|average_rating/i);
  assert.match(down, /DROP TABLE IF EXISTS platform_reviews;/);
  assert.match(down, /DROP TABLE IF EXISTS platform_review_items;/);
});

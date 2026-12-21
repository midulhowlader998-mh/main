// QA tests (steps 426-429): verified-purchase gate, aggregate
// honesty, seller response, reports/moderation, refund marking,
// edit history, screen/API agreement, bn/en.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ReviewService, createReviewRoutes,
  screenForProductReviews, screenForReviewForm } from "../index.js";

const buyer = { tenantId: "t1", userId: "b1", role: "buyer" };
const buyer2 = { tenantId: "t1", userId: "b2", role: "buyer" };
const buyer3 = { tenantId: "t1", userId: "b3", role: "buyer" };
const seller = { tenantId: "t1", userId: "s1", role: "creator" };
const rival = { tenantId: "t1", userId: "s2", role: "creator" };
const guest = { tenantId: "t1", userId: "g1", role: "guest" };
const moderator = { tenantId: "t1", userId: "m1", role: "moderator" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };

// Host purchase port stub: proof exists only for known refs, and
// seller/version come from the proof, never the payload.
function port(proofs) {
  return {
    async verify({ tenantId, buyerId, productId, purchaseRef }) {
      const p = proofs[purchaseRef];
      if (!p) return null;
      return { tenantId, buyerId, productId, status: "completed", ...p };
    },
  };
}
const stdPort = () => port({
  "ref-1": { purchaseId: "pur-1", sellerId: "s1", purchasedVersion: 2 },
  "ref-2": { purchaseId: "pur-2", sellerId: "s1", purchasedVersion: 2 },
  "ref-3": { purchaseId: "pur-3", sellerId: "s1", purchasedVersion: 3 },
  "ref-self": { purchaseId: "pur-self", sellerId: "b1", purchasedVersion: 2 },
  "ref-refunded": { purchaseId: "pur-r", sellerId: "s1",
    purchasedVersion: 2, refunded: true },
});
const svc = (opts = {}) =>
  new ReviewService({ purchasePort: stdPort(), ...opts });
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
const acode = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};
const mk = (s, actor = buyer, over = {}) => s.createReview(actor, {
  productId: "prod-1", purchaseRef: "ref-1", rating: 5,
  body: "খুব ভালো কোর্স, উদাহরণগুলো কাজের।", locale: "bn", ...over,
});

test("main flow: verified purchase publishes; aggregate from real rows", async () => {
  const s = svc();
  const r = await mk(s);
  assert.equal(r.status, "published");
  assert.equal(r.verifiedPurchase, true);
  assert.equal(r.purchasedVersion, 2);
  await mk(s, buyer2, { purchaseRef: "ref-2", rating: 3,
    body: "মোটামুটি, আরো অনুশীলনী চাই।" });
  const list = s.listProductReviews(guest, "prod-1");
  assert.equal(list.reviews.length, 2);
  assert.equal(list.aggregate.count, 2);
  assert.equal(list.aggregate.average, 4);
  assert.deepEqual(list.aggregate.distribution,
    { 1: 0, 2: 0, 3: 1, 4: 0, 5: 1 });
  assert.equal(list.aggregate.byVersion.length, 1);
  // Public view hides buyer/purchase identity.
  assert.equal(list.reviews[0].buyerId, undefined);
  assert.equal(list.reviews[0].purchaseId, undefined);
  assert.equal(list.reviews[0].sellerId, undefined);
});

test("aggregate honesty: zero reviews -> count 0, average null, empty screen", () => {
  const s = svc();
  const agg = s.aggregate(guest, "prod-none");
  assert.equal(agg.count, 0);
  assert.equal(agg.average, null);
  assert.deepEqual(agg.distribution, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
  const html = screenForProductReviews(
    s.listProductReviews(guest, "prod-none"), "bn");
  assert.match(html, /এখনো কোনো রিভিউ নেই/);
  assert.match(html, /গড় এখনো নেই/);
  assert.doesNotMatch(html, /Average: 0|গড়: 0/);
  const en = screenForProductReviews(
    s.listProductReviews(guest, "prod-none"), "en");
  assert.match(en, /No reviews yet/);
});

test("gate: no port = honest 503; unknown purchase and guest rejected", async () => {
  const bare = new ReviewService();
  assert.equal(await acode(() => mk(bare)),
    "PURCHASE_VERIFICATION_UNAVAILABLE");
  const s = svc();
  assert.equal(await acode(() => mk(s, buyer, { purchaseRef: "ref-x" })),
    "PURCHASE_NOT_VERIFIED");
  assert.equal(await acode(() => mk(s, guest)), "FORBIDDEN");
  assert.equal(s.aggregate(guest, "prod-1").count, 0);
});

test("gate: self-review and already-refunded purchase rejected", async () => {
  const s = svc();
  assert.equal(await acode(() => mk(s, buyer, { purchaseRef: "ref-self" })),
    "SELF_REVIEW_FORBIDDEN");
  assert.equal(await acode(() => mk(s, buyer, { purchaseRef: "ref-refunded" })),
    "PURCHASE_REFUNDED");
});

test("one review per purchase, even after withdrawal", async () => {
  const s = svc();
  const r = await mk(s);
  assert.equal(await acode(() => mk(s, buyer2,
    { body: "অন্য লেখা, একই ক্রয়।" })), "DUPLICATE_REVIEW");
  s.withdrawReview(buyer, r.id);
  assert.equal(await acode(() => mk(s)), "DUPLICATE_REVIEW");
  assert.equal(s.aggregate(guest, "prod-1").average, null);
});

test("fake aggregate/identity fields are rejected, never stored", async () => {
  const s = svc();
  for (const f of ["averageRating", "ratingCount", "verified",
    "sellerId", "status", "helpfulCount"])
    assert.equal(await acode(() => mk(s, buyer, { [f]: 5 })), "VALIDATION", f);
  assert.equal(await acode(() => mk(s, buyer, { rating: 6 })), "VALIDATION");
  assert.equal(await acode(() => mk(s, buyer, { rating: 4.5 })), "VALIDATION");
  assert.equal(await acode(() => mk(s, buyer, { body: "   " })), "VALIDATION");
});

test("personal info / link / duplicate text go to moderation, not counted", async () => {
  const s = svc();
  const r1 = await mk(s, buyer,
    { body: "যোগাযোগ করুন test@example.com ঠিকানায়।" });
  assert.equal(r1.status, "pending_moderation");
  assert.ok(r1.flags.includes("personal_info"));
  assert.equal(s.aggregate(guest, "prod-1").count, 0);
  assert.equal(code(() => s.getReview(guest, r1.id)), "NOT_FOUND");
  const queue = s.listModerationQueue(moderator);
  assert.equal(queue.reviews.length, 1);
  const approved = s.moderate(moderator, r1.id, { decision: "approve" });
  assert.equal(approved.status, "published");
  assert.equal(s.aggregate(guest, "prod-1").count, 1);
  const r2 = await mk(s, buyer2, { purchaseRef: "ref-2",
    body: "বিস্তারিত https://example.com পাতায়।" });
  assert.equal(r2.status, "pending_moderation");
  assert.ok(r2.flags.includes("external_link"));
  const r3 = await mk(s, buyer, { purchaseRef: "ref-3",
    productId: "prod-2",
    body: "যোগাযোগ করুন test@example.com ঠিকানায়।" });
  assert.ok(r3.flags.includes("duplicate_text"));
});

test("seller response: one active, moderated for personal info, no rating change", async () => {
  const s = svc();
  const r = await mk(s, buyer, { rating: 2, body: "আশা অনুযায়ী হয়নি।" });
  assert.equal(code(() => s.respond(rival, r.id, { body: "ধন্যবাদ।" })),
    "NOT_FOUND");
  const withResp = s.respond(seller, r.id,
    { body: "দুঃখিত, পরের সংস্করণে ঠিক করা হবে।", locale: "bn" });
  assert.equal(withResp.response.status, "published");
  assert.equal(code(() => s.respond(seller, r.id, { body: "আবার।" })),
    "DUPLICATE_RESPONSE");
  assert.equal(s.aggregate(guest, "prod-1").average, 2);
  // Edit into personal info -> held for moderation, hidden publicly.
  const edited = s.editResponse(seller, r.id,
    { body: "আমাকে 01712345678 নম্বরে কল করুন।" });
  assert.equal(edited.response.status, "pending_moderation");
  assert.equal(s.getReview(guest, r.id).response, null);
  const queue = s.listModerationQueue(moderator);
  assert.equal(queue.responses.length, 1);
  s.moderateResponse(moderator, r.id,
    { decision: "remove", reasonCode: "personal_info",
      reason: "ব্যক্তিগত নম্বর দেওয়া হয়েছে।" });
  // Moderator-removed response cannot simply be reposted.
  assert.equal(code(() => s.respond(seller, r.id, { body: "নতুন জবাব।" })),
    "INVALID_TRANSITION");
});

test("reports never auto-hide; moderator decision removes with reason", async () => {
  const s = svc();
  const r = await mk(s, buyer, { rating: 1, body: "একদম কাজের নয়।" });
  const rep1 = s.report(rival, r.id, { reasonCode: "misleading" });
  s.report(buyer2, r.id, { reasonCode: "spam" });
  s.report(buyer3, r.id, { reasonCode: "abuse" });
  // Still published and counted despite three reports.
  assert.equal(s.getReview(guest, r.id).status, "published");
  assert.equal(s.aggregate(guest, "prod-1").count, 1);
  assert.equal(code(() => s.report(rival, r.id, { reasonCode: "spam" })),
    "DUPLICATE_REPORT");
  assert.equal(code(() => s.report(buyer, r.id, { reasonCode: "spam" })),
    "CONFLICT_OF_INTEREST");
  const dismissed = s.decideReport(moderator, rep1.id,
    { decision: "dismiss", reason: "মতামত বৈধ।" });
  assert.equal(dismissed.review.status, "published");
  const pending = s.listReports(moderator, r.id)
    .find((x) => x.status === "pending");
  assert.equal(code(() => s.decideReport(moderator, pending.id,
    { decision: "uphold" })), "REASON_REQUIRED");
  const upheld = s.decideReport(moderator, pending.id,
    { decision: "uphold", reason: "নীতিমালা ভঙ্গ প্রমাণিত।" });
  assert.equal(upheld.review.status, "removed");
  assert.equal(s.aggregate(guest, "prod-1").average, null);
  // Removed review history stays readable to author/moderator.
  assert.equal(s.getReview(buyer, r.id).removalReasonCode, "spam");
  assert.equal(code(() => s.getReview(guest, r.id)), "NOT_FOUND");
});

test("moderator conflicts: author, seller and reporter cannot judge", async () => {
  const s = svc();
  const r = await mk(s, buyer,
    { body: "মেইল করুন a@b.example ঠিকানায়।" });
  const authorMod = { tenantId: "t1", userId: "b1", role: "moderator" };
  const sellerMod = { tenantId: "t1", userId: "s1", role: "moderator" };
  assert.equal(code(() => s.moderate(authorMod, r.id,
    { decision: "approve" })), "CONFLICT_OF_INTEREST");
  assert.equal(code(() => s.moderate(sellerMod, r.id,
    { decision: "approve" })), "CONFLICT_OF_INTEREST");
  assert.equal(code(() => s.moderate(buyer2, r.id,
    { decision: "approve" })), "FORBIDDEN");
  s.moderate(moderator, r.id, { decision: "approve" });
  const rep = s.report(buyer2, r.id, { reasonCode: "spam" });
  const reporterMod = { tenantId: "t1", userId: "b2", role: "moderator" };
  assert.equal(code(() => s.decideReport(reporterMod, rep.id,
    { decision: "dismiss" })), "CONFLICT_OF_INTEREST");
});

test("refund after publish: review stays, marked, still counted", async () => {
  const s = svc();
  const r = await mk(s, buyer, { rating: 1, body: "টাকা ফেরত চাই।" });
  assert.equal(code(() => s.markPurchaseRefunded(buyer,
    { purchaseId: "pur-1" })), "FORBIDDEN");
  const marked = s.markPurchaseRefunded(ops, { purchaseId: "pur-1" });
  assert.equal(marked.purchaseRefunded, true);
  assert.equal(marked.status, "published");
  const agg = s.aggregate(guest, "prod-1");
  assert.equal(agg.count, 1);
  assert.equal(agg.average, 1);
  assert.equal(agg.refundedCount, 1);
  const again = s.markPurchaseRefunded(ops, { purchaseId: "pur-1" });
  assert.equal(again.duplicate, true);
  const html = screenForProductReviews(
    s.listProductReviews(guest, "prod-1"), "bn");
  assert.match(html, /ফেরত পাওয়া ক্রয়/);
  assert.equal(r.purchaseRefunded, false);
});

test("edit: limit, history, version conflict, edited-after-response mark", async () => {
  const s = svc();
  const r = await mk(s);
  s.respond(seller, r.id, { body: "ধন্যবাদ!" });
  assert.equal(code(() => s.editReview(buyer2, r.id, { rating: 1 })),
    "NOT_FOUND");
  assert.equal(code(() => s.editReview(buyer, r.id,
    { rating: 4, expectedVersion: 99 })), "VERSION_CONFLICT");
  let cur = s.editReview(buyer, r.id, { rating: 4 });
  assert.equal(cur.editedAfterResponse, true);
  cur = s.editReview(buyer, r.id, { body: "ভালো, তবে ধীর।" });
  cur = s.editReview(buyer, r.id, { rating: 3 });
  assert.equal(code(() => s.editReview(buyer, r.id, { rating: 2 })),
    "EDIT_LIMIT");
  const edits = s.listEdits(buyer, r.id);
  assert.equal(edits.length, 3);
  assert.equal(edits[0].before.rating, 5);
  assert.equal(edits[0].after.rating, 4);
  assert.equal(s.aggregate(guest, "prod-1").average, 3);
});

test("version breakdown: old-version reviews stay labelled", async () => {
  const s = svc();
  await mk(s, buyer, { rating: 5 });
  await mk(s, buyer3, { purchaseRef: "ref-3", rating: 2,
    body: "নতুন সংস্করণে সমস্যা।" });
  const agg = s.aggregate(guest, "prod-1");
  assert.equal(agg.count, 2);
  const v2 = agg.byVersion.find((x) => x.version === "2");
  const v3 = agg.byVersion.find((x) => x.version === "3");
  assert.equal(v2.average, 5);
  assert.equal(v3.average, 2);
  const onlyV3 = s.listProductReviews(guest, "prod-1", { version: 3 });
  assert.equal(onlyV3.reviews.length, 1);
  assert.equal(onlyV3.aggregate.average, 2);
});

test("helpful votes: one per person, not author/seller, real count", async () => {
  const s = svc();
  const r = await mk(s);
  assert.equal(s.voteHelpful(buyer2, r.id).helpfulCount, 1);
  const dup = s.voteHelpful(buyer2, r.id);
  assert.equal(dup.helpfulCount, 1);
  assert.equal(dup.duplicate, true);
  assert.equal(code(() => s.voteHelpful(buyer, r.id)),
    "CONFLICT_OF_INTEREST");
  assert.equal(code(() => s.voteHelpful(seller, r.id)),
    "CONFLICT_OF_INTEREST");
  assert.equal(s.unvoteHelpful(buyer2, r.id).helpfulCount, 0);
});

test("idempotency replay and conflict", async () => {
  const s = svc();
  const first = await mk(s, buyer, { idempotencyKey: "k-1" });
  const replay = await mk(s, buyer, { idempotencyKey: "k-1" });
  assert.equal(replay.id, first.id);
  assert.equal(replay.duplicate, true);
  assert.equal(await acode(() => mk(s, buyer,
    { idempotencyKey: "k-1", rating: 1 })), "IDEMPOTENCY_CONFLICT");
  assert.equal(s.aggregate(guest, "prod-1").count, 1);
});

test("reputation outbox: pending without port, delivered only via port", async () => {
  const s = svc();
  await mk(s);
  const out = s.listReputationOutbox(moderator);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, "pending");
  const res = await s.deliverReputationEvents(ops);
  assert.deepEqual(res, { portBound: false, delivered: 0, pending: 1 });
  const sent = [];
  const s2 = svc({ reputationPort: {
    async emit(ev) { sent.push(ev.type); } } });
  await mk(s2);
  const res2 = await s2.deliverReputationEvents(ops);
  assert.equal(res2.delivered, 1);
  assert.deepEqual(sent, ["review_published"]);
  assert.equal(s2.listReputationOutbox(moderator)[0].status, "delivered");
});

test("audit sink failure rolls back the whole mutation", async () => {
  const s = svc({ auditSink: () => { throw new Error("down"); } });
  assert.equal(await acode(() => mk(s)), "AUDIT_UNAVAILABLE");
  assert.equal(s.aggregate(guest, "prod-1").count, 0);
  assert.equal(s.listMyReviews(buyer).length, 0);
});

test("routes: spec paths, spoof rejection, bn/en screens, error shape", async () => {
  const s = svc();
  const handle = createReviewRoutes(s);
  const created = await handle({ method: "POST", path: "/api/reviews",
    actor: buyer, body: { productId: "prod-1", purchaseRef: "ref-1",
      rating: 5, body: "দারুণ।", locale: "bn" } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  const list = await handle({ method: "GET",
    path: "/api/products/prod-1/reviews", actor: guest });
  assert.equal(list.body.data.aggregate.average, 5);
  const spoof = await handle({ method: "POST", path: "/api/reviews",
    actor: buyer2, body: { productId: "prod-1", purchaseRef: "ref-2",
      rating: 5, body: "ভালো।", sellerId: "b2", tenantId: "t9" } });
  assert.equal(spoof.status, 422);
  assert.ok(spoof.body.error.message.bn);
  assert.ok(spoof.body.error.message.en);
  const rep = await handle({ method: "POST",
    path: `/api/reviews/${id}/report`, actor: rival,
    body: { reasonCode: "spam" } });
  assert.equal(rep.status, 201);
  const screen = await handle({ method: "GET",
    path: "/api/products/prod-1/reviews/screen", actor: guest,
    query: { locale: "en" } });
  assert.match(screen.body.html, /Average: 5/);
  assert.match(screen.body.html, /Verified buyer/);
  const form = screenForReviewForm("bn");
  assert.match(form, /তারকা বাছুন/);
  assert.match(form, /min-height:44px/);
  const missing = await handle({ method: "GET",
    path: "/api/reviews/nope-1", actor: guest });
  assert.equal(missing.status, 404);
  const wrongMethod = await handle({ method: "PATCH",
    path: "/api/reviews", actor: buyer });
  assert.equal(wrongMethod.status, 405);
});

test("english review and screen render in en", async () => {
  const s = svc();
  await mk(s, buyer, { locale: "en", body: "Clear and practical." });
  const html = screenForProductReviews(
    s.listProductReviews(guest, "prod-1"), "en");
  assert.match(html, /Clear and practical/);
  assert.match(html, /1 review\(s\)/);
});

test("self-audit fixes: rating query string, opaque purchaseRef, replay state", async () => {
  const s = svc();
  const r = await mk(s, buyer, { purchaseRef: "ref-1",
    idempotencyKey: "k-9" });
  assert.equal(s.listProductReviews(guest, "prod-1",
    { rating: "5" }).reviews.length, 1);
  assert.equal(s.listProductReviews(guest, "prod-1",
    { rating: "1" }).reviews.length, 0);
  s.withdrawReview(buyer, r.id);
  const replay = await mk(s, buyer, { idempotencyKey: "k-9" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.status, "withdrawn"); // current state, not stale
  const s2 = new ReviewService({ purchasePort: {
    async verify() { return { status: "completed", purchaseId: "pur-7",
      sellerId: "s1", purchasedVersion: 1 }; } } });
  const ok = await s2.createReview(buyer, { productId: "prod-1",
    purchaseRef: "orders/abc-123", rating: 4, body: "ভালো।" });
  assert.equal(ok.status, "published");
  assert.equal(await acode(() => s2.createReview(buyer,
    { productId: "prod-1", purchaseRef: "https://x.example/1",
      rating: 4, body: "ভালো।" })), "VALIDATION");
});

test("self-audit fixes: response edit while review pending; edits privacy", async () => {
  const s = svc();
  const r = await mk(s);
  s.respond(seller, r.id, { body: "ধন্যবাদ, যোগাযোগ 01712345678।" });
  // Author edits review into moderation; seller can still fix the
  // held response and the mutation is not rolled back.
  s.editReview(buyer, r.id, { body: "মেইল a@b.example এ পাঠান।" });
  assert.equal(s.getReview(buyer, r.id).status, "pending_moderation");
  const fixed = s.editResponse(seller, r.id, { body: "ধন্যবাদ!" });
  assert.equal(fixed.response.status, "published");
  // Author never sees response edit history (held personal info).
  const authorEdits = s.listEdits(buyer, r.id);
  assert.ok(authorEdits.every((x) => x.target === "review"));
  assert.ok(!JSON.stringify(authorEdits).includes("01712345678"));
  const sellerEdits = s.listEdits(seller, r.id);
  assert.ok(sellerEdits.every((x) => x.target === "response"));
  // Refund marking by system role on a removed review still works.
  s.moderate(moderator, r.id, { decision: "remove",
    reasonCode: "personal_info", reason: "ব্যক্তিগত তথ্য।" });
  const system = { tenantId: "t1", userId: "sys1", role: "system" };
  const marked = s.markPurchaseRefunded(system, { purchaseId: "pur-1" });
  assert.equal(marked.purchaseRefunded, true);
  assert.equal(marked.status, "removed");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CreatorService, CONTENT_KINDS, feeSplit, validateCategory, validateKind,
} from "../index.js";

let seq = 0;
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new CreatorService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    ...opts,
  });
  return { svc, advanceDays: (d) => { clock += d * 86_400_000; }, advanceHours: (h) => { clock += h * 3_600_000; } };
}
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected, `expected ${expected}`);

function activeCreator(svc, over = {}) {
  const p = svc.createProfile({
    ownerId: "creator1", handle: "rahim-teaches", displayName: "Rahim Teaches",
    bio: "Bangla programming lessons for beginners, step by step.",
    categories: ["programming", "education"], languages: ["bn", "en"], ...over,
  });
  return svc.activateProfile({ profileId: p.id, actorId: p.ownerId });
}
function draftContent(svc, profile, over = {}) {
  return svc.createContent({
    profileId: profile.id, actorId: profile.ownerId, kind: "video",
    title: "JavaScript basics in Bangla", summary: "Variables and functions, gently.",
    bodyRef: "https://cdn.example.com/v1.mp4", category: "programming",
    languages: ["bn"], tags: ["javascript"], access: "paid",
    priceMinor: 50_000, currency: "BDT", ...over,
  });
}
function publishedContent(svc, profile, over = {}) {
  const c = draftContent(svc, profile, over);
  const submitted = svc.publishContent({ contentId: c.id, actorId: profile.ownerId });
  assert.equal(submitted.status, "pending_review");
  return svc.reviewContent({ contentId: c.id, actorId: "ops1", isOps: true, decision: "approve" });
}
function eligibleWithMethod(svc, profile) {
  svc.setPayoutEligibility({
    profileId: profile.id, actorId: "ops1", isOps: true,
    status: "verified", verificationRef: "kyc-check-1",
  });
  const m = svc.addPayoutMethod({
    profileId: profile.id, actorId: profile.ownerId, kind: "mobile-banking",
    destinationRef: "tok_wallet_1", label: "Main wallet", last4: "1234",
  });
  return svc.verifyPayoutMethod({ methodId: m.id, actorId: "ops1", isOps: true, verificationRef: "method-check-1" });
}
function earn(svc, profile, grossMinor, ref, over = {}) {
  return svc.recordEarning({
    profileId: profile.id, actorId: "system", isSystem: true,
    sourceKind: "content-sale", sourceRef: ref, grossMinor, currency: "BDT", ...over,
  });
}

// ---- catalog / digital-only / misleading claims ----
test("kinds and categories are digital-only allowlists", () => {
  assert.ok(CONTENT_KINDS.includes("video"));
  assert.equal(validateKind("Article"), "article");
  assert.equal(validateCategory("education"), "education");
  for (const k of ["physical-product", "in-person-event", "real-estate", ""]) {
    code(() => validateKind(k), "INVALID_KIND");
  }
  code(() => validateCategory("real-estate"), "INVALID_CATEGORY");
});

test("physical fields and income guarantees are rejected at write time", () => {
  const { svc } = makeService();
  const p = activeCreator(svc);
  code(() => draftContent(svc, p, { shippingAddress: "Dhaka" }), "DIGITAL_ONLY");
  code(() => draftContent(svc, p, { deliveryMode: "courier" }), "DIGITAL_ONLY");
  code(() => draftContent(svc, p, { title: "Guaranteed income from videos" }), "MISLEADING_CLAIM");
  code(() => svc.createProfile({
    ownerId: "c2", handle: "c2-handle", displayName: "C2", bio: "নিশ্চিত আয় পাবেন এখানে",
  }), "MISLEADING_CLAIM");
});

// ---- profiles ----
test("profile lifecycle: draft hidden, handle unique/permanent, one per owner", () => {
  const { svc } = makeService();
  const p = svc.createProfile({
    ownerId: "creator1", handle: "Rahim-Teaches", displayName: "Rahim",
    bio: "Lessons.", categories: ["education"], languages: ["bn"],
  });
  assert.equal(p.handle, "rahim-teaches");
  code(() => svc.getProfile(p.id, { viewerId: "stranger" }), "NOT_FOUND");
  code(() => svc.createProfile({ ownerId: "creator1", handle: "other", displayName: "Other" }), "PROFILE_EXISTS");
  code(() => svc.createProfile({ ownerId: "c2", handle: "rahim-teaches", displayName: "Copy" }), "HANDLE_TAKEN");
  code(() => svc.createProfile({ ownerId: "c2", handle: "admin", displayName: "Admin" }), "VALIDATION");
  code(() => svc.updateProfile({ profileId: p.id, actorId: "creator1", handle: "new" }), "VALIDATION");
  code(() => svc.updateProfile({ profileId: p.id, actorId: "stranger", bio: "x".repeat(10) }), "FORBIDDEN");
  const active = svc.activateProfile({ profileId: p.id, actorId: "creator1" });
  assert.equal(active.status, "active");
  const pub = svc.getProfile("rahim-teaches");
  assert.equal(pub.followerCount, 0);
  assert.equal(pub.ownerId, undefined);
  assert.equal(pub.payoutEligibility, undefined);
  assert.equal(svc.listCreators({ category: "education" }).total, 1);
  assert.equal(svc.listCreators({ category: "music" }).total, 0);
});

test("suspend/reinstate/close: ops-only, reason required, content archived, earnings kept", () => {
  const { svc } = makeService({ holdDays: 0 });
  const p = activeCreator(svc);
  const c = publishedContent(svc, p);
  earn(svc, p, 100_000, "sale-1");
  code(() => svc.suspendProfile({ profileId: p.id, actorId: "creator1", isOps: true, reason: "self" }), "FORBIDDEN");
  code(() => svc.suspendProfile({ profileId: p.id, actorId: "ops1", isOps: true }), "VALIDATION");
  svc.suspendProfile({ profileId: p.id, actorId: "ops1", isOps: true, reason: "policy review" });
  assert.equal(svc.listContents({}).total, 0); // suspended creator's content leaves discovery
  code(() => draftContent(svc, p), "INVALID_STATE");
  svc.reinstateProfile({ profileId: p.id, actorId: "ops1", isOps: true });
  const closed = svc.closeProfile({ profileId: p.id, actorId: "creator1", reason: "taking a break" });
  assert.equal(closed.archivedContents, 1);
  assert.equal(svc.getContent(c.id, { viewerId: "creator1" }).status, "archived");
  // Closing never confiscates recorded earnings.
  assert.equal(svc.balanceFor(p.id).byCurrency.BDT.availableMinor, 90_000);
});

// ---- publishing ----
test("publishing walks draft -> pending_review -> published; pending is not live", () => {
  const { svc } = makeService();
  const p = activeCreator(svc);
  const c = draftContent(svc, p);
  code(() => svc.getContent(c.id, { viewerId: "stranger" }), "NOT_FOUND");
  const submitted = svc.publishContent({ contentId: c.id, actorId: "creator1" });
  assert.equal(submitted.status, "pending_review");
  assert.equal(svc.listContents({}).total, 0);
  code(() => svc.reviewContent({ contentId: c.id, actorId: "creator1", isOps: true, decision: "approve" }), "FORBIDDEN");
  const live = svc.reviewContent({ contentId: c.id, actorId: "ops1", isOps: true, decision: "approve" });
  assert.equal(live.status, "published");
  assert.ok(live.publishedAt);
  assert.equal(svc.listContents({ kind: "video" }).total, 1);
});

test("rejection needs a reason and an edit before resubmission", () => {
  const { svc } = makeService();
  const p = activeCreator(svc);
  const c = draftContent(svc, p);
  svc.publishContent({ contentId: c.id, actorId: "creator1" });
  code(() => svc.reviewContent({ contentId: c.id, actorId: "ops1", isOps: true, decision: "reject" }), "VALIDATION");
  const rejected = svc.reviewContent({
    contentId: c.id, actorId: "ops1", isOps: true, decision: "reject", reason: "unclear audio",
  });
  assert.equal(rejected.status, "rejected");
  code(() => svc.publishContent({ contentId: c.id, actorId: "creator1" }), "INVALID_STATE");
  svc.updateContent({ contentId: c.id, actorId: "creator1", summary: "Re-recorded with clear audio." });
  assert.equal(svc.publishContent({ contentId: c.id, actorId: "creator1" }).status, "pending_review");
});

test("paid/members bodies stay locked without a parent-verified reference", () => {
  const { svc } = makeService();
  const p = activeCreator(svc);
  const paid = publishedContent(svc, p);
  const locked = svc.getContent(paid.id, { viewerId: "buyer1", paid: true }); // client flag ignored
  assert.equal(locked.locked, true);
  assert.equal(locked.bodyRef, undefined);
  assert.equal(locked.priceMinor, 50_000);
  const unlocked = svc.getContent(paid.id, { viewerId: "buyer1", entitlementRef: "order-99" });
  assert.equal(unlocked.locked, false);
  assert.ok(unlocked.bodyRef);
  const free = publishedContent(svc, p, { access: "free", priceMinor: undefined, currency: undefined, title: "Free intro lesson" });
  assert.equal(svc.getContent(free.id).locked, false);
});

test("members content needs the creator's own active tier", () => {
  const { svc } = makeService();
  const p = activeCreator(svc);
  const tier = svc.createTier({
    profileId: p.id, actorId: "creator1", name: "Supporter", priceMinor: 20_000,
    currency: "BDT", interval: "monthly", benefits: ["Members lessons"],
  });
  const c = draftContent(svc, p, { access: "members", tierId: tier.id, priceMinor: undefined, currency: undefined });
  code(() => svc.publishContent({ contentId: c.id, actorId: "creator1" }), "INVALID_STATE"); // tier still draft
  svc.activateTier({ tierId: tier.id, actorId: "creator1" });
  svc.publishContent({ contentId: c.id, actorId: "creator1" });
  const live = svc.reviewContent({ contentId: c.id, actorId: "ops1", isOps: true, decision: "approve" });
  assert.equal(svc.getContent(live.id, { viewerId: "fan1" }).locked, true);
  assert.equal(svc.getContent(live.id, { viewerId: "fan1", membershipRef: "sub-1" }).locked, false);
  // Active tier price cannot change under members; pause first.
  code(() => svc.updateTier({ tierId: tier.id, actorId: "creator1", priceMinor: 30_000 }), "INVALID_STATE");
  svc.pauseTier({ tierId: tier.id, actorId: "creator1" });
  assert.equal(svc.updateTier({ tierId: tier.id, actorId: "creator1", priceMinor: 30_000 }).priceMinor, 30_000);
  assert.equal(svc.listTiers(p.id).length, 0); // paused tier not public
});

test("scheduled content publishes only via the explicit due transition", () => {
  const { svc, advanceDays } = makeService({ requireReview: false });
  const p = activeCreator(svc);
  const c = draftContent(svc, p, { publishAt: "2026-01-05T10:00:00.000Z" });
  assert.equal(svc.publishContent({ contentId: c.id, actorId: "creator1" }).status, "scheduled");
  assert.deepEqual(svc.publishDueContents({ actorId: "system", isSystem: true }),
    { published: 0, skippedProfileNotActive: 0 });
  advanceDays(5);
  assert.deepEqual(svc.publishDueContents({ actorId: "system", isSystem: true }),
    { published: 1, skippedProfileNotActive: 0 });
  assert.equal(svc.listContents({}).total, 1);
});

test("takedown + appeal: restored to unpublished, never straight back live", () => {
  const { svc } = makeService();
  const p = activeCreator(svc);
  const c = publishedContent(svc, p);
  code(() => svc.takedownContent({ contentId: c.id, actorId: "ops1", isOps: true }), "VALIDATION");
  svc.takedownContent({ contentId: c.id, actorId: "ops1", isOps: true, reason: "copyright claim" });
  assert.equal(svc.listContents({}).total, 0);
  code(() => svc.archiveContent({ contentId: c.id, actorId: "creator1" }), "INVALID_STATE");
  svc.appealTakedown({ contentId: c.id, actorId: "creator1", note: "This is my own recording, licence attached." });
  const restored = svc.resolveTakedownAppeal({ contentId: c.id, actorId: "ops2", isOps: true, decision: "restore" });
  assert.equal(restored.status, "unpublished");
  assert.equal(svc.publishContent({ contentId: c.id, actorId: "creator1" }).status, "published");
});

// ---- follows ----
test("follower counts are derived; identities are not exposed to the creator", () => {
  const { svc } = makeService();
  const p = activeCreator(svc);
  code(() => svc.follow({ profileId: p.id, followerId: "creator1" }), "VALIDATION");
  assert.equal(svc.follow({ profileId: p.id, followerId: "fan1" }).followerCount, 1);
  assert.equal(svc.follow({ profileId: p.id, followerId: "fan1" }).followerCount, 1); // idempotent
  svc.follow({ profileId: p.id, followerId: "fan2" });
  assert.equal(svc.followerCount(p.id), 2);
  assert.equal(svc.isFollowing({ profileId: p.id, followerId: "fan1" }), true);
  assert.equal(svc.listFollowing({ followerId: "fan1" })[0].handle, "rahim-teaches");
  assert.equal(svc.unfollow({ profileId: p.id, followerId: "fan1" }).followerCount, 1);
  assert.equal(svc.listFollowers, undefined);
});

// ---- earnings ----
test("fee split is exact integer minor units", () => {
  assert.deepEqual(feeSplit(100_001, 1000), { grossMinor: 100_001, feeMinor: 10_000, netMinor: 90_001 });
  assert.deepEqual(feeSplit(1, 5000), { grossMinor: 1, feeMinor: 0, netMinor: 1 });
  code(() => feeSplit(100, 5001), "VALIDATION");
});

test("earnings: system-only, idempotent by sourceRef, hold then release", () => {
  const { svc, advanceDays } = makeService(); // holdDays 14, fee 10%
  const p = activeCreator(svc);
  code(() => svc.recordEarning({
    profileId: p.id, actorId: "creator1", isSystem: true, sourceKind: "tip",
    sourceRef: "tip-1", grossMinor: 10_000, currency: "BDT",
  }), "FORBIDDEN"); // never self-credit
  code(() => svc.recordEarning({
    profileId: p.id, actorId: "buyer1", sourceKind: "tip",
    sourceRef: "tip-1", grossMinor: 10_000, currency: "BDT",
  }), "FORBIDDEN");
  const e = earn(svc, p, 100_000, "sale-1");
  assert.equal(e.status, "pending_hold");
  assert.equal(e.feeMinor, 10_000);
  assert.equal(e.netMinor, 90_000);
  const replay = earn(svc, p, 100_000, "sale-1");
  assert.equal(replay.replayed, true);
  assert.equal(replay.id, e.id);
  code(() => earn(svc, p, 50_000, "sale-1"), "CONFLICT");
  let bal = svc.balanceFor(p.id).byCurrency.BDT;
  assert.equal(bal.pendingMinor, 90_000);
  assert.equal(bal.availableMinor, 0);
  assert.deepEqual(svc.releaseDueEarnings({ actorId: "system", isSystem: true }),
    { released: 0, netMinorByCurrency: {} });
  advanceDays(14);
  assert.deepEqual(svc.releaseDueEarnings({ actorId: "system", isSystem: true }),
    { released: 1, netMinorByCurrency: { BDT: 90_000 } });
  bal = svc.balanceFor(p.id).byCurrency.BDT;
  assert.equal(bal.availableMinor, 90_000);
  assert.equal(bal.pendingMinor, 0);
});

// ---- payouts: honest states ----
test("payout gates: eligibility, verified method, minimum, available balance", () => {
  const { svc } = makeService({ holdDays: 0 });
  const p = activeCreator(svc);
  earn(svc, p, 100_000, "sale-1"); // net 90_000 available
  const req = (over = {}) => svc.requestPayout({
    profileId: p.id, actorId: "creator1", methodId: "nope",
    amountMinor: 10_000, currency: "BDT", idempotencyKey: "payout-key-1", ...over,
  });
  code(() => req(), "PAYOUT_NOT_ELIGIBLE");
  svc.setPayoutEligibility({ profileId: p.id, actorId: "ops1", isOps: true, status: "verified", verificationRef: "kyc-1" });
  const m = svc.addPayoutMethod({
    profileId: p.id, actorId: "creator1", kind: "bank", destinationRef: "tok_bank_1", last4: "9876",
  });
  code(() => req({ methodId: m.id }), "METHOD_NOT_VERIFIED");
  code(() => svc.addPayoutMethod({
    profileId: p.id, actorId: "creator1", kind: "bank",
    destinationRef: "tok2", accountNumber: "123456789",
  }), "RAW_SECRET_REJECTED");
  svc.verifyPayoutMethod({ methodId: m.id, actorId: "ops1", isOps: true, verificationRef: "mv-1" });
  code(() => req({ methodId: m.id, amountMinor: 999 }), "BELOW_MINIMUM");
  code(() => req({ methodId: m.id, amountMinor: 90_001 }), "INSUFFICIENT_AVAILABLE");
  code(() => req({ methodId: m.id, currency: "USD" }), "INSUFFICIENT_AVAILABLE");
  const payout = req({ methodId: m.id });
  assert.equal(payout.status, "requested");
  const bal = svc.balanceFor(p.id).byCurrency.BDT;
  assert.equal(bal.reservedMinor, 10_000);
  assert.equal(bal.availableMinor, 80_000);
  // Idempotent replay reserves nothing twice.
  const replay = req({ methodId: m.id });
  assert.equal(replay.replayed, true);
  assert.equal(svc.balanceFor(p.id).byCurrency.BDT.availableMinor, 80_000);
  code(() => req({ methodId: m.id, amountMinor: 20_000 }), "CONFLICT");
  // Creator-facing method list hides the destination token.
  assert.equal(svc.listPayoutMethods({ profileId: p.id, actorId: "creator1" })[0].destinationRef, undefined);
});

test("paid is reachable only via processing + provider confirmation, exact amount", () => {
  const { svc } = makeService({ holdDays: 0 });
  const p = activeCreator(svc);
  const m = eligibleWithMethod(svc, p);
  earn(svc, p, 100_000, "sale-1");
  const payout = svc.requestPayout({
    profileId: p.id, actorId: "creator1", methodId: m.id,
    amountMinor: 90_000, currency: "BDT", idempotencyKey: "payout-key-1",
  });
  const confirm = (over = {}) => svc.confirmPayoutPaid({
    payoutId: payout.id, actorId: "system", isSystem: true,
    confirmationRef: "prov-conf-1", amountMinor: 90_000, currency: "BDT", ...over,
  });
  code(() => confirm(), "INVALID_STATE"); // requested is not paid
  code(() => svc.approvePayout({ payoutId: payout.id, actorId: "creator1", isOps: true }), "FORBIDDEN");
  svc.approvePayout({ payoutId: payout.id, actorId: "ops1", isOps: true });
  code(() => confirm(), "INVALID_STATE"); // approved is not paid either
  code(() => svc.startPayoutProcessing({ payoutId: payout.id, actorId: "ops1", isOps: true }), "VALIDATION");
  const processing = svc.startPayoutProcessing({
    payoutId: payout.id, actorId: "ops1", isOps: true, providerRef: "prov-1",
  });
  assert.equal(processing.status, "processing");
  assert.equal(processing.paidAt, null);
  code(() => svc.cancelPayout({ payoutId: payout.id, actorId: "creator1" }), "INVALID_STATE");
  code(() => confirm({ amountMinor: 89_999 }), "AMOUNT_MISMATCH");
  code(() => confirm({ currency: "USD" }), "AMOUNT_MISMATCH");
  assert.equal(svc.getPayout({ payoutId: payout.id, actorId: "creator1" }).status, "processing");
  const paid = confirm();
  assert.equal(paid.status, "paid");
  assert.ok(paid.paidAt);
  assert.equal(confirm().replayed, true);
  code(() => confirm({ confirmationRef: "other-conf" }), "CONFLICT");
  const bal = svc.balanceFor(p.id).byCurrency.BDT;
  assert.equal(bal.paidOutMinor, 90_000);
  assert.equal(bal.availableMinor, 0);
  assert.equal(bal.reservedMinor, 0);
  assert.equal(svc.listEarnings({ profileId: p.id, actorId: "creator1" })[0].status, "paid_out");
});

test("failed/rejected/cancelled payouts release the reservation in full", () => {
  const { svc } = makeService({ holdDays: 0 });
  const p = activeCreator(svc);
  const m = eligibleWithMethod(svc, p);
  earn(svc, p, 100_000, "sale-1");
  const mk = (key) => svc.requestPayout({
    profileId: p.id, actorId: "creator1", methodId: m.id,
    amountMinor: 30_000, currency: "BDT", idempotencyKey: key,
  });
  const a = mk("payout-key-a");
  svc.cancelPayout({ payoutId: a.id, actorId: "creator1" });
  assert.equal(svc.balanceFor(p.id).byCurrency.BDT.availableMinor, 90_000);
  const b = mk("payout-key-b");
  svc.rejectPayout({ payoutId: b.id, actorId: "ops1", isOps: true, reason: "name mismatch" });
  assert.equal(svc.balanceFor(p.id).byCurrency.BDT.availableMinor, 90_000);
  const c = mk("payout-key-c");
  svc.approvePayout({ payoutId: c.id, actorId: "ops1", isOps: true });
  svc.startPayoutProcessing({ payoutId: c.id, actorId: "ops1", isOps: true, providerRef: "prov-c" });
  const failed = svc.failPayout({
    payoutId: c.id, actorId: "system", isSystem: true,
    reason: "wallet closed", providerFailureRef: "prov-fail-c",
  });
  assert.equal(failed.status, "failed");
  assert.equal(svc.balanceFor(p.id).byCurrency.BDT.availableMinor, 90_000);
  assert.equal(svc.summaryForCreator({ profileId: p.id, actorId: "creator1" }).payoutsByStatus.failed, 1);
});

test("stuck processing payouts are reported, never auto-paid or auto-failed", () => {
  const { svc, advanceHours } = makeService({ holdDays: 0, stuckPayoutHours: 72 });
  const p = activeCreator(svc);
  const m = eligibleWithMethod(svc, p);
  earn(svc, p, 100_000, "sale-1");
  const payout = svc.requestPayout({
    profileId: p.id, actorId: "creator1", methodId: m.id,
    amountMinor: 10_000, currency: "BDT", idempotencyKey: "payout-key-1",
  });
  svc.approvePayout({ payoutId: payout.id, actorId: "ops1", isOps: true });
  svc.startPayoutProcessing({ payoutId: payout.id, actorId: "ops1", isOps: true, providerRef: "prov-1" });
  assert.equal(svc.listStuckPayouts({ actorId: "ops1", isOps: true }).length, 0);
  advanceHours(80);
  const stuck = svc.listStuckPayouts({ actorId: "ops1", isOps: true });
  assert.equal(stuck.length, 1);
  assert.equal(stuck[0].status, "processing");
  assert.ok(stuck[0].processingHours >= 80);
});

test("reversal after payout creates an open debit against future earnings", () => {
  const { svc } = makeService({ holdDays: 0 });
  const p = activeCreator(svc);
  const m = eligibleWithMethod(svc, p);
  const e = earn(svc, p, 100_000, "sale-1"); // net 90_000
  const payout = svc.requestPayout({
    profileId: p.id, actorId: "creator1", methodId: m.id,
    amountMinor: 90_000, currency: "BDT", idempotencyKey: "payout-key-1",
  });
  // Reserved earnings cannot be reversed mid-payout.
  code(() => svc.reverseEarning({
    earningId: e.id, actorId: "system", isSystem: true,
    reason: "chargeback", reversalRef: "cb-1",
  }), "EARNING_RESERVED");
  svc.approvePayout({ payoutId: payout.id, actorId: "ops1", isOps: true });
  svc.startPayoutProcessing({ payoutId: payout.id, actorId: "ops1", isOps: true, providerRef: "prov-1" });
  svc.confirmPayoutPaid({
    payoutId: payout.id, actorId: "system", isSystem: true,
    confirmationRef: "conf-1", amountMinor: 90_000, currency: "BDT",
  });
  const reversed = svc.reverseEarning({
    earningId: e.id, actorId: "system", isSystem: true,
    reason: "chargeback", reversalRef: "cb-1",
  });
  assert.equal(reversed.status, "reversed");
  assert.equal(reversed.reversals[0].debitMinor, 90_000);
  assert.equal(svc.reverseEarning({
    earningId: e.id, actorId: "system", isSystem: true, reason: "chargeback", reversalRef: "cb-1",
  }).replayed, true);
  let bal = svc.balanceFor(p.id).byCurrency.BDT;
  assert.equal(bal.debitMinor, 90_000);
  assert.equal(bal.shortfallMinor, 90_000);
  assert.equal(bal.availableMinor, 0);
  // New earnings first cover the debit; only the excess is withdrawable.
  earn(svc, p, 200_000, "sale-2"); // net 180_000
  bal = svc.balanceFor(p.id).byCurrency.BDT;
  assert.equal(bal.availableMinor, 90_000);
  const p2 = svc.requestPayout({
    profileId: p.id, actorId: "creator1", methodId: m.id,
    amountMinor: 90_000, currency: "BDT", idempotencyKey: "payout-key-2",
  });
  svc.approvePayout({ payoutId: p2.id, actorId: "ops1", isOps: true });
  svc.startPayoutProcessing({ payoutId: p2.id, actorId: "ops1", isOps: true, providerRef: "prov-2" });
  svc.confirmPayoutPaid({
    payoutId: p2.id, actorId: "system", isSystem: true,
    confirmationRef: "conf-2", amountMinor: 90_000, currency: "BDT",
  });
  bal = svc.balanceFor(p.id).byCurrency.BDT;
  assert.equal(bal.debitMinor, 0);
  assert.equal(bal.availableMinor, 0);
  assert.equal(bal.paidOutMinor, 180_000);
});

test("partial reversal of unpaid earnings reduces available exactly", () => {
  const { svc } = makeService({ holdDays: 0 });
  const p = activeCreator(svc);
  const e = earn(svc, p, 100_000, "sale-1"); // net 90_000
  svc.reverseEarning({
    earningId: e.id, actorId: "system", isSystem: true,
    amountMinor: 30_000, reason: "partial refund", reversalRef: "rf-1",
  });
  const bal = svc.balanceFor(p.id).byCurrency.BDT;
  assert.equal(bal.availableMinor, 60_000);
  assert.equal(bal.reversedMinor, 30_000);
  assert.equal(bal.debitMinor, 0);
});

test("balances never sum across currencies; summary is recorded rows only", () => {
  const { svc } = makeService({ holdDays: 0 });
  const p = activeCreator(svc);
  earn(svc, p, 100_000, "sale-bdt");
  earn(svc, p, 10_000, "sale-usd", { currency: "USD" });
  const summary = svc.summaryForCreator({ profileId: p.id, actorId: "creator1" });
  assert.equal(summary.source, "recorded_rows_only");
  assert.equal(summary.balance.BDT.availableMinor, 90_000);
  assert.equal(summary.balance.USD.availableMinor, 9_000);
  assert.equal(summary.balance.total, undefined);
  code(() => svc.summaryForCreator({ profileId: p.id, actorId: "stranger" }), "FORBIDDEN");
});

// ---- kill-switch ----
test("kill-switch: sub-flags stop new work, safety exits and in-flight money still resolve", () => {
  const { svc } = makeService({ holdDays: 0 });
  const p = activeCreator(svc);
  const m = eligibleWithMethod(svc, p);
  const c = publishedContent(svc, p);
  earn(svc, p, 100_000, "sale-1");
  const payout = svc.requestPayout({
    profileId: p.id, actorId: "creator1", methodId: m.id,
    amountMinor: 10_000, currency: "BDT", idempotencyKey: "payout-key-1",
  });
  svc.approvePayout({ payoutId: payout.id, actorId: "ops1", isOps: true });
  svc.startPayoutProcessing({ payoutId: payout.id, actorId: "ops1", isOps: true, providerRef: "prov-1" });

  code(() => svc.setKillSwitch("payouts", false, { by: "ops1" }), "FORBIDDEN");
  code(() => svc.setKillSwitch("payouts", false, { by: "ops1", isOps: true }), "REASON_REQUIRED");
  svc.setKillSwitch("payouts", false, { by: "ops1", isOps: true, reason: "provider outage" });
  svc.setKillSwitch("publishing", false, { by: "ops1", isOps: true, reason: "review backlog" });
  svc.setKillSwitch("earnings", false, { by: "ops1", isOps: true, reason: "webhook incident" });

  code(() => svc.requestPayout({
    profileId: p.id, actorId: "creator1", methodId: m.id,
    amountMinor: 10_000, currency: "BDT", idempotencyKey: "payout-key-2",
  }), "MODULE_DISABLED");
  code(() => draftContent(svc, p), "MODULE_DISABLED");
  code(() => earn(svc, p, 10_000, "sale-2"), "MODULE_DISABLED");

  // Reads and safety exits stay honest and available.
  assert.equal(svc.listContents({}).total, 1);
  assert.equal(svc.balanceFor(p.id).byCurrency.BDT.reservedMinor, 10_000);
  svc.unpublishContent({ contentId: c.id, actorId: "creator1" });
  // In-flight payout still resolves to a real outcome.
  const paid = svc.confirmPayoutPaid({
    payoutId: payout.id, actorId: "system", isSystem: true,
    confirmationRef: "conf-1", amountMinor: 10_000, currency: "BDT",
  });
  assert.equal(paid.status, "paid");

  svc.setKillSwitch("module", false, { by: "ops1", isOps: true, reason: "full stop" });
  code(() => svc.unfollow({ profileId: p.id, followerId: "fan1" }), "MODULE_DISABLED");
  assert.equal(svc.getProfile(p.id).status, "active"); // reads still work
  const audit = svc.listAudit({ actorId: "ops1", isOps: true });
  assert.ok(audit.items.some((a) => a.action === "kill_switch.set"));
  assert.ok(svc.listAudit({ actorId: "creator1", profileId: p.id }).total > 0);
});

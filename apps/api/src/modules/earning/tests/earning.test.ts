import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DomainError } from "../errors.ts";
import { reversalSplit, splitAmount } from "../money.ts";
import { EarningService } from "../service.ts";

const DAY = 24 * 60 * 60 * 1000;

function harness(config = {}) {
  let now = 1_700_000_000_000;
  let seq = 0;
  const svc = new EarningService({
    now: () => now,
    newId: () => `id-${++seq}`,
    config: { platformFeeBps: 1000, holdMs: 7 * DAY, minPayoutMinor: 1000, orderTtlMs: 30 * 60 * 1000, ...config },
  });
  return { svc, advance: (ms: number) => { now += ms; }, now: () => now };
}

function publishedListing(svc: EarningService, over: Record<string, unknown> = {}) {
  const listing = svc.createListing("seller-1", {
    title: "Spoken English Course",
    description: "A complete spoken English course for beginners.",
    category: "course",
    priceMinor: 100_000, // 1000.00 BDT
    currency: "BDT",
    affiliateBps: 1000,
    ...over,
  } as never);
  svc.submitForReview("seller-1", listing.id);
  svc.reviewListing("admin-1", listing.id, "approve");
  return listing;
}

function paidOrder(svc: EarningService, listingId: string, over: Record<string, unknown> = {}) {
  const order = svc.createOrder("buyer-1", { listingId, idempotencyKey: `k-${Math.random()}`, ...over } as never);
  if (order.status === "pending_payment") {
    svc.confirmPayment(order.id, { providerRef: `pay-${order.id}`, amountMinor: order.totalMinor, currency: order.currency });
  }
  return svc.getOrderForActor("buyer-1", order.id);
}

function expectCode(fn: () => unknown, code: string) {
  assert.throws(fn, (err: unknown) => err instanceof DomainError && err.code === code);
}

describe("money split", () => {
  it("splits exactly, remainder to seller", () => {
    const s = splitAmount(999, 1000, 1000);
    assert.equal(s.platformFeeMinor, 99);
    assert.equal(s.affiliateMinor, 99);
    assert.equal(s.sellerMinor, 801);
    assert.equal(s.platformFeeMinor + s.affiliateMinor + s.sellerMinor, 999);
  });
  it("rejects fees over 100%", () => {
    expectCode(() => splitAmount(100, 6000, 5000), "VALIDATION");
  });
  it("reversal of full refund returns the original split", () => {
    const s = splitAmount(123_457, 1000, 1500);
    assert.deepEqual(reversalSplit(s, s.grossMinor), s);
  });
});

describe("listings", () => {
  it("walks draft -> review -> published; seller cannot self-approve", () => {
    const { svc } = harness();
    const l = svc.createListing("seller-1", {
      title: "Design Templates Pack", description: "Fifty editable design templates inside.",
      category: "template", priceMinor: 50_000, currency: "BDT",
    });
    assert.equal(l.status, "draft");
    assert.equal(l.slug, "design-templates-pack");
    svc.submitForReview("seller-1", l.id);
    expectCode(() => svc.reviewListing("seller-1", l.id, "approve"), "FORBIDDEN");
    svc.reviewListing("admin-1", l.id, "reject", "Add a preview image description");
    assert.equal(svc.getListingBySlug(l.slug).status, "rejected");
    svc.submitForReview("seller-1", l.id);
    svc.reviewListing("admin-1", l.id, "approve");
    assert.equal(svc.listPublishedListings().total, 1);
  });

  it("rejects physical categories and float prices", () => {
    const { svc } = harness();
    expectCode(() => svc.createListing("s", {
      title: "Shoes", description: "Physical shoes shipped to your home address.",
      category: "shoes", priceMinor: 100, currency: "BDT",
    } as never), "VALIDATION");
    expectCode(() => svc.createListing("s", {
      title: "Ebook", description: "A digital ebook about habits and focus.",
      category: "ebook", priceMinor: 10.5, currency: "BDT",
    }), "VALIDATION");
  });

  it("slug collisions get suffixes; catalog search + pagination work", () => {
    const { svc } = harness();
    publishedListing(svc);
    const second = publishedListing(svc);
    assert.equal(second.slug, "spoken-english-course-2");
    assert.equal(svc.listPublishedListings({ search: "english" }).total, 2);
    assert.equal(svc.listPublishedListings({ pageSize: 1 }).items.length, 1);
    assert.equal(svc.listPublishedListings({ category: "ebook" }).total, 0);
  });
});

describe("orders and payment honesty", () => {
  it("paid only on exact provider confirmation; entitlement granted", () => {
    const { svc } = harness();
    const listing = publishedListing(svc);
    const order = svc.createOrder("buyer-1", { listingId: listing.id, idempotencyKey: "order-1" });
    assert.equal(order.status, "pending_payment");
    assert.equal(svc.hasEntitlement("buyer-1", listing.id), false);
    expectCode(
      () => svc.confirmPayment(order.id, { providerRef: "p1", amountMinor: order.totalMinor - 1, currency: "BDT" }),
      "AMOUNT_MISMATCH",
    );
    expectCode(
      () => svc.confirmPayment(order.id, { providerRef: "p1", amountMinor: order.totalMinor, currency: "USD" }),
      "AMOUNT_MISMATCH",
    );
    const paid = svc.confirmPayment(order.id, { providerRef: "p1", amountMinor: order.totalMinor, currency: "BDT" });
    assert.equal(paid.status, "paid");
    assert.equal(svc.hasEntitlement("buyer-1", listing.id), true);
    // replay same provider ref = no-op; different ref = conflict
    assert.equal(svc.confirmPayment(order.id, { providerRef: "p1", amountMinor: 1, currency: "BDT" }).status, "paid");
    expectCode(
      () => svc.confirmPayment(order.id, { providerRef: "p2", amountMinor: order.totalMinor, currency: "BDT" }),
      "CONFLICT",
    );
  });

  it("idempotent checkout replay returns the same order", () => {
    const { svc } = harness();
    const listing = publishedListing(svc);
    const a = svc.createOrder("buyer-1", { listingId: listing.id, idempotencyKey: "same" });
    const b = svc.createOrder("buyer-1", { listingId: listing.id, idempotencyKey: "same" });
    assert.equal(a.id, b.id);
    assert.equal(svc.listOrders("buyer-1", "buyer").total, 1);
  });

  it("bans self-purchase; unpaid orders expire and release coupon slots", () => {
    const { svc, advance, now } = harness();
    const listing = publishedListing(svc);
    expectCode(() => svc.createOrder("seller-1", { listingId: listing.id, idempotencyKey: "x" }), "SELF_PURCHASE");
    svc.createCoupon("seller-1", {
      code: "ONE", kind: "percent", value: 1000, currency: "BDT",
      maxRedemptions: 1, endsAt: now() + DAY,
    });
    const first = svc.createOrder("buyer-1", { listingId: listing.id, couponCode: "ONE", idempotencyKey: "a" });
    assert.equal(first.discountMinor, 10_000);
    expectCode(
      () => svc.createOrder("buyer-2", { listingId: listing.id, couponCode: "ONE", idempotencyKey: "b" }),
      "COUPON_EXHAUSTED",
    );
    advance(31 * 60 * 1000);
    assert.equal(svc.expireStaleOrders(), 1);
    const second = svc.createOrder("buyer-2", { listingId: listing.id, couponCode: "ONE", idempotencyKey: "b" });
    assert.equal(second.discountMinor, 10_000);
    expectCode(
      () => svc.confirmPayment(first.id, { providerRef: "late", amountMinor: first.totalMinor, currency: "BDT" }),
      "ORDER_EXPIRED",
    );
  });

  it("free listing grants entitlement with no ledger money", () => {
    const { svc } = harness();
    const listing = publishedListing(svc, { priceMinor: 0 });
    const order = svc.createOrder("buyer-1", { listingId: listing.id, idempotencyKey: "free" });
    assert.equal(order.status, "paid");
    assert.equal(svc.hasEntitlement("buyer-1", listing.id), true);
    assert.equal(svc.balanceOf("seller-1", "BDT").availableMinor, 0);
    assert.equal(svc.listLedger("seller-1").total, 0);
  });

  it("archiving a listing keeps buyer access", () => {
    const { svc } = harness();
    const listing = publishedListing(svc);
    paidOrder(svc, listing.id);
    svc.archiveListing("seller-1", listing.id);
    assert.equal(svc.hasEntitlement("buyer-1", listing.id), true);
    expectCode(() => svc.createOrder("buyer-2", { listingId: listing.id, idempotencyKey: "z" }), "INVALID_STATE");
  });

  it("order reads do not leak existence to strangers", () => {
    const { svc } = harness();
    const listing = publishedListing(svc);
    const order = paidOrder(svc, listing.id);
    expectCode(() => svc.getOrderForActor("stranger", order.id), "NOT_FOUND");
  });
});

describe("ledger, hold and payouts", () => {
  it("earnings are pending during hold, available after; receipt confirmation ends hold early", () => {
    const { svc, advance } = harness();
    const listing = publishedListing(svc);
    const order = paidOrder(svc, listing.id);
    // 100000 gross, 10% platform, no affiliate -> seller 90000
    assert.deepEqual(svc.balanceOf("seller-1", "BDT"), { currency: "BDT", availableMinor: 0, pendingMinor: 90_000 });
    expectCode(
      () => svc.requestPayout("seller-1", { amountMinor: 90_000, currency: "BDT", destinationRef: "wallet ****1234" }),
      "INSUFFICIENT_BALANCE",
    );
    svc.confirmReceipt("buyer-1", order.id);
    assert.equal(svc.balanceOf("seller-1", "BDT").availableMinor, 90_000);
    advance(DAY);
    assert.equal(svc.balanceOf("seller-1", "BDT").availableMinor, 90_000);
  });

  it("payout lifecycle: debit on request, no double-spend, paid only with provider ref", () => {
    const { svc, advance } = harness();
    const listing = publishedListing(svc);
    paidOrder(svc, listing.id);
    advance(8 * DAY);
    expectCode(
      () => svc.requestPayout("seller-1", { amountMinor: 500, currency: "BDT", destinationRef: "w" }),
      "BELOW_MINIMUM",
    );
    const payout = svc.requestPayout("seller-1", { amountMinor: 90_000, currency: "BDT", destinationRef: "wallet ****1234" });
    assert.equal(svc.balanceOf("seller-1", "BDT").availableMinor, 0);
    expectCode(
      () => svc.requestPayout("seller-1", { amountMinor: 1000, currency: "BDT", destinationRef: "w" }),
      "INSUFFICIENT_BALANCE",
    );
    expectCode(() => svc.markPayoutPaid("admin-1", payout.id, "prov-1"), "INVALID_STATE");
    svc.approvePayout("admin-1", payout.id);
    expectCode(() => svc.markPayoutPaid("admin-1", payout.id, ""), "VALIDATION");
    const paid = svc.markPayoutPaid("admin-1", payout.id, "prov-1");
    assert.equal(paid.status, "paid");
    assert.equal(paid.providerRef, "prov-1");
  });

  it("rejected payout returns the money via reversal entry", () => {
    const { svc, advance } = harness();
    const listing = publishedListing(svc);
    paidOrder(svc, listing.id);
    advance(8 * DAY);
    const payout = svc.requestPayout("seller-1", { amountMinor: 50_000, currency: "BDT", destinationRef: "w" });
    svc.rejectPayout("admin-1", payout.id, "Destination name mismatch");
    assert.equal(svc.balanceOf("seller-1", "BDT").availableMinor, 90_000);
    const types = svc.listLedger("seller-1").items.map((e) => e.type);
    assert.ok(types.includes("payout_reversal"));
  });
});

describe("refunds", () => {
  it("partial then full refund: split debits converge, entitlement revoked only at full", () => {
    const { svc, advance } = harness();
    const listing = publishedListing(svc);
    svc.registerAffiliate("aff-1", "AFFONE");
    const order = paidOrder(svc, listing.id, { affiliateCode: "AFFONE" });
    // gross 100000: platform 10000, affiliate 10000, seller 80000
    advance(8 * DAY);
    assert.equal(svc.balanceOf("seller-1", "BDT").availableMinor, 80_000);
    const r1 = svc.refundOrder("seller-1", order.id, { amountMinor: 33_333, reason: "partial goodwill", idempotencyKey: "r1" });
    const replay = svc.refundOrder("seller-1", order.id, { amountMinor: 33_333, reason: "partial goodwill", idempotencyKey: "r1" });
    assert.equal(replay.id, r1.id);
    assert.equal(svc.getOrderForActor("buyer-1", order.id).status, "partially_refunded");
    assert.equal(svc.hasEntitlement("buyer-1", listing.id), true);
    svc.refundOrder("platform", order.id, { amountMinor: 66_667, reason: "rest", idempotencyKey: "r2" });
    assert.equal(svc.getOrderForActor("buyer-1", order.id).status, "refunded");
    assert.equal(svc.hasEntitlement("buyer-1", listing.id), false);
    assert.equal(svc.balanceOf("seller-1", "BDT").availableMinor, 0);
    assert.equal(svc.balanceOf("aff-1", "BDT").availableMinor, 0);
    assert.equal(svc.balanceOf("platform", "BDT").availableMinor, 0);
    expectCode(
      () => svc.refundOrder("seller-1", order.id, { amountMinor: 1, reason: "more", idempotencyKey: "r3" }),
      "INVALID_STATE",
    );
  });

  it("refund after payout drives balance negative and blocks new payouts", () => {
    const { svc, advance } = harness();
    const listing = publishedListing(svc);
    const order = paidOrder(svc, listing.id);
    advance(8 * DAY);
    const payout = svc.requestPayout("seller-1", { amountMinor: 90_000, currency: "BDT", destinationRef: "w" });
    svc.approvePayout("admin-1", payout.id);
    svc.markPayoutPaid("admin-1", payout.id, "prov-9");
    svc.refundOrder("platform", order.id, { amountMinor: 100_000, reason: "chargeback", idempotencyKey: "cb" });
    assert.equal(svc.balanceOf("seller-1", "BDT").availableMinor, -90_000);
    expectCode(
      () => svc.requestPayout("seller-1", { amountMinor: 1000, currency: "BDT", destinationRef: "w" }),
      "INSUFFICIENT_BALANCE",
    );
  });
});

describe("affiliate", () => {
  it("commission pays the affiliate; self/seller referral and disabled listings rejected", () => {
    const { svc, advance } = harness();
    const listing = publishedListing(svc);
    const aff = svc.registerAffiliate("aff-1");
    assert.ok(aff.code.length >= 3);
    assert.equal(svc.registerAffiliate("aff-1").code, aff.code); // idempotent
    expectCode(() => svc.registerAffiliate("aff-2", aff.code), "CONFLICT");
    svc.registerAffiliate("buyer-1", "BUYERCODE");
    expectCode(
      () => svc.createOrder("buyer-1", { listingId: listing.id, affiliateCode: "BUYERCODE", idempotencyKey: "s1" }),
      "SELF_REFERRAL",
    );
    svc.registerAffiliate("seller-1", "SELLERCODE");
    expectCode(
      () => svc.createOrder("buyer-1", { listingId: listing.id, affiliateCode: "SELLERCODE", idempotencyKey: "s2" }),
      "SELF_REFERRAL",
    );
    paidOrder(svc, listing.id, { affiliateCode: aff.code });
    advance(8 * DAY);
    assert.equal(svc.balanceOf("aff-1", "BDT").availableMinor, 10_000);
    const stats = svc.affiliateStats("aff-1");
    assert.equal(stats.paidOrders, 1);
    assert.equal(stats.commissionByCurrency.BDT, 10_000);

    const noAff = publishedListing(svc, { affiliateBps: 0, title: "No Affiliate Ebook" });
    expectCode(
      () => svc.createOrder("buyer-9", { listingId: noAff.id, affiliateCode: aff.code, idempotencyKey: "s3" }),
      "AFFILIATE_NOT_ENABLED",
    );
  });
});

describe("coupons", () => {
  it("fixed coupon caps at price; window and min-spend enforced", () => {
    const { svc, now } = harness();
    const listing = publishedListing(svc);
    svc.createCoupon("seller-1", {
      code: "BIG", kind: "fixed", value: 500_000, currency: "BDT", endsAt: now() + DAY,
    });
    const order = svc.createOrder("buyer-1", { listingId: listing.id, couponCode: "big", idempotencyKey: "c1" });
    assert.equal(order.discountMinor, 100_000);
    assert.equal(order.totalMinor, 0);
    assert.equal(order.status, "paid");
    svc.createCoupon("seller-1", {
      code: "MIN", kind: "percent", value: 500, currency: "BDT",
      minSpendMinor: 200_000, endsAt: now() + DAY,
    });
    expectCode(
      () => svc.createOrder("buyer-2", { listingId: listing.id, couponCode: "MIN", idempotencyKey: "c2" }),
      "COUPON_INVALID",
    );
    svc.createCoupon("seller-1", {
      code: "LATER", kind: "percent", value: 500, currency: "BDT",
      startsAt: now() + DAY, endsAt: now() + 2 * DAY,
    });
    expectCode(
      () => svc.createOrder("buyer-2", { listingId: listing.id, couponCode: "LATER", idempotencyKey: "c3" }),
      "COUPON_INVALID",
    );
  });
});

describe("reviews", () => {
  it("verified purchase only, one per order, aggregate follows visibility", () => {
    const { svc } = harness();
    const listing = publishedListing(svc);
    const unpaid = svc.createOrder("buyer-2", { listingId: listing.id, idempotencyKey: "u1" });
    expectCode(() => svc.createReview("buyer-2", { orderId: unpaid.id, rating: 5 }), "INVALID_STATE");
    const order = paidOrder(svc, listing.id);
    expectCode(() => svc.createReview("buyer-9", { orderId: order.id, rating: 5 }), "FORBIDDEN");
    const review = svc.createReview("buyer-1", { orderId: order.id, rating: 4, text: "Very clear lessons" });
    expectCode(() => svc.createReview("buyer-1", { orderId: order.id, rating: 5 }), "ALREADY_REVIEWED");
    assert.equal(svc.getListingBySlug(listing.slug).ratingAverage, 4);
    svc.replyToReview("seller-1", review.id, "Thank you!");
    svc.setReviewVisibility("admin-1", review.id, false);
    assert.equal(svc.getListingBySlug(listing.slug).ratingCount, 0);
    assert.equal(svc.listReviews(listing.id).total, 0);
  });
});

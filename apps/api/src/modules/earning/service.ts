// EarningService — the module's public facade. Other modules and the HTTP
// layer talk to this (or to routes.ts), never to the store directly.

import { affiliateStats, registerAffiliate } from "./affiliate.ts";
import { createCoupon, setCouponActive } from "./coupons.ts";
import {
  approvePayout,
  balanceOf,
  listLedger,
  listPayouts,
  markPayoutPaid,
  rejectPayout,
  requestPayout,
} from "./ledger.ts";
import {
  archiveListing,
  createListing,
  getListingBySlug,
  listPublishedListings,
  listSellerListings,
  reinstateListing,
  reviewListing,
  submitForReview,
  suspendListing,
  updateListing,
} from "./listings.ts";
import {
  cancelOrder,
  confirmPayment,
  confirmReceipt,
  createOrder,
  expireStaleOrders,
  getOrderForActor,
  hasEntitlement,
  listEntitlements,
  listOrders,
  refundOrder,
} from "./orders.ts";
import { createReview, listReviews, replyToReview, setReviewVisibility, updateReview } from "./reviews.ts";
import { defaultDeps, type Deps } from "./store.ts";

export class EarningService {
  readonly deps: Deps;

  constructor(overrides: Partial<Deps> = {}) {
    this.deps = defaultDeps(overrides);
  }

  // Listings
  createListing = (sellerId: string, input: Parameters<typeof createListing>[2]) =>
    createListing(this.deps, sellerId, input);
  updateListing = (sellerId: string, id: string, input: Parameters<typeof updateListing>[3]) =>
    updateListing(this.deps, sellerId, id, input);
  submitForReview = (sellerId: string, id: string) => submitForReview(this.deps, sellerId, id);
  reviewListing = (reviewerId: string, id: string, decision: "approve" | "reject", note?: string) =>
    reviewListing(this.deps, reviewerId, id, decision, note);
  suspendListing = (actorId: string, id: string, reason: string) => suspendListing(this.deps, actorId, id, reason);
  reinstateListing = (actorId: string, id: string) => reinstateListing(this.deps, actorId, id);
  archiveListing = (sellerId: string, id: string) => archiveListing(this.deps, sellerId, id);
  getListingBySlug = (slug: string) => getListingBySlug(this.deps, slug);
  listPublishedListings = (query?: Parameters<typeof listPublishedListings>[1]) =>
    listPublishedListings(this.deps, query);
  listSellerListings = (sellerId: string, page?: number, pageSize?: number) =>
    listSellerListings(this.deps, sellerId, page, pageSize);

  // Coupons
  createCoupon = (sellerId: string, input: Parameters<typeof createCoupon>[2]) =>
    createCoupon(this.deps, sellerId, input);
  setCouponActive = (sellerId: string, couponId: string, active: boolean) =>
    setCouponActive(this.deps, sellerId, couponId, active);

  // Orders / entitlements / refunds
  createOrder = (buyerId: string, input: Parameters<typeof createOrder>[2]) =>
    createOrder(this.deps, buyerId, input);
  confirmPayment = (orderId: string, input: Parameters<typeof confirmPayment>[2]) =>
    confirmPayment(this.deps, orderId, input);
  cancelOrder = (buyerId: string, orderId: string) => cancelOrder(this.deps, buyerId, orderId);
  confirmReceipt = (buyerId: string, orderId: string) => confirmReceipt(this.deps, buyerId, orderId);
  refundOrder = (actorId: string, orderId: string, input: Parameters<typeof refundOrder>[3]) =>
    refundOrder(this.deps, actorId, orderId, input);
  expireStaleOrders = () => expireStaleOrders(this.deps);
  getOrderForActor = (actorId: string, orderId: string) => getOrderForActor(this.deps, actorId, orderId);
  listOrders = (actorId: string, role: "buyer" | "seller", page?: number, pageSize?: number) =>
    listOrders(this.deps, actorId, role, page, pageSize);
  hasEntitlement = (buyerId: string, listingId: string) => hasEntitlement(this.deps, buyerId, listingId);
  listEntitlements = (buyerId: string) => listEntitlements(this.deps, buyerId);

  // Ledger / payouts
  balanceOf = (userId: string, currency: string) => balanceOf(this.deps, userId, currency);
  listLedger = (userId: string, currency?: string, page?: number, pageSize?: number) =>
    listLedger(this.deps, userId, currency, page, pageSize);
  requestPayout = (userId: string, input: Parameters<typeof requestPayout>[2]) =>
    requestPayout(this.deps, userId, input);
  approvePayout = (actorId: string, payoutId: string) => approvePayout(this.deps, actorId, payoutId);
  rejectPayout = (actorId: string, payoutId: string, reason: string) =>
    rejectPayout(this.deps, actorId, payoutId, reason);
  markPayoutPaid = (actorId: string, payoutId: string, providerRef: string) =>
    markPayoutPaid(this.deps, actorId, payoutId, providerRef);
  listPayouts = (userId: string, page?: number, pageSize?: number) =>
    listPayouts(this.deps, userId, page, pageSize);

  // Affiliate
  registerAffiliate = (userId: string, requestedCode?: string) =>
    registerAffiliate(this.deps, userId, requestedCode);
  affiliateStats = (userId: string) => affiliateStats(this.deps, userId);

  // Reviews
  createReview = (buyerId: string, input: Parameters<typeof createReview>[2]) =>
    createReview(this.deps, buyerId, input);
  updateReview = (buyerId: string, reviewId: string, input: Parameters<typeof updateReview>[3]) =>
    updateReview(this.deps, buyerId, reviewId, input);
  replyToReview = (sellerId: string, reviewId: string, text: string) =>
    replyToReview(this.deps, sellerId, reviewId, text);
  setReviewVisibility = (actorId: string, reviewId: string, visible: boolean) =>
    setReviewVisibility(this.deps, actorId, reviewId, visible);
  listReviews = (listingId: string, page?: number, pageSize?: number) =>
    listReviews(this.deps, listingId, page, pageSize);
}

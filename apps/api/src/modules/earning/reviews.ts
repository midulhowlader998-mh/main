// Reviews: verified purchase only, one per order, never your own product.
// Reputation cannot be bought — there is no path to review without a paid,
// not-fully-refunded order.

import { fail, optionalText, paginate, requireNonEmpty, type Page } from "./errors.ts";
import { refreshRating } from "./listings.ts";
import { getOrder } from "./orders.ts";
import type { Deps } from "./store.ts";
import type { Review } from "./types.ts";

export function createReview(
  deps: Deps,
  buyerId: string,
  input: { orderId: string; rating: number; text?: string },
): Review {
  const order = getOrder(deps, requireNonEmpty(input?.orderId, "orderId", 128));
  if (order.buyerId !== buyerId) fail("FORBIDDEN", "only the buyer of this order can review it", "শুধু এই অর্ডারের ক্রেতাই মতামত দিতে পারবেন");
  if (order.sellerId === buyerId) fail("SELF_REVIEW", "you cannot review your own product", "নিজের পণ্যে নিজে মতামত দেওয়া যায় না");
  if (order.status !== "paid" && order.status !== "partially_refunded") {
    fail("INVALID_STATE", "only a paid order can be reviewed", "শুধু পরিশোধিত অর্ডারে মতামত দেওয়া যায়");
  }
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    fail("VALIDATION", "rating must be an integer from 1 to 5", "রেটিং ১ থেকে ৫-এর পূর্ণসংখ্যা হতে হবে");
  }
  const existing = [...deps.store.reviews.values()].find((r) => r.orderId === order.id);
  if (existing) fail("ALREADY_REVIEWED", "this order already has a review; edit it instead", "এই অর্ডারে ইতিমধ্যে মতামত আছে; সেটি বদলান");
  const now = deps.now();
  const review: Review = {
    id: deps.newId(),
    orderId: order.id,
    listingId: order.listingId,
    buyerId,
    sellerId: order.sellerId,
    rating: input.rating,
    text: optionalText(input.text, "text", 2000),
    sellerReply: "",
    visible: true,
    createdAt: now,
    updatedAt: now,
  };
  deps.store.reviews.set(review.id, review);
  refreshRating(deps, order.listingId);
  return review;
}

function getReview(deps: Deps, reviewId: string): Review {
  const review = deps.store.reviews.get(reviewId);
  if (!review) fail("NOT_FOUND", "review not found", "মতামত পাওয়া যায়নি");
  return review as Review;
}

export function updateReview(
  deps: Deps,
  buyerId: string,
  reviewId: string,
  input: { rating?: number; text?: string },
): Review {
  const review = getReview(deps, reviewId);
  if (review.buyerId !== buyerId) fail("FORBIDDEN", "only the review author can edit it", "শুধু মতামতদাতাই বদলাতে পারবেন");
  if (input.rating !== undefined) {
    if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
      fail("VALIDATION", "rating must be an integer from 1 to 5", "রেটিং ১ থেকে ৫-এর পূর্ণসংখ্যা হতে হবে");
    }
    review.rating = input.rating;
  }
  if (input.text !== undefined) review.text = optionalText(input.text, "text", 2000);
  review.updatedAt = deps.now();
  refreshRating(deps, review.listingId);
  return review;
}

export function replyToReview(deps: Deps, sellerId: string, reviewId: string, text: string): Review {
  const review = getReview(deps, reviewId);
  if (review.sellerId !== sellerId) fail("FORBIDDEN", "only the seller can reply to this review", "শুধু বিক্রেতাই উত্তর দিতে পারবেন");
  review.sellerReply = requireNonEmpty(text, "text", 2000);
  review.updatedAt = deps.now();
  return review;
}

/** Platform moderation visibility toggle; aggregate follows visible reviews. */
export function setReviewVisibility(deps: Deps, actorId: string, reviewId: string, visible: boolean): Review {
  const review = getReview(deps, reviewId);
  if (actorId === review.sellerId || actorId === review.buyerId) {
    fail("FORBIDDEN", "review visibility is a platform moderation action", "মতামতের দৃশ্যমানতা প্ল্যাটফর্মের মডারেশনের কাজ");
  }
  review.visible = visible;
  review.updatedAt = deps.now();
  refreshRating(deps, review.listingId);
  return review;
}

export function listReviews(deps: Deps, listingId: string, page?: number, pageSize?: number): Page<Review> {
  const all = [...deps.store.reviews.values()]
    .filter((r) => r.listingId === listingId && r.visible)
    .sort((a, b) => b.createdAt - a.createdAt);
  return paginate(all, page, pageSize);
}

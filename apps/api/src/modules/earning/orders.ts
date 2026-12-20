// Orders, checkout confirmation, entitlements and refunds.
//
// Money honesty rules enforced here:
// - An order is "paid" only via confirmPayment with a provider reference
//   and an amount that matches the order total exactly (server-side).
// - Idempotency keys make retried checkout/refund calls safe replays.
// - Earnings enter the ledger on payment, withdrawable after the hold
//   window, or immediately when the buyer confirms receipt.
// - A buyer keeps access if the listing is later archived/suspended;
//   only a full refund revokes the entitlement.

import { getAffiliateByCode } from "./affiliate.ts";
import { quoteCoupon } from "./coupons.ts";
import { fail, paginate, requireMinorUnits, requireNonEmpty, type Page } from "./errors.ts";
import { appendEntry } from "./ledger.ts";
import { getListing } from "./listings.ts";
import { reversalSplit, splitAmount } from "./money.ts";
import type { Deps } from "./store.ts";
import { PLATFORM_ACCOUNT, type Entitlement, type Order, type Refund } from "./types.ts";

export interface CreateOrderInput {
  listingId: string;
  couponCode?: string;
  affiliateCode?: string;
  idempotencyKey: string;
}

export function createOrder(deps: Deps, buyerId: string, input: CreateOrderInput): Order {
  requireNonEmpty(buyerId, "buyerId", 128);
  const idempotencyKey = requireNonEmpty(input?.idempotencyKey, "idempotencyKey", 128);
  const replayId = deps.store.orderIdempotency.get(`${buyerId}:${idempotencyKey}`);
  if (replayId) return deps.store.orders.get(replayId) as Order;

  const listing = getListing(deps, requireNonEmpty(input?.listingId, "listingId", 128));
  if (listing.status !== "published") {
    fail("INVALID_STATE", "this listing is not available for purchase", "এই পণ্য এখন কেনা যাচ্ছে না");
  }
  if (listing.sellerId === buyerId) {
    fail("SELF_PURCHASE", "you cannot buy your own listing", "নিজের পণ্য নিজে কেনা যায় না");
  }

  let discountMinor = 0;
  let couponId: string | null = null;
  if (input.couponCode) {
    const quote = quoteCoupon(deps, listing, input.couponCode);
    discountMinor = quote.discountMinor;
    couponId = quote.coupon.id;
  }

  let affiliateId: string | null = null;
  if (input.affiliateCode) {
    const affiliate = getAffiliateByCode(deps, input.affiliateCode);
    if (affiliate.userId === buyerId) fail("SELF_REFERRAL", "you cannot earn commission on your own purchase", "নিজের কেনাকাটায় নিজে কমিশন পাওয়া যায় না");
    if (affiliate.userId === listing.sellerId) fail("SELF_REFERRAL", "the seller cannot be the affiliate on their own sale", "বিক্রেতা নিজের বিক্রিতে অ্যাফিলিয়েট হতে পারবেন না");
    if (listing.affiliateBps === 0) {
      fail("AFFILIATE_NOT_ENABLED", "this listing offers no affiliate commission", "এই পণ্যে অ্যাফিলিয়েট কমিশন নেই");
    }
    affiliateId = affiliate.userId;
  }

  const totalMinor = listing.priceMinor - discountMinor;
  const split = splitAmount(totalMinor, deps.config.platformFeeBps, affiliateId ? listing.affiliateBps : 0);
  const now = deps.now();
  const order: Order = {
    id: deps.newId(),
    buyerId,
    sellerId: listing.sellerId,
    listingId: listing.id,
    listingTitle: listing.title,
    currency: listing.currency,
    listPriceMinor: listing.priceMinor,
    discountMinor,
    totalMinor,
    platformFeeMinor: split.platformFeeMinor,
    affiliateMinor: split.affiliateMinor,
    sellerMinor: split.sellerMinor,
    affiliateId,
    couponId,
    status: "pending_payment",
    refundedMinor: 0,
    providerRef: null,
    idempotencyKey,
    createdAt: now,
    expiresAt: now + deps.config.orderTtlMs,
    paidAt: null,
    receiptConfirmedAt: null,
  };
  deps.store.orders.set(order.id, order);
  deps.store.orderIdempotency.set(`${buyerId}:${idempotencyKey}`, order.id);
  if (couponId) {
    const coupon = deps.store.coupons.get(couponId);
    if (coupon) coupon.reservedCount += 1;
  }

  if (totalMinor === 0) {
    // Free (or fully discounted): no provider involved, grant immediately.
    settlePaidOrder(deps, order, "free");
  }
  return order;
}

function releaseCouponReservation(deps: Deps, order: Order): void {
  if (!order.couponId) return;
  const coupon = deps.store.coupons.get(order.couponId);
  if (coupon && coupon.reservedCount > 0) coupon.reservedCount -= 1;
}

function settlePaidOrder(deps: Deps, order: Order, providerRef: string): void {
  order.status = "paid";
  order.providerRef = providerRef;
  order.paidAt = deps.now();
  if (order.couponId) {
    const coupon = deps.store.coupons.get(order.couponId);
    if (coupon) {
      if (coupon.reservedCount > 0) coupon.reservedCount -= 1;
      coupon.redeemedCount += 1;
    }
  }
  const entitlement: Entitlement = {
    id: deps.newId(),
    buyerId: order.buyerId,
    listingId: order.listingId,
    orderId: order.id,
    grantedAt: deps.now(),
    revokedAt: null,
  };
  deps.store.entitlements.set(entitlement.id, entitlement);

  if (order.totalMinor > 0) {
    const availableAt = deps.now() + deps.config.holdMs;
    appendEntry(deps, {
      accountId: order.sellerId, type: "sale_credit", amountMinor: order.sellerMinor,
      currency: order.currency, orderId: order.id, availableAt, note: `sale: ${order.listingTitle}`,
    });
    appendEntry(deps, {
      accountId: PLATFORM_ACCOUNT, type: "platform_fee", amountMinor: order.platformFeeMinor,
      currency: order.currency, orderId: order.id, availableAt, note: `platform fee: ${order.listingTitle}`,
    });
    if (order.affiliateId && order.affiliateMinor > 0) {
      appendEntry(deps, {
        accountId: order.affiliateId, type: "affiliate_commission", amountMinor: order.affiliateMinor,
        currency: order.currency, orderId: order.id, availableAt, note: `commission: ${order.listingTitle}`,
      });
    }
  }
}

/**
 * Called only after the payment provider confirms server-side.
 * Replays with the same provider reference are safe no-ops.
 */
export function confirmPayment(
  deps: Deps,
  orderId: string,
  input: { providerRef: string; amountMinor: number; currency: string },
): Order {
  const order = getOrder(deps, orderId);
  const providerRef = requireNonEmpty(input?.providerRef, "providerRef", 200);
  if (order.status === "paid" || order.status === "partially_refunded" || order.status === "refunded") {
    if (order.providerRef === providerRef) return order;
    fail("CONFLICT", "this order was already paid with a different provider reference", "এই অর্ডার অন্য রেফারেন্সে ইতিমধ্যে পরিশোধিত");
  }
  if (order.status === "expired" || deps.now() > order.expiresAt) {
    expireOrder(deps, order);
    fail("ORDER_EXPIRED", "this order expired before payment; start a new checkout", "পরিশোধের আগেই অর্ডারের মেয়াদ শেষ; নতুন করে শুরু করুন");
  }
  if (order.status !== "pending_payment") {
    fail("INVALID_STATE", `a ${order.status} order cannot be paid`, "এই অবস্থায় অর্ডার পরিশোধ করা যায় না");
  }
  const amountMinor = requireMinorUnits(input?.amountMinor, "amountMinor", { min: 0 });
  if (amountMinor !== order.totalMinor || input.currency !== order.currency) {
    fail("AMOUNT_MISMATCH", "paid amount/currency does not match the order total", "পরিশোধিত পরিমাণ/মুদ্রা অর্ডারের মোটের সঙ্গে মেলেনি");
  }
  settlePaidOrder(deps, order, providerRef);
  return order;
}

function expireOrder(deps: Deps, order: Order): void {
  if (order.status !== "pending_payment") return;
  order.status = "expired";
  releaseCouponReservation(deps, order);
}

/** Sweep unpaid orders past their TTL. Returns how many expired. */
export function expireStaleOrders(deps: Deps): number {
  let count = 0;
  for (const order of deps.store.orders.values()) {
    if (order.status === "pending_payment" && deps.now() > order.expiresAt) {
      expireOrder(deps, order);
      count += 1;
    }
  }
  return count;
}

export function cancelOrder(deps: Deps, buyerId: string, orderId: string): Order {
  const order = getOrder(deps, orderId);
  if (order.buyerId !== buyerId) fail("FORBIDDEN", "only the buyer can cancel this order", "শুধু ক্রেতাই অর্ডার বাতিল করতে পারবেন");
  if (order.status !== "pending_payment") {
    fail("INVALID_STATE", "only an unpaid order can be cancelled; request a refund instead", "শুধু অপরিশোধিত অর্ডার বাতিল হয়; ফেরতের অনুরোধ করুন");
  }
  order.status = "cancelled";
  releaseCouponReservation(deps, order);
  return order;
}

/** Buyer confirms they received the digital good: hold ends early for everyone. */
export function confirmReceipt(deps: Deps, buyerId: string, orderId: string): Order {
  const order = getOrder(deps, orderId);
  if (order.buyerId !== buyerId) fail("FORBIDDEN", "only the buyer can confirm receipt", "শুধু ক্রেতাই প্রাপ্তি নিশ্চিত করতে পারবেন");
  if (order.status !== "paid" && order.status !== "partially_refunded") {
    fail("INVALID_STATE", "receipt can be confirmed only on a paid order", "শুধু পরিশোধিত অর্ডারে প্রাপ্তি নিশ্চিত করা যায়");
  }
  if (order.receiptConfirmedAt !== null) return order;
  order.receiptConfirmedAt = deps.now();
  for (const entry of deps.store.ledger) {
    if (entry.orderId === order.id && entry.amountMinor > 0 && entry.availableAt > deps.now()) {
      entry.availableAt = deps.now();
    }
  }
  return order;
}

export interface RefundInput {
  amountMinor: number;
  reason: string;
  idempotencyKey: string;
}

/** Seller or platform refunds (full or partial). Ledger debits mirror the original split. */
export function refundOrder(deps: Deps, actorId: string, orderId: string, input: RefundInput): Refund {
  const order = getOrder(deps, orderId);
  const idempotencyKey = requireNonEmpty(input?.idempotencyKey, "idempotencyKey", 128);
  const replayId = deps.store.refundIdempotency.get(`${order.id}:${idempotencyKey}`);
  if (replayId) return deps.store.refunds.get(replayId) as Refund;
  if (actorId !== order.sellerId && actorId !== PLATFORM_ACCOUNT) {
    fail("FORBIDDEN", "only the seller or the platform can refund this order", "শুধু বিক্রেতা বা প্ল্যাটফর্ম ফেরত দিতে পারে");
  }
  if (order.status !== "paid" && order.status !== "partially_refunded") {
    fail("INVALID_STATE", `a ${order.status} order cannot be refunded`, "এই অবস্থায় ফেরত দেওয়া যায় না");
  }
  const amountMinor = requireMinorUnits(input?.amountMinor, "amountMinor", { min: 1 });
  const remaining = order.totalMinor - order.refundedMinor;
  if (amountMinor > remaining) {
    fail("VALIDATION", "refund exceeds the amount still refundable", "ফেরত বাকি ফেরতযোগ্য পরিমাণের বেশি");
  }
  const reason = requireNonEmpty(input?.reason, "reason", 500);
  // Reverse against the not-yet-refunded remainder so repeated partial
  // refunds converge exactly on the original split.
  const already = reversalSplit(
    { grossMinor: order.totalMinor, platformFeeMinor: order.platformFeeMinor, affiliateMinor: order.affiliateMinor, sellerMinor: order.sellerMinor },
    order.refundedMinor,
  );
  const nowTotal = reversalSplit(
    { grossMinor: order.totalMinor, platformFeeMinor: order.platformFeeMinor, affiliateMinor: order.affiliateMinor, sellerMinor: order.sellerMinor },
    order.refundedMinor + amountMinor,
  );
  const debit = (accountId: string, amount: number, note: string) => {
    if (amount <= 0) return;
    appendEntry(deps, {
      accountId, type: "refund_debit", amountMinor: -amount,
      currency: order.currency, orderId: order.id, note,
    });
  };
  debit(order.sellerId, nowTotal.sellerMinor - already.sellerMinor, `refund: ${reason}`);
  debit(PLATFORM_ACCOUNT, nowTotal.platformFeeMinor - already.platformFeeMinor, `refund fee reversal: ${reason}`);
  if (order.affiliateId) debit(order.affiliateId, nowTotal.affiliateMinor - already.affiliateMinor, `refund commission reversal: ${reason}`);

  order.refundedMinor += amountMinor;
  const fullyRefunded = order.refundedMinor === order.totalMinor;
  order.status = fullyRefunded ? "refunded" : "partially_refunded";
  if (fullyRefunded) {
    for (const e of deps.store.entitlements.values()) {
      if (e.orderId === order.id && e.revokedAt === null) e.revokedAt = deps.now();
    }
  }
  const refund: Refund = {
    id: deps.newId(), orderId: order.id, amountMinor, reason,
    actorId, idempotencyKey, createdAt: deps.now(),
  };
  deps.store.refunds.set(refund.id, refund);
  deps.store.refundIdempotency.set(`${order.id}:${idempotencyKey}`, refund.id);
  return refund;
}

export function getOrder(deps: Deps, orderId: string): Order {
  const order = deps.store.orders.get(orderId);
  if (!order) fail("NOT_FOUND", "order not found", "অর্ডার পাওয়া যায়নি");
  return order as Order;
}

/** Buyer/seller/platform may read an order; everyone else gets NOT_FOUND (no existence leak). */
export function getOrderForActor(deps: Deps, actorId: string, orderId: string): Order {
  const order = deps.store.orders.get(orderId);
  if (!order || (actorId !== order.buyerId && actorId !== order.sellerId && actorId !== PLATFORM_ACCOUNT)) {
    fail("NOT_FOUND", "order not found", "অর্ডার পাওয়া যায়নি");
  }
  return order as Order;
}

export function listOrders(
  deps: Deps,
  actorId: string,
  role: "buyer" | "seller",
  page?: number,
  pageSize?: number,
): Page<Order> {
  const all = [...deps.store.orders.values()]
    .filter((o) => (role === "buyer" ? o.buyerId === actorId : o.sellerId === actorId))
    .sort((a, b) => b.createdAt - a.createdAt);
  return paginate(all, page, pageSize);
}

export function hasEntitlement(deps: Deps, buyerId: string, listingId: string): boolean {
  return [...deps.store.entitlements.values()].some(
    (e) => e.buyerId === buyerId && e.listingId === listingId && e.revokedAt === null,
  );
}

export function listEntitlements(deps: Deps, buyerId: string): Entitlement[] {
  return [...deps.store.entitlements.values()]
    .filter((e) => e.buyerId === buyerId && e.revokedAt === null)
    .sort((a, b) => b.grantedAt - a.grantedAt);
}

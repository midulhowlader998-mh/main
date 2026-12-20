// Earning module domain types. Digital products/services only —
// there is deliberately no physical-goods category, stock or shipping.

export const DIGITAL_CATEGORIES = [
  "course",
  "ebook",
  "software",
  "template",
  "theme",
  "plugin",
  "audio",
  "video",
  "design_asset",
  "consulting",
  "other_digital",
] as const;

export type DigitalCategory = (typeof DIGITAL_CATEGORIES)[number];

export type ListingStatus =
  | "draft"
  | "in_review"
  | "published"
  | "rejected"
  | "suspended"
  | "archived";

export interface Listing {
  id: string;
  sellerId: string;
  slug: string;
  title: string;
  description: string;
  category: DigitalCategory;
  /** Integer minor units. 0 means free. */
  priceMinor: number;
  currency: string;
  /** Commission offered to affiliates, in basis points of the paid amount. */
  affiliateBps: number;
  status: ListingStatus;
  reviewNote: string;
  ratingCount: number;
  ratingAverage: number; // 0 when unrated; otherwise 1..5, 2dp
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
}

export type CouponKind = "percent" | "fixed";

export interface Coupon {
  id: string;
  sellerId: string;
  /** null = applies to every listing of this seller. */
  listingId: string | null;
  code: string; // stored uppercase
  kind: CouponKind;
  /** percent: basis points (1000 = 10%). fixed: minor units. */
  value: number;
  currency: string;
  minSpendMinor: number;
  maxRedemptions: number | null;
  /** Slots held by unpaid orders; released on cancel/expire. */
  reservedCount: number;
  redeemedCount: number;
  startsAt: number;
  endsAt: number;
  active: boolean;
  createdAt: number;
}

export type OrderStatus =
  | "pending_payment"
  | "paid"
  | "cancelled"
  | "expired"
  | "partially_refunded"
  | "refunded";

export interface Order {
  id: string;
  buyerId: string;
  sellerId: string;
  listingId: string;
  listingTitle: string; // snapshot — later edits never rewrite history
  currency: string;
  listPriceMinor: number;
  discountMinor: number;
  /** Amount the buyer actually pays: listPrice - discount. */
  totalMinor: number;
  platformFeeMinor: number;
  affiliateMinor: number;
  sellerMinor: number;
  affiliateId: string | null;
  couponId: string | null;
  status: OrderStatus;
  refundedMinor: number;
  providerRef: string | null; // payment provider reference, set only on real confirmation
  idempotencyKey: string;
  createdAt: number;
  expiresAt: number;
  paidAt: number | null;
  receiptConfirmedAt: number | null;
}

export interface Entitlement {
  id: string;
  buyerId: string;
  listingId: string;
  orderId: string;
  grantedAt: number;
  /** Set only on full refund. Archiving a listing never revokes access. */
  revokedAt: number | null;
}

export type LedgerEntryType =
  | "sale_credit"
  | "platform_fee"
  | "affiliate_commission"
  | "refund_debit"
  | "payout_debit"
  | "payout_reversal";

export interface LedgerEntry {
  id: string;
  accountId: string; // user id, or PLATFORM_ACCOUNT
  type: LedgerEntryType;
  /** Signed minor units: credits positive, debits negative. */
  amountMinor: number;
  currency: string;
  orderId: string | null;
  payoutId: string | null;
  /** Escrow-style hold: the amount counts toward available balance only after this time. */
  availableAt: number;
  createdAt: number;
  note: string;
}

export const PLATFORM_ACCOUNT = "platform";

export type PayoutStatus = "requested" | "approved" | "paid" | "rejected";

export interface Payout {
  id: string;
  userId: string;
  amountMinor: number;
  currency: string;
  /** Masked destination reference supplied by the user (e.g. wallet/bank tail). Never a secret. */
  destinationRef: string;
  status: PayoutStatus;
  providerRef: string | null; // set only when the provider really paid
  decisionNote: string;
  createdAt: number;
  decidedAt: number | null;
  paidAt: number | null;
}

export interface AffiliateAccount {
  userId: string;
  code: string;
  createdAt: number;
}

export interface Review {
  id: string;
  orderId: string;
  listingId: string;
  buyerId: string;
  sellerId: string;
  rating: number; // 1..5 integer
  text: string;
  sellerReply: string;
  visible: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Refund {
  id: string;
  orderId: string;
  amountMinor: number;
  reason: string;
  actorId: string;
  idempotencyKey: string;
  createdAt: number;
}

export interface Balance {
  currency: string;
  /** Withdrawable now (holds elapsed, payout debits already subtracted). May be negative after a post-payout refund. */
  availableMinor: number;
  /** Earned but still inside the escrow-style hold window. */
  pendingMinor: number;
}

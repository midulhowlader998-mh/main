// Seller coupons. A redemption slot is RESERVED while an order awaits
// payment and released on cancel/expire, so a limited coupon cannot be
// oversold by parallel checkouts.

import { fail, requireBps, requireCurrency, requireMinorUnits, requireNonEmpty } from "./errors.ts";
import { getListing } from "./listings.ts";
import type { Deps } from "./store.ts";
import type { Coupon, CouponKind, Listing } from "./types.ts";

export interface CreateCouponInput {
  code: string;
  kind: CouponKind;
  value: number;
  currency: string;
  listingId?: string | null;
  minSpendMinor?: number;
  maxRedemptions?: number | null;
  startsAt?: number;
  endsAt: number;
}

export function createCoupon(deps: Deps, sellerId: string, input: CreateCouponInput): Coupon {
  requireNonEmpty(sellerId, "sellerId", 128);
  const code = requireNonEmpty(input?.code, "code", 40).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(code)) {
    fail("VALIDATION", "coupon code may contain letters, digits, - and _", "কুপন কোডে অক্ষর, সংখ্যা, - ও _ থাকতে পারে");
  }
  if (input.kind !== "percent" && input.kind !== "fixed") {
    fail("VALIDATION", "coupon kind must be percent or fixed", "কুপনের ধরন percent বা fixed হতে হবে");
  }
  const value =
    input.kind === "percent"
      ? requireBps(input.value, "value")
      : requireMinorUnits(input.value, "value", { min: 1 });
  if (input.kind === "percent" && value === 0) fail("VALIDATION", "percent coupon must be above 0%", "শতাংশ কুপন ০%-এর বেশি হতে হবে");
  const currency = requireCurrency(input.currency);
  const startsAt = input.startsAt ?? deps.now();
  if (!Number.isFinite(input.endsAt) || input.endsAt <= startsAt) {
    fail("VALIDATION", "coupon end time must be after its start time", "কুপনের শেষ সময় শুরুর পরে হতে হবে");
  }
  let listingId: string | null = null;
  if (input.listingId) {
    const listing = getListing(deps, input.listingId);
    if (listing.sellerId !== sellerId) fail("FORBIDDEN", "coupon listing belongs to another seller", "এই পণ্য অন্য বিক্রেতার");
    if (listing.currency !== currency) fail("VALIDATION", "coupon currency must match the listing currency", "কুপনের মুদ্রা পণ্যের মুদ্রার সঙ্গে মিলতে হবে");
    listingId = listing.id;
  }
  const duplicate = [...deps.store.coupons.values()].some((c) => c.sellerId === sellerId && c.code === code);
  if (duplicate) fail("CONFLICT", "you already have a coupon with this code", "এই কোডে আপনার ইতিমধ্যে একটি কুপন আছে");
  const coupon: Coupon = {
    id: deps.newId(),
    sellerId,
    listingId,
    code,
    kind: input.kind,
    value,
    currency,
    minSpendMinor: input.minSpendMinor === undefined ? 0 : requireMinorUnits(input.minSpendMinor, "minSpendMinor"),
    maxRedemptions:
      input.maxRedemptions === undefined || input.maxRedemptions === null
        ? null
        : requireMinorUnits(input.maxRedemptions, "maxRedemptions", { min: 1 }),
    reservedCount: 0,
    redeemedCount: 0,
    startsAt,
    endsAt: input.endsAt,
    active: true,
    createdAt: deps.now(),
  };
  deps.store.coupons.set(coupon.id, coupon);
  return coupon;
}

export function setCouponActive(deps: Deps, sellerId: string, couponId: string, active: boolean): Coupon {
  const coupon = deps.store.coupons.get(couponId);
  if (!coupon) fail("NOT_FOUND", "coupon not found", "কুপন পাওয়া যায়নি");
  if ((coupon as Coupon).sellerId !== sellerId) fail("FORBIDDEN", "only the coupon owner can change it", "শুধু কুপনের মালিকই বদলাতে পারবেন");
  (coupon as Coupon).active = active;
  return coupon as Coupon;
}

/** Validate a coupon against a listing/price and return the discount. Does not reserve. */
export function quoteCoupon(deps: Deps, listing: Listing, code: string): { coupon: Coupon; discountMinor: number } {
  const normalized = requireNonEmpty(code, "couponCode", 40).toUpperCase();
  const coupon = [...deps.store.coupons.values()].find(
    (c) => c.sellerId === listing.sellerId && c.code === normalized,
  );
  const invalid = (): never =>
    fail("COUPON_INVALID", "this coupon is not valid for this listing", "এই কুপন এই পণ্যের জন্য প্রযোজ্য নয়");
  if (!coupon) invalid();
  const c = coupon as Coupon;
  const now = deps.now();
  if (!c.active || now < c.startsAt || now >= c.endsAt) invalid();
  if (c.listingId !== null && c.listingId !== listing.id) invalid();
  if (c.currency !== listing.currency) invalid();
  if (listing.priceMinor < c.minSpendMinor) {
    fail("COUPON_INVALID", "order total is below this coupon's minimum spend", "অর্ডারের পরিমাণ এই কুপনের সর্বনিম্ন খরচের কম");
  }
  if (c.maxRedemptions !== null && c.redeemedCount + c.reservedCount >= c.maxRedemptions) {
    fail("COUPON_EXHAUSTED", "this coupon has reached its redemption limit", "এই কুপনের ব্যবহারের সীমা শেষ");
  }
  const raw = c.kind === "percent" ? Math.floor((listing.priceMinor * c.value) / 10_000) : c.value;
  return { coupon: c, discountMinor: Math.min(raw, listing.priceMinor) };
}

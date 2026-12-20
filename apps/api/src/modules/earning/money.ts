// Integer minor-unit money math. No floats ever touch an amount.

import { fail } from "./errors.ts";

export interface Split {
  grossMinor: number;
  platformFeeMinor: number;
  affiliateMinor: number;
  sellerMinor: number;
}

/**
 * Split a paid amount between platform fee, affiliate commission and seller.
 * Fees are floored; every leftover minor unit goes to the seller, so
 * platform + affiliate + seller always equals gross exactly.
 */
export function splitAmount(grossMinor: number, platformFeeBps: number, affiliateBps: number): Split {
  if (!Number.isInteger(grossMinor) || grossMinor < 0) {
    fail("VALIDATION", "amount must be a non-negative integer", "পরিমাণ ঋণাত্মক-নয় পূর্ণসংখ্যা হতে হবে");
  }
  if (platformFeeBps + affiliateBps > 10_000) {
    fail("VALIDATION", "platform fee + affiliate commission cannot exceed 100%", "প্ল্যাটফর্ম ফি ও অ্যাফিলিয়েট কমিশন মিলে ১০০%-এর বেশি হতে পারে না");
  }
  const platformFeeMinor = Math.floor((grossMinor * platformFeeBps) / 10_000);
  const affiliateMinor = Math.floor((grossMinor * affiliateBps) / 10_000);
  return {
    grossMinor,
    platformFeeMinor,
    affiliateMinor,
    sellerMinor: grossMinor - platformFeeMinor - affiliateMinor,
  };
}

/**
 * Proportional reversal of a split for a (partial) refund of `refundMinor`
 * out of the original `split.grossMinor`. Platform/affiliate shares are
 * floored; the seller absorbs the rounding remainder, so the three debits
 * always sum to exactly refundMinor.
 */
export function reversalSplit(split: Split, refundMinor: number): Split {
  if (split.grossMinor === 0) {
    return { grossMinor: 0, platformFeeMinor: 0, affiliateMinor: 0, sellerMinor: 0 };
  }
  if (!Number.isInteger(refundMinor) || refundMinor < 0 || refundMinor > split.grossMinor) {
    fail("VALIDATION", "refund cannot exceed the paid amount", "ফেরত পরিশোধিত পরিমাণের বেশি হতে পারে না");
  }
  const platformFeeMinor = Math.floor((split.platformFeeMinor * refundMinor) / split.grossMinor);
  const affiliateMinor = Math.floor((split.affiliateMinor * refundMinor) / split.grossMinor);
  return {
    grossMinor: refundMinor,
    platformFeeMinor,
    affiliateMinor,
    sellerMinor: refundMinor - platformFeeMinor - affiliateMinor,
  };
}

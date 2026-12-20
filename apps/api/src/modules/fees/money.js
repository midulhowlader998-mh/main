import { fail } from "./errors.js";
import {
  isCurrencyCode,
  isNonNegativeMinor,
  isPositiveMinor,
  sumMinorOrNull,
} from "../../../../../packages/money/src/index.ts";

/**
 * All money is integer minor units (poisha/cents). Floats are
 * rejected, never rounded. (@main/money is the one implementation;
 * this adapter only maps errors onto FeesError.)
 */
export function assertAmountMinor(v, field = "amountMinor", { allowZero = false } = {}) {
  if (!(allowZero ? isNonNegativeMinor(v) : isPositiveMinor(v))) {
    fail("INVALID_AMOUNT", `${field} must be a ${allowZero ? "non-negative" : "positive"} integer in minor units`);
  }
  return v;
}
export function assertCurrency(v) {
  if (!isCurrencyCode(v)) fail("INVALID_CURRENCY", "currency must be an uppercase ISO-4217 code");
  return v;
}
export function sumMinor(values) {
  const total = sumMinorOrNull(values);
  if (total === null) fail("AMOUNT_OVERFLOW", "amount total exceeds safe integer range");
  return total;
}

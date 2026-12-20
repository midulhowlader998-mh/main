import { fail } from "./errors.js";

/** All money is integer minor units (poisha/cents). Floats are rejected, never rounded. */
export function assertAmountMinor(v, field = "amountMinor", { allowZero = false } = {}) {
  if (!Number.isSafeInteger(v) || v < (allowZero ? 0 : 1)) {
    fail("INVALID_AMOUNT", `${field} must be a ${allowZero ? "non-negative" : "positive"} integer in minor units`);
  }
  return v;
}
export function assertCurrency(v) {
  if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) fail("INVALID_CURRENCY", "currency must be an uppercase ISO-4217 code");
  return v;
}
export function sumMinor(values) {
  let total = 0;
  for (const v of values) { total += v; if (!Number.isSafeInteger(total)) fail("AMOUNT_OVERFLOW", "amount total exceeds safe integer range"); }
  return total;
}

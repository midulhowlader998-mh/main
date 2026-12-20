import { fail } from "./errors.js";
import {
  amountsMatch,
  isCurrencyCode,
  isPositiveMinor,
  isValidId,
  isValidIdempotencyKey,
} from "../../../../../packages/money/src/index.ts";

/**
 * Money is exact integer minor units (poisha/cents) everywhere.
 * Floats are rejected, never rounded; a provider echo of a different
 * amount or currency is a mismatch, never an approximation to accept.
 * (@main/money is the one implementation; this adapter only maps
 * errors onto PaymentsError.)
 */
export function assertAmountMinor(value, field = "amountMinor") {
  if (!isPositiveMinor(value)) {
    fail("INVALID_AMOUNT", `${field} must be a positive safe integer in minor units`, { field });
  }
  return value;
}
export function assertCurrency(value) {
  if (!isCurrencyCode(value)) {
    fail("INVALID_CURRENCY", "currency must be an uppercase ISO-4217 code", { currency: String(value) });
  }
  return value;
}
export function assertId(value, field) {
  if (!isValidId(value, 200)) {
    fail("VALIDATION_FAILED", `${field} is required (string, <=200 chars)`, { field });
  }
  return value;
}
export function requireIdempotencyKey(value) {
  if (!isValidIdempotencyKey(value)) {
    fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey (8-200 chars) is required");
  }
  return value;
}
/** Exact-match gate for any provider-reported amount/currency. */
export { amountsMatch };

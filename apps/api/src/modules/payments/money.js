import { fail } from "./errors.js";

/**
 * Money is exact integer minor units (poisha/cents) everywhere. Floats are
 * rejected, never rounded; a provider echo of a different amount or currency
 * is a mismatch, never an approximation to accept.
 */
export function assertAmountMinor(value, field = "amountMinor") {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail("INVALID_AMOUNT", `${field} must be a positive safe integer in minor units`, { field });
  }
  return value;
}
export function assertCurrency(value) {
  if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) {
    fail("INVALID_CURRENCY", "currency must be an uppercase ISO-4217 code", { currency: String(value) });
  }
  return value;
}
export function assertId(value, field) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 200) {
    fail("VALIDATION_FAILED", `${field} is required (string, <=200 chars)`, { field });
  }
  return value;
}
export function requireIdempotencyKey(value) {
  if (typeof value !== "string" || value.trim().length < 8 || value.length > 200) {
    fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey (8-200 chars) is required");
  }
  return value;
}
/** Exact-match gate for any provider-reported amount/currency. */
export function amountsMatch(expected, reported) {
  return (
    reported != null &&
    reported.amountMinor === expected.amountMinor &&
    reported.currency === expected.currency
  );
}

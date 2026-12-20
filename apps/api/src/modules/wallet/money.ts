/**
 * Money primitives. Architecture 03: amounts are integers in the smallest
 * unit; fractional arithmetic is forbidden. No floats ever touch money here.
 */
import { WalletError } from "./errors.ts";

/** ISO-4217 alphabetic code, e.g. "BDT", "USD". */
export type CurrencyCode = string;

const CURRENCY_RE = /^[A-Z]{3}$/;

export function assertCurrency(currency: unknown): CurrencyCode {
  if (typeof currency !== "string" || !CURRENCY_RE.test(currency)) {
    throw new WalletError("INVALID_CURRENCY", { currency: String(currency) });
  }
  return currency;
}

/** A positive amount in minor units (poisha/cents). Rejects 0, negatives, fractions, unsafe integers. */
export function assertAmountMinor(value: unknown, field = "amountMinor"): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    throw new WalletError("INVALID_AMOUNT", { field, value: String(value) });
  }
  return value;
}

/** Non-negative minor units (limits, balances). */
export function assertNonNegativeMinor(value: unknown, field = "amountMinor"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new WalletError("INVALID_AMOUNT", { field, value: String(value) });
  }
  return value;
}

/** Points are whole units too, and are NOT money (separate ledger). */
export function assertPoints(value: unknown, field = "points"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new WalletError("VALIDATION_FAILED", { field, value: String(value) });
  }
  return value;
}

export function assertId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 128) {
    throw new WalletError("VALIDATION_FAILED", { field });
  }
  return value;
}

export function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length < 8 || value.length > 200) {
    throw new WalletError("IDEMPOTENCY_KEY_REQUIRED");
  }
  return value;
}

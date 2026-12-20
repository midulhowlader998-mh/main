/**
 * Money primitives for wallet — thin adapter over @main/money
 * (packages/money), the repo's one money implementation. This file
 * only maps failed predicates onto WalletError codes and details.
 */
import { WalletError } from "./errors.ts";
import {
  isCurrencyCode,
  isNonNegativeMinor,
  isPositiveMinor,
  isValidId,
  isValidIdempotencyKey,
} from "../../../../../packages/money/src/index.ts";
import type { CurrencyCode } from "../../../../../packages/money/src/index.ts";

export type { CurrencyCode };

export function assertCurrency(currency: unknown): CurrencyCode {
  if (!isCurrencyCode(currency)) {
    throw new WalletError("INVALID_CURRENCY", { currency: String(currency) });
  }
  return currency;
}

/** A positive amount in minor units (poisha/cents). Rejects 0, negatives, fractions, unsafe integers. */
export function assertAmountMinor(value: unknown, field = "amountMinor"): number {
  if (!isPositiveMinor(value)) {
    throw new WalletError("INVALID_AMOUNT", { field, value: String(value) });
  }
  return value;
}

/** Non-negative minor units (limits, balances). */
export function assertNonNegativeMinor(value: unknown, field = "amountMinor"): number {
  if (!isNonNegativeMinor(value)) {
    throw new WalletError("INVALID_AMOUNT", { field, value: String(value) });
  }
  return value;
}

/** Points are whole units too, and are NOT money (separate ledger). */
export function assertPoints(value: unknown, field = "points"): number {
  if (!isPositiveMinor(value)) {
    throw new WalletError("VALIDATION_FAILED", { field, value: String(value) });
  }
  return value;
}

export function assertId(value: unknown, field: string): string {
  if (!isValidId(value, 128)) {
    throw new WalletError("VALIDATION_FAILED", { field });
  }
  return value;
}

export function requireIdempotencyKey(value: unknown): string {
  if (!isValidIdempotencyKey(value)) {
    throw new WalletError("IDEMPOTENCY_KEY_REQUIRED");
  }
  return value;
}

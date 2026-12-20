/**
 * Money + exact integer arithmetic for billing — thin adapter over
 * @main/money (packages/money), the repo's one money implementation.
 * This file only maps failed predicates / core errors onto
 * BillingError codes and details; all arithmetic lives in the package.
 */
import { BillingError } from "./errors.ts";
import {
  MoneyCoreError,
  computeSplitCore,
  computeTaxCore,
  divideRoundHalfUp,
  isBps,
  isCurrencyCode,
  isNonNegativeMinor,
  isPositiveMinor,
  isValidId,
  isValidIdempotencyKey,
} from "../../../../../packages/money/src/index.ts";
import type {
  CurrencyCode,
  SplitPart,
  SplitShare,
  TaxBreakdown,
} from "../../../../../packages/money/src/index.ts";

export type { CurrencyCode, SplitPart, SplitShare, TaxBreakdown };
export { divideRoundHalfUp };

export function assertCurrency(currency: unknown): CurrencyCode {
  if (!isCurrencyCode(currency)) {
    throw new BillingError("INVALID_CURRENCY", { currency: String(currency) });
  }
  return currency;
}

export function assertAmountMinor(value: unknown, field = "amountMinor"): number {
  if (!isPositiveMinor(value)) {
    throw new BillingError("INVALID_AMOUNT", { field, value: String(value) });
  }
  return value;
}

export function assertNonNegativeMinor(value: unknown, field = "amountMinor"): number {
  if (!isNonNegativeMinor(value)) {
    throw new BillingError("INVALID_AMOUNT", { field, value: String(value) });
  }
  return value;
}

/** Basis points: 10000 = 100%. Tax rates and split shares use this. */
export function assertBps(value: unknown, field: string): number {
  if (!isBps(value)) {
    throw new BillingError("VALIDATION_FAILED", { field, value: String(value) });
  }
  return value;
}

export function assertId(value: unknown, field: string): string {
  if (!isValidId(value, 128)) {
    throw new BillingError("VALIDATION_FAILED", { field });
  }
  return value;
}

export function requireIdempotencyKey(value: unknown): string {
  if (!isValidIdempotencyKey(value)) {
    throw new BillingError("IDEMPOTENCY_KEY_REQUIRED");
  }
  return value;
}

/**
 * Tax on a price. Exclusive: amount is the subtotal, tax is added.
 * Inclusive: amount is the total, tax is extracted from it.
 * Either way subtotal + tax === total exactly.
 */
export function computeTax(
  amountMinor: number,
  taxRateBps: number,
  taxInclusive: boolean,
): TaxBreakdown {
  assertAmountMinor(amountMinor);
  assertBps(taxRateBps, "taxRateBps");
  return computeTaxCore(amountMinor, taxRateBps, taxInclusive);
}

/**
 * Split a total by basis-point shares (largest-remainder method;
 * parts always sum exactly to the total — see @main/money).
 */
export function computeSplit(totalMinor: number, shares: SplitShare[]): SplitPart[] {
  assertAmountMinor(totalMinor, "totalMinor");
  if (!Array.isArray(shares) || shares.length === 0) {
    throw new BillingError("SPLIT_MISMATCH", { reason: "no_shares" });
  }
  const seen = new Set<string>();
  for (const share of shares) {
    assertId(share.partyId, "partyId");
    assertBps(share.bps, "bps");
    if (seen.has(share.partyId)) {
      throw new BillingError("SPLIT_MISMATCH", { reason: "duplicate_party", partyId: share.partyId });
    }
    seen.add(share.partyId);
  }
  try {
    return computeSplitCore(totalMinor, shares);
  } catch (err) {
    if (err instanceof MoneyCoreError) throw new BillingError("SPLIT_MISMATCH", err.details);
    throw err;
  }
}

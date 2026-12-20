/**
 * Money + exact integer arithmetic for billing.
 *
 * Architecture 03: integer minor units, no fractional arithmetic. Tax and
 * split calculations use BigInt internally so rounding is exact and the
 * remainder rule is deterministic — never float drift on money.
 *
 * NOTE: this intentionally mirrors wallet/money.ts. Foundation modules do
 * not depend on each other (architecture 02 rule 1); when the shared
 * packages/contracts layer lands, both should import from there instead.
 */
import { BillingError } from "./errors.ts";

export type CurrencyCode = string;

const CURRENCY_RE = /^[A-Z]{3}$/;

export function assertCurrency(currency: unknown): CurrencyCode {
  if (typeof currency !== "string" || !CURRENCY_RE.test(currency)) {
    throw new BillingError("INVALID_CURRENCY", { currency: String(currency) });
  }
  return currency;
}

export function assertAmountMinor(value: unknown, field = "amountMinor"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new BillingError("INVALID_AMOUNT", { field, value: String(value) });
  }
  return value;
}

export function assertNonNegativeMinor(value: unknown, field = "amountMinor"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new BillingError("INVALID_AMOUNT", { field, value: String(value) });
  }
  return value;
}

/** Basis points: 10000 = 100%. Tax rates and split shares use this. */
export function assertBps(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10_000) {
    throw new BillingError("VALIDATION_FAILED", { field, value: String(value) });
  }
  return value;
}

export function assertId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 128) {
    throw new BillingError("VALIDATION_FAILED", { field });
  }
  return value;
}

export function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length < 8 || value.length > 200) {
    throw new BillingError("IDEMPOTENCY_KEY_REQUIRED");
  }
  return value;
}

/** round(numerator / denominator) half-up, exact via BigInt. Inputs non-negative. */
export function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export interface TaxBreakdown {
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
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
  if (taxRateBps === 0) {
    return { subtotalMinor: amountMinor, taxMinor: 0, totalMinor: amountMinor };
  }
  if (!taxInclusive) {
    const tax = divideRoundHalfUp(BigInt(amountMinor) * BigInt(taxRateBps), 10_000n);
    const taxMinor = Number(tax);
    return { subtotalMinor: amountMinor, taxMinor, totalMinor: amountMinor + taxMinor };
  }
  const subtotal = divideRoundHalfUp(
    BigInt(amountMinor) * 10_000n,
    BigInt(10_000 + taxRateBps),
  );
  const subtotalMinor = Number(subtotal);
  return { subtotalMinor, taxMinor: amountMinor - subtotalMinor, totalMinor: amountMinor };
}

export interface SplitShare {
  partyId: string;
  bps: number;
}

export interface SplitPart extends SplitShare {
  amountMinor: number;
}

/**
 * Split a total by basis-point shares. Remainder rule (written, per
 * developer docs): largest-remainder method — each party gets
 * floor(total * bps / 10000), then leftover minor units go one each to
 * the parties with the largest fractional remainders, ties broken by
 * party order. Parts always sum exactly to the total.
 */
export function computeSplit(totalMinor: number, shares: SplitShare[]): SplitPart[] {
  assertAmountMinor(totalMinor, "totalMinor");
  if (!Array.isArray(shares) || shares.length === 0) {
    throw new BillingError("SPLIT_MISMATCH", { reason: "no_shares" });
  }
  const seen = new Set<string>();
  let bpsTotal = 0;
  for (const share of shares) {
    assertId(share.partyId, "partyId");
    assertBps(share.bps, "bps");
    if (seen.has(share.partyId)) {
      throw new BillingError("SPLIT_MISMATCH", { reason: "duplicate_party", partyId: share.partyId });
    }
    seen.add(share.partyId);
    bpsTotal += share.bps;
  }
  if (bpsTotal !== 10_000) {
    throw new BillingError("SPLIT_MISMATCH", { reason: "bps_must_sum_10000", bpsTotal });
  }

  const total = BigInt(totalMinor);
  const parts = shares.map((share, index) => {
    const exact = total * BigInt(share.bps);
    return {
      ...share,
      index,
      amountMinor: Number(exact / 10_000n),
      remainder: exact % 10_000n,
    };
  });
  let leftover = totalMinor - parts.reduce((sum, p) => sum + p.amountMinor, 0);
  const byRemainder = [...parts].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const part of byRemainder) {
    if (leftover <= 0) break;
    part.amountMinor += 1;
    leftover -= 1;
  }
  return parts.map(({ partyId, bps, amountMinor }) => ({ partyId, bps, amountMinor }));
}

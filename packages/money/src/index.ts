/**
 * @main/money — the ONE money implementation for the whole repo.
 *
 * Architecture 03: amounts are integer minor units (poisha/cents);
 * fractional arithmetic is forbidden and floats never touch money.
 * Every calculation here is exact (BigInt internally where a product
 * could exceed the safe-integer range) and every split sums back to
 * its gross amount to the minor unit — nothing is rounded into
 * existence or lost.
 *
 * This package is deliberately error-free at the boundary: it exposes
 * predicates (`is*`) and pure calculations, and throws only
 * `MoneyCoreError` for structural split problems. Each module's own
 * `money.*` file is a thin adapter that maps a failed predicate /
 * core error onto that module's error type, code and messages, so
 * public behaviour (codes, bn/en text, details) is unchanged while
 * the arithmetic lives in exactly one place. Before this package
 * there were 7 separate `money.*` implementations (billing, creator,
 * earning, fees, freelance, payments, wallet) with drift risk
 * (QA W8 P2-9, still open at Wave 20).
 */

/** ISO-4217 alphabetic code, e.g. "BDT", "USD". */
export type CurrencyCode = string;

const CURRENCY_RE = /^[A-Z]{3}$/;

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && CURRENCY_RE.test(value);
}

/** Positive minor units: rejects 0, negatives, fractions, unsafe integers, non-numbers. */
export function isPositiveMinor(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Non-negative minor units (limits, balances, zero-priced lines). */
export function isNonNegativeMinor(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Basis points: 10000 = 100%. `max` caps tighter where a module requires it. */
export function isBps(value: unknown, max = 10_000): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= max
  );
}

/** Non-blank id string within `maxLength` (modules differ: 128 vs 200). */
export function isValidId(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength
  );
}

/** Idempotency key: 8–200 chars, not all whitespace. */
export function isValidIdempotencyKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length >= 8 &&
    value.length <= 200
  );
}

/**
 * Exact-match gate for any provider-reported amount/currency: a
 * different amount or currency is a mismatch, never an approximation.
 */
export function amountsMatch(
  expected: { amountMinor: number; currency: string },
  reported: { amountMinor: number; currency: string } | null | undefined,
): boolean {
  return (
    reported != null &&
    reported.amountMinor === expected.amountMinor &&
    reported.currency === expected.currency
  );
}

/**
 * Sum minor units, or null on safe-integer overflow (the caller maps
 * null onto its own overflow error). Inputs are assumed already
 * validated minor units.
 */
export function sumMinorOrNull(values: Iterable<number>): number | null {
  let total = 0n;
  for (const value of values) {
    if (!Number.isSafeInteger(value)) return null;
    total += BigInt(value);
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER)) {
    return null;
  }
  return Number(total);
}

/** round(numerator / denominator) half-up, exact via BigInt. Inputs non-negative. */
export function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** floor(amountMinor * bps / 10000), exact even near MAX_SAFE_INTEGER. */
export function bpsFloor(amountMinor: number, bps: number): number {
  return Number(floorDiv(BigInt(amountMinor) * BigInt(bps), 10_000n));
}

/** BigInt division floors toward negative infinity (JS `/` truncates). */
function floorDiv(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return numerator % denominator !== 0n && (numerator < 0n) !== (denominator < 0n)
    ? quotient - 1n
    : quotient;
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
 * Caller validates amountMinor (>0) and taxRateBps (0..10000) first.
 */
export function computeTaxCore(
  amountMinor: number,
  taxRateBps: number,
  taxInclusive: boolean,
): TaxBreakdown {
  if (taxRateBps === 0) {
    return { subtotalMinor: amountMinor, taxMinor: 0, totalMinor: amountMinor };
  }
  if (!taxInclusive) {
    const taxMinor = Number(
      divideRoundHalfUp(BigInt(amountMinor) * BigInt(taxRateBps), 10_000n),
    );
    return { subtotalMinor: amountMinor, taxMinor, totalMinor: amountMinor + taxMinor };
  }
  const subtotalMinor = Number(
    divideRoundHalfUp(BigInt(amountMinor) * 10_000n, BigInt(10_000 + taxRateBps)),
  );
  return { subtotalMinor, taxMinor: amountMinor - subtotalMinor, totalMinor: amountMinor };
}

export interface SplitShare {
  partyId: string;
  bps: number;
}

export interface SplitPart extends SplitShare {
  amountMinor: number;
}

/** Structural split problem; module adapters translate code+details. */
export class MoneyCoreError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, details: Record<string, unknown>) {
    super(code);
    this.name = "MoneyCoreError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Split a total by basis-point shares. Remainder rule (written, per
 * developer docs): largest-remainder method — each party gets
 * floor(total * bps / 10000), then leftover minor units go one each to
 * the parties with the largest fractional remainders, ties broken by
 * party order. Parts always sum exactly to the total.
 * Caller validates totalMinor (>0), each partyId and each bps first;
 * share-set problems (empty, duplicate party, bps sum) throw
 * MoneyCoreError("SPLIT_MISMATCH", details) for the adapter to map.
 */
export function computeSplitCore(totalMinor: number, shares: SplitShare[]): SplitPart[] {
  if (!Array.isArray(shares) || shares.length === 0) {
    throw new MoneyCoreError("SPLIT_MISMATCH", { reason: "no_shares" });
  }
  const seen = new Set<string>();
  let bpsTotal = 0;
  for (const share of shares) {
    if (seen.has(share.partyId)) {
      throw new MoneyCoreError("SPLIT_MISMATCH", {
        reason: "duplicate_party",
        partyId: share.partyId,
      });
    }
    seen.add(share.partyId);
    bpsTotal += share.bps;
  }
  if (bpsTotal !== 10_000) {
    throw new MoneyCoreError("SPLIT_MISMATCH", {
      reason: "bps_must_sum_10000",
      bpsTotal,
    });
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

export interface FeeSplit {
  grossMinor: number;
  feeMinor: number;
  netMinor: number;
}

/**
 * Platform fee on an earning/release: fee = floor(gross*bps/10000),
 * the earner keeps the rest; fee + net === gross exactly.
 * Caller validates feeBps (including any tighter cap) first.
 */
export function feeSplitCore(grossMinor: number, feeBps: number): FeeSplit {
  const feeMinor = bpsFloor(grossMinor, feeBps);
  return { grossMinor, feeMinor, netMinor: grossMinor - feeMinor };
}

export interface DisputeSplit {
  amountMinor: number;
  freelancerGrossMinor: number;
  feeMinor: number;
  freelancerNetMinor: number;
  clientRefundMinor: number;
}

/**
 * Dispute split of an escrowed milestone between freelancer and
 * client; the floor remainder goes to the client side, never into
 * thin air. Caller validates both bps values first.
 */
export function disputeSplitCore(
  amountMinor: number,
  freelancerShareBps: number,
  feeBps: number,
): DisputeSplit {
  const freelancerGrossMinor = bpsFloor(amountMinor, freelancerShareBps);
  const clientRefundMinor = amountMinor - freelancerGrossMinor;
  const { feeMinor, netMinor } = feeSplitCore(freelancerGrossMinor, feeBps);
  return {
    amountMinor,
    freelancerGrossMinor,
    feeMinor,
    freelancerNetMinor: netMinor,
    clientRefundMinor,
  };
}

export interface EarningSplit {
  grossMinor: number;
  platformFeeMinor: number;
  affiliateMinor: number;
  sellerMinor: number;
}

/**
 * Split a paid amount between platform fee, affiliate commission and
 * seller. Fees are floored; every leftover minor unit goes to the
 * seller, so platform + affiliate + seller always equals gross.
 * Caller validates gross (>=0) and fee+affiliate bps (<=10000) first.
 */
export function splitAmountCore(
  grossMinor: number,
  platformFeeBps: number,
  affiliateBps: number,
): EarningSplit {
  const platformFeeMinor = bpsFloor(grossMinor, platformFeeBps);
  const affiliateMinor = bpsFloor(grossMinor, affiliateBps);
  return {
    grossMinor,
    platformFeeMinor,
    affiliateMinor,
    sellerMinor: grossMinor - platformFeeMinor - affiliateMinor,
  };
}

/**
 * Proportional reversal of a split for a (partial) refund of
 * `refundMinor` out of the original `split.grossMinor`.
 * Platform/affiliate shares are floored; the seller absorbs the
 * rounding remainder, so the three debits sum to exactly refundMinor.
 * Caller validates refundMinor (0..gross) first; a zero-gross split
 * reverses to all zeros.
 */
export function reversalSplitCore(split: EarningSplit, refundMinor: number): EarningSplit {
  if (split.grossMinor === 0) {
    return { grossMinor: 0, platformFeeMinor: 0, affiliateMinor: 0, sellerMinor: 0 };
  }
  const gross = BigInt(split.grossMinor);
  const refund = BigInt(refundMinor);
  const platformFeeMinor = Number(floorDiv(BigInt(split.platformFeeMinor) * refund, gross));
  const affiliateMinor = Number(floorDiv(BigInt(split.affiliateMinor) * refund, gross));
  return {
    grossMinor: refundMinor,
    platformFeeMinor,
    affiliateMinor,
    sellerMinor: refundMinor - platformFeeMinor - affiliateMinor,
  };
}

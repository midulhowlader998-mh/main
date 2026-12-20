import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MoneyCoreError,
  amountsMatch,
  bpsFloor,
  computeSplitCore,
  computeTaxCore,
  disputeSplitCore,
  feeSplitCore,
  isBps,
  isCurrencyCode,
  isNonNegativeMinor,
  isPositiveMinor,
  isValidId,
  isValidIdempotencyKey,
  reversalSplitCore,
  splitAmountCore,
  sumMinorOrNull,
} from "../src/index.ts";

test("predicates reject floats, unsafe integers and bad codes", () => {
  assert.equal(isPositiveMinor(1), true);
  assert.equal(isPositiveMinor(0), false);
  assert.equal(isPositiveMinor(1.5), false);
  assert.equal(isPositiveMinor(Number.MAX_SAFE_INTEGER + 1), false);
  assert.equal(isPositiveMinor("100"), false);
  assert.equal(isNonNegativeMinor(0), true);
  assert.equal(isNonNegativeMinor(-1), false);
  assert.equal(isCurrencyCode("BDT"), true);
  assert.equal(isCurrencyCode("bdt"), false);
  assert.equal(isCurrencyCode("BD"), false);
  assert.equal(isBps(10_000), true);
  assert.equal(isBps(10_001), false);
  assert.equal(isBps(5_001, 5_000), false);
  assert.equal(isValidId(" x ", 128), true);
  assert.equal(isValidId("   ", 128), false);
  assert.equal(isValidId("x".repeat(129), 128), false);
  assert.equal(isValidId("x".repeat(129), 200), true);
  assert.equal(isValidIdempotencyKey("12345678"), true);
  assert.equal(isValidIdempotencyKey("short"), false);
});

test("bpsFloor is exact where float multiplication would drift", () => {
  // MAX_SAFE_INTEGER * 9999 overflows float precision; BigInt stays exact.
  const gross = Number.MAX_SAFE_INTEGER;
  assert.equal(bpsFloor(gross, 9_999), Number((BigInt(gross) * 9_999n) / 10_000n));
  assert.equal(bpsFloor(101, 500), 5);
  assert.equal(bpsFloor(-1, 1), -1); // floor, not truncation
});

test("tax: subtotal + tax === total, inclusive and exclusive", () => {
  for (const amount of [1, 99, 100, 10_001, 123_456_789]) {
    for (const rate of [0, 500, 1500, 10_000]) {
      for (const inclusive of [false, true]) {
        const t = computeTaxCore(amount, rate, inclusive);
        assert.equal(t.subtotalMinor + t.taxMinor, t.totalMinor);
        if (inclusive) assert.equal(t.totalMinor, amount);
        else assert.equal(t.subtotalMinor, amount);
      }
    }
  }
  assert.deepEqual(computeTaxCore(10_000, 1500, false), {
    subtotalMinor: 10_000, taxMinor: 1500, totalMinor: 11_500,
  });
});

test("computeSplitCore: largest remainder, parts sum to total", () => {
  const parts = computeSplitCore(100, [
    { partyId: "a", bps: 3333 },
    { partyId: "b", bps: 3333 },
    { partyId: "c", bps: 3334 },
  ]);
  assert.equal(parts.reduce((s, p) => s + p.amountMinor, 0), 100);
  assert.deepEqual(parts.map((p) => p.amountMinor), [33, 33, 34]);
  assert.throws(
    () => computeSplitCore(100, []),
    (e: unknown) => e instanceof MoneyCoreError && e.details.reason === "no_shares",
  );
  assert.throws(
    () => computeSplitCore(100, [{ partyId: "a", bps: 5000 }, { partyId: "a", bps: 5000 }]),
    (e: unknown) => e instanceof MoneyCoreError && e.details.reason === "duplicate_party",
  );
  assert.throws(
    () => computeSplitCore(100, [{ partyId: "a", bps: 9999 }]),
    (e: unknown) => e instanceof MoneyCoreError && e.details.bpsTotal === 9999,
  );
});

test("fee/dispute/earning splits always sum back to gross", () => {
  for (const gross of [0, 1, 7, 999, 1_000_003]) {
    const fee = feeSplitCore(gross, 1234);
    assert.equal(fee.feeMinor + fee.netMinor, gross);
    const dispute = disputeSplitCore(gross, 6666, 1000);
    assert.equal(
      dispute.freelancerNetMinor + dispute.feeMinor + dispute.clientRefundMinor,
      gross,
    );
    const split = splitAmountCore(gross, 1000, 500);
    assert.equal(split.platformFeeMinor + split.affiliateMinor + split.sellerMinor, gross);
    const reversal = reversalSplitCore(split, Math.floor(gross / 3));
    assert.equal(
      reversal.platformFeeMinor + reversal.affiliateMinor + reversal.sellerMinor,
      reversal.grossMinor,
    );
  }
  assert.deepEqual(
    reversalSplitCore({ grossMinor: 0, platformFeeMinor: 0, affiliateMinor: 0, sellerMinor: 0 }, 0),
    { grossMinor: 0, platformFeeMinor: 0, affiliateMinor: 0, sellerMinor: 0 },
  );
});

test("sumMinorOrNull and amountsMatch", () => {
  assert.equal(sumMinorOrNull([1, 2, 3]), 6);
  assert.equal(sumMinorOrNull([Number.MAX_SAFE_INTEGER, 1]), null);
  assert.equal(sumMinorOrNull([1.5]), null);
  assert.equal(amountsMatch({ amountMinor: 5, currency: "BDT" }, { amountMinor: 5, currency: "BDT" }), true);
  assert.equal(amountsMatch({ amountMinor: 5, currency: "BDT" }, { amountMinor: 6, currency: "BDT" }), false);
  assert.equal(amountsMatch({ amountMinor: 5, currency: "BDT" }, null), false);
});

import { fail } from "./errors.js";
import {
  feeSplitCore,
  isBps,
} from "../../../../../packages/money/src/index.ts";

/**
 * Exact integer-minor money splits (@main/money is the one
 * implementation; this adapter only maps errors onto CreatorError).
 * fee + net always sums back to the gross amount to the minor unit.
 */
export function validateBps(value, field, { max = 10_000 } = {}) {
  if (!isBps(value, max)) {
    fail("VALIDATION", `${field} must be an integer 0-${max} basis points`);
  }
  return value;
}

/** Platform fee on an earning: fee = floor(gross*bps/10000), creator keeps the rest. */
export function feeSplit(grossMinor, feeBps) {
  validateBps(feeBps, "platformFeeBps", { max: 5_000 });
  return feeSplitCore(grossMinor, feeBps);
}

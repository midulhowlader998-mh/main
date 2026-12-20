import { fail } from "./errors.js";
import {
  disputeSplitCore,
  feeSplitCore,
  isBps,
} from "../../../../../packages/money/src/index.ts";

/**
 * Exact integer-minor money splits (@main/money is the one
 * implementation; this adapter only maps errors onto
 * FreelanceError). Every split sums back to the gross amount.
 */
export function validateBps(value, field, { max = 10_000 } = {}) {
  if (!isBps(value, max)) {
    fail("VALIDATION", `${field} must be an integer 0-${max} basis points`);
  }
  return value;
}

/** Platform fee on a freelancer release: fee = floor(gross*bps/10000). */
export function feeSplit(grossMinor, feeBps) {
  validateBps(feeBps, "platformFeeBps", { max: 5_000 });
  return feeSplitCore(grossMinor, feeBps);
}

/** Dispute split of an escrowed milestone between freelancer and client. */
export function disputeSplit(amountMinor, freelancerShareBps, feeBps) {
  validateBps(freelancerShareBps, "freelancerShareBps");
  validateBps(feeBps, "platformFeeBps", { max: 5_000 });
  return disputeSplitCore(amountMinor, freelancerShareBps, feeBps);
}

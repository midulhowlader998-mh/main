import { fail } from "./errors.js";

/**
 * Exact integer-minor money splits. fee + net always sums back to the gross
 * amount to the minor unit; nothing is rounded into existence or lost.
 */
export function validateBps(value, field, { max = 10_000 } = {}) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    fail("VALIDATION", `${field} must be an integer 0-${max} basis points`);
  }
  return value;
}

/** Platform fee on an earning: fee = floor(gross*bps/10000), creator keeps the rest. */
export function feeSplit(grossMinor, feeBps) {
  validateBps(feeBps, "platformFeeBps", { max: 5_000 });
  const feeMinor = Math.floor((grossMinor * feeBps) / 10_000);
  return { grossMinor, feeMinor, netMinor: grossMinor - feeMinor };
}

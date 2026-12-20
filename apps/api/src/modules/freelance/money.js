import { fail } from "./errors.js";

/**
 * Exact integer-minor money splits. Every split sums back to the gross
 * amount to the minor unit; the remainder of a floor division goes to the
 * client side of a dispute split, never into thin air and never invented.
 */
export function validateBps(value, field, { max = 10_000 } = {}) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    fail("VALIDATION", `${field} must be an integer 0-${max} basis points`);
  }
  return value;
}

/** Platform fee on a freelancer release: fee = floor(gross*bps/10000). */
export function feeSplit(grossMinor, feeBps) {
  validateBps(feeBps, "platformFeeBps", { max: 5_000 });
  const feeMinor = Math.floor((grossMinor * feeBps) / 10_000);
  return { grossMinor, feeMinor, netMinor: grossMinor - feeMinor };
}

/** Dispute split of an escrowed milestone between freelancer and client. */
export function disputeSplit(amountMinor, freelancerShareBps, feeBps) {
  validateBps(freelancerShareBps, "freelancerShareBps");
  const freelancerGrossMinor = Math.floor((amountMinor * freelancerShareBps) / 10_000);
  const clientRefundMinor = amountMinor - freelancerGrossMinor;
  const { feeMinor, netMinor } = feeSplit(freelancerGrossMinor, feeBps);
  return { amountMinor, freelancerGrossMinor, feeMinor, freelancerNetMinor: netMinor, clientRefundMinor };
}

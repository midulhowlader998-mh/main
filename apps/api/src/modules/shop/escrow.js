import { fail } from "./errors.js";
/** Pure escrow arithmetic. All integer minor units.
 * Fee = floor(gross * feeBps / 10000); seller net = gross - fee.
 * The floor favours the seller by <1 minor unit; documented, deterministic. */
export function splitEscrow(grossMinor, feeBps) {
  if (!Number.isSafeInteger(grossMinor) || grossMinor < 0) fail("VALIDATION", "grossMinor must be a non-negative integer");
  if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 10000) fail("VALIDATION", "feeBps must be an integer 0-10000");
  const feeMinor = Math.floor((grossMinor * feeBps) / 10000);
  return { grossMinor, feeMinor, sellerNetMinor: grossMinor - feeMinor };
}
export const ORDER_STATUSES = Object.freeze([
  "pending_payment", // checkout created, awaiting verified payment
  "paid_escrow",     // payment verified, funds held, delivery in progress/done below
  "delivered",       // entitlements granted, escrow still held
  "completed",       // escrow released to seller
  "disputed",        // buyer dispute freezes escrow
  "cancelled",       // unpaid checkout cancelled/expired
  "refunded",        // fully refunded (entitlements revoked)
  "partially_refunded", // some money back; remainder follows escrow state
]);
export const ESCROW_STATUSES = Object.freeze([
  "none", "held", "frozen_dispute", "released", "refunded", "partially_refunded",
]);
export const REFUND_STATUSES = Object.freeze([
  "requested", "approved", "rejected", "processed", "failed",
]);

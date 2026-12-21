import { checkReserved } from "../reserved.js";

/**
 * Adapter from the existing reserved-name check to the interface the
 * subdomain layer depends on (steps 41-45 <-> 46-50 contract):
 *
 *   reservedChecker({ name, context: "subdomain" })
 *     -> { reserved: boolean, reason?: string }   (may be async)
 *
 * The reserved-names topic (46-50) owns the list and its rules; when
 * its service lands, the Coordinator swaps this adapter for that
 * service at wiring time and this layer does not change. The matched
 * name is deliberately NOT forwarded: clients learn only that a name
 * is reserved, not which system name it resembles.
 *
 * `extraReserved` may be an array or a () => array of ops-added names.
 */
export function createReservedChecker(extraReserved = []) {
  return ({ name }) => {
    const extra = typeof extraReserved === "function"
      ? extraReserved() : extraReserved;
    const result = checkReserved(name, extra ?? []);
    return result.reserved
      ? { reserved: true, reason: result.reason ?? "reserved" }
      : { reserved: false };
  };
}

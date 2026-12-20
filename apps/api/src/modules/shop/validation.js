import { fail } from "./errors.js";
export function reqString(v, f, { min = 1, max = 200 } = {}) {
  if (typeof v !== "string") fail("VALIDATION", `${f} is required`);
  const s = v.trim();
  if (s.length < min || s.length > max) fail("VALIDATION", `${f} must be ${min}-${max} characters`);
  return s;
}
export function optString(v, f, { max = 500 } = {}) {
  if (v === undefined || v === null) return null;
  return reqString(v, f, { min: 1, max });
}
/** Money: integer minor units only. Floats rejected, never rounded. */
export function minorUnits(v, f, { required = true, min = 0 } = {}) {
  if (v === undefined || v === null) {
    if (required) fail("VALIDATION", `${f} is required (integer minor units)`);
    return null;
  }
  if (!Number.isSafeInteger(v) || v < min) fail("VALIDATION", `${f} must be a safe integer >= ${min} minor units`);
  return v;
}
export function currency(v) {
  const c = reqString(v, "currency", { min: 3, max: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) fail("VALIDATION", "currency must be an ISO 4217 code");
  return c;
}
export function positiveInt(v, f, { required = false, max = 100000 } = {}) {
  if (v === undefined || v === null) {
    if (required) fail("VALIDATION", `${f} is required`);
    return null;
  }
  if (!Number.isSafeInteger(v) || v < 1 || v > max) fail("VALIDATION", `${f} must be an integer 1-${max}`);
  return v;
}
export function isoDate(v, f) {
  if (v === undefined || v === null) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) fail("VALIDATION", `${f} must be a valid date/time`);
  return d.toISOString();
}
export function slug(v, f = "slug") {
  const s = reqString(v, f, { min: 3, max: 60 }).toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) fail("VALIDATION", `${f} must be lowercase letters/digits/hyphens`);
  return s;
}
/** Digital-only guard: physical-goods fields are rejected outright, never
 * silently ignored — a shipping address on a digital order is a bug. */
const PHYSICAL_FIELDS = ["shippingAddress","shippingMethod","shippingMinor","weightGrams","dimensions","inventoryLocation","deliveryAddress","courier","trackingNumber"];
export function rejectPhysical(input, where) {
  if (!input || typeof input !== "object") return;
  for (const k of PHYSICAL_FIELDS) {
    if (input[k] !== undefined && input[k] !== null) {
      fail("PHYSICAL_GOODS_FORBIDDEN", `${where}: digital-only shop, field not allowed: ${k}`);
    }
  }
}

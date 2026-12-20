import { fail } from "./errors.js";
export function assertId(v, field) {
  if (typeof v !== "string" || !v.trim() || v.length > 200) fail("VALIDATION_FAILED", `${field} is required (string, <=200 chars)`, { field });
  return v;
}
export function assertText(v, field, max = 500) {
  if (typeof v !== "string" || !v.trim() || v.length > max) fail("VALIDATION_FAILED", `${field} is required (string, <=${max} chars)`, { field });
  return v.trim();
}
export function optText(v, field, max = 5000) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > max) fail("VALIDATION_FAILED", `${field} must be a string <=${max} chars`, { field });
  return v;
}
export function assertSlug(v) {
  if (typeof v !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v) || v.length > 120)
    fail("VALIDATION_FAILED", "slug must be lowercase kebab-case, <=120 chars", { field: "slug" });
  return v;
}
/** Price is integer minor units; 0 means free. Floats are rejected, never rounded. */
export function assertPriceMinor(v) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    fail("INVALID_PRICE", "priceMinor must be a non-negative safe integer in minor units (0 = free)");
  return v;
}
export function assertCurrency(v, required) {
  if (v === undefined || v === null) {
    if (required) fail("INVALID_CURRENCY", "currency is required for a paid course");
    return null;
  }
  if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) fail("INVALID_CURRENCY", "currency must be an uppercase ISO-4217 code");
  return v;
}
export function optPositiveInt(v, field, max = Number.MAX_SAFE_INTEGER) {
  if (v === undefined || v === null) return null;
  if (!Number.isSafeInteger(v) || v <= 0 || v > max) fail("VALIDATION_FAILED", `${field} must be a positive integer`, { field });
  return v;
}
export function optPercent(v, field) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)
    fail("VALIDATION_FAILED", `${field} must be a number 0-100`, { field });
  return v;
}
export function optIsoDate(v, field) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) fail("VALIDATION_FAILED", `${field} must be an ISO date-time`, { field });
  return new Date(v).toISOString();
}
export function assertEnum(v, allowed, field) {
  if (!allowed.includes(v)) fail("VALIDATION_FAILED", `${field} must be one of: ${allowed.join(", ")}`, { field });
  return v;
}

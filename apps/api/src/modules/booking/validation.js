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
    if (required) fail("INVALID_CURRENCY", "currency is required for a paid session");
    return null;
  }
  if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) fail("INVALID_CURRENCY", "currency must be an uppercase ISO-4217 code");
  return v;
}
export function assertIntRange(v, field, min, max) {
  if (!Number.isSafeInteger(v) || v < min || v > max)
    fail("VALIDATION_FAILED", `${field} must be an integer ${min}-${max}`, { field });
  return v;
}
export function optIntRange(v, field, min, max) {
  if (v === undefined || v === null) return null;
  return assertIntRange(v, field, min, max);
}
export function assertIso(v, field) {
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) fail("VALIDATION_FAILED", `${field} must be an ISO date-time`, { field });
  return new Date(v).toISOString();
}
/** Local calendar date YYYY-MM-DD, must be a real date. */
export function assertLocalDate(v, field) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail("VALIDATION_FAILED", `${field} must be YYYY-MM-DD`, { field });
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d)
    fail("VALIDATION_FAILED", `${field} is not a real calendar date`, { field });
  return v;
}
export function optLocalDate(v, field) {
  if (v === undefined || v === null) return null;
  return assertLocalDate(v, field);
}
/** Wall-clock HH:MM (24h). "24:00" allowed only as a window end. */
export function assertWallTime(v, field, { allow24 = false } = {}) {
  const m = typeof v === "string" && /^(\d{2}):(\d{2})$/.exec(v);
  if (!m) fail("VALIDATION_FAILED", `${field} must be HH:MM`, { field });
  const h = Number(m[1]), min = Number(m[2]);
  if (min > 59 || h > 23 && !(allow24 && h === 24 && min === 0))
    fail("VALIDATION_FAILED", `${field} must be a valid 24h time`, { field });
  return h * 60 + min;
}
export function assertTimezone(v) {
  if (typeof v !== "string" || !v) fail("VALIDATION_FAILED", "timezone (IANA name) is required", { field: "timezone" });
  try { new Intl.DateTimeFormat("en-US", { timeZone: v }); }
  catch { fail("INVALID_TIMEZONE", `unknown IANA timezone: ${v}`, { field: "timezone" }); }
  return v;
}

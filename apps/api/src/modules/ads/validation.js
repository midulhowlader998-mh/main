import { fail } from "./errors.js";

export function reqString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== "string") fail("VALIDATION", `${field} is required`);
  const s = value.trim();
  if (s.length < min || s.length > max) fail("VALIDATION", `${field} must be ${min}-${max} characters`);
  return s;
}
export function optString(value, field, { max = 500 } = {}) {
  if (value === undefined || value === null) return null;
  return reqString(value, field, { min: 1, max });
}
/** Money is always integer minor units (paisa/cents). Floats are rejected,
 *  never rounded — rounding money silently is how budgets leak. */
export function minorUnits(value, field, { required = true, min = 1 } = {}) {
  if (value === undefined || value === null) {
    if (required) fail("VALIDATION", `${field} is required (integer minor units)`);
    return null;
  }
  if (!Number.isSafeInteger(value) || value < min) {
    fail("VALIDATION", `${field} must be a safe integer >= ${min} minor units`);
  }
  return value;
}
export function currency(value) {
  const c = reqString(value, "currency", { min: 3, max: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) fail("VALIDATION", "currency must be an ISO 4217 code");
  return c;
}
export function httpsUrl(value, field = "destinationUrl") {
  const s = reqString(value, field, { max: 2048 });
  let u;
  try { u = new URL(s); } catch { fail("VALIDATION", `${field} must be a valid URL`); }
  if (u.protocol !== "https:") fail("VALIDATION", `${field} must use https`);
  if (u.username || u.password) fail("VALIDATION", `${field} must not embed credentials`);
  return u.toString();
}
export function isoDate(value, field, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) fail("VALIDATION", `${field} is required`);
    return null;
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) fail("VALIDATION", `${field} must be a valid date/time`);
  return d.toISOString();
}
export function positiveInt(value, field, { required = false, max = 1_000_000 } = {}) {
  if (value === undefined || value === null) {
    if (required) fail("VALIDATION", `${field} is required`);
    return null;
  }
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    fail("VALIDATION", `${field} must be an integer 1-${max}`);
  }
  return value;
}
